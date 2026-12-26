"""Linux Capture worker contract with a fake recorder; no microphone is opened."""
from __future__ import annotations

import importlib.util
import json
import os
import re
import stat
import subprocess
import sys
import time
import uuid
import wave
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(not sys.platform.startswith("linux"), reason="Linux Capture worker")

from mynotes import capture, capture_linux, onboarding  # noqa: E402
from mynotes.capture_dashboard import dashboard  # noqa: E402
from mynotes.configuration import course_template  # noqa: E402
from mynotes.utils import atomic_json_write  # noqa: E402
from mynotes.workspace import Workspace  # noqa: E402

# Streams a 440 Hz tone as raw s16le mono 48 kHz until SIGINT, or for a fixed
# number of chunks in "finite" mode to simulate a lost device.
FAKE_RECORDER = r"""
import math, signal, struct, sys, time
signal.signal(signal.SIGINT, lambda *_: sys.exit(0))
chunk = b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * n / 48000))) for n in range(960))
remaining = int(sys.argv[1]) if len(sys.argv) > 1 else -1
while remaining:
    sys.stdout.buffer.write(chunk)
    sys.stdout.buffer.flush()
    remaining -= 1
    time.sleep(0.005)
sys.exit(3)
"""
SEGMENT = re.compile(r"[0-9]{19}-[0-9a-f]{32}\.wav")


def fake_recorder(*arguments: str, segment_seconds: float = 0.2):
    return lambda folder: capture_linux.MicrophoneRecording(
        folder, [sys.executable, "-c", FAKE_RECORDER, *arguments], segment_seconds=segment_seconds)


class Clock:
    def __init__(self):
        self.now = datetime.now(UTC)

    def __call__(self):
        return self.now

    def advance(self, **delta):
        self.now += timedelta(**delta)


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("MYNOTES_CAPTURE_HOME", str(tmp_path / "private Capture"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.delenv(capture_linux.NOTIFY_ENV, raising=False)
    workspace = Workspace.from_value(tmp_path / "corsi & lezioni")
    workspace.initialize()
    result = capture.CaptureStore(workspace)
    capture.configure(result, {})
    config = result.config()
    config["enabled"] = True
    result.save_config(config)
    result.save_schedule([], result.config())
    return result


def make_worker(store, clock, recorder=None, suspend=lambda: 0.0):
    return capture_linux.Worker(store.workspace.root, capture.runtime_home(), clock=clock,
                                recorder=recorder or fake_recorder(), suspend_probe=suspend)


def settle(worker, *, seconds=20.0):
    deadline = time.monotonic() + seconds
    worker.tick()
    while worker.exports and time.monotonic() < deadline:
        time.sleep(0.05)
        worker.tick()
    assert not worker.exports, "export did not finish"


def response(store, request_id):
    return json.loads((store.directory / "responses" / f"{request_id}.json").read_text())


def session(store, session_id):
    return json.loads((store.directory / "sessions" / f"{session_id}.json").read_text())


def standalone_event(now, minutes=30):
    raw = {"recordingID": uuid.uuid4().hex, "title": "Ripasso libero", "startsAt": now, "endsAt": now + timedelta(minutes=minutes)}
    event = capture.normalize_event(raw, set(), "manual")
    event["recordAt"], event["stopAt"] = event["startsAt"], event["endsAt"]
    return event


def test_output_names_match_the_native_workers():
    base = {"id": "x", "sourceID": "s", "startsAt": "2026-03-02T09:00:00Z", "endsAt": "2026-03-02T10:00:00Z",
            "recordAt": "2026-03-02T09:00:00Z", "stopAt": "2026-03-02T10:00:00Z", "timezone": "UTC",
            "eligibility": "SCHEDULED", "reason": "", "transcriptionLanguage": None}
    course = capture_linux.lesson({**base, "courseCode": "ECON", "lessonNumber": 3, "title": "Economia", "recordingID": None})
    assert capture_linux.output_stem(course) == "ECON_L03"
    short = capture_linux.lesson({**base, "courseCode": "ECON", "lessonNumber": 3, "title": "FIN L3", "recordingID": None})
    assert capture_linux.output_stem(short) == "FIN_L03"
    free = capture_linux.lesson({**base, "courseCode": None, "lessonNumber": None, "title": "Città & note",
                                 "recordingID": "a" * 32})
    assert capture_linux.output_stem(free) == f"1772442000-Citt----note-{'a' * 32}"
    assert capture_linux.valid_window(course, ["ECON"]) and not capture_linux.valid_window(course, ["OTHER"])


@pytest.mark.parametrize("end", ["stop", "lost", "lost, then stopped", "shutdown"])
def test_the_computer_stays_awake_only_while_it_records(store, monkeypatch, end):
    asked = []
    monkeypatch.setattr(capture_linux, "stay_awake", lambda why: asked.append("awake") or object())
    monkeypatch.setattr(capture_linux, "may_sleep", lambda process: asked.append("sleep"))
    clock = Clock()
    worker = make_worker(store, clock, recorder=fake_recorder("200") if end.startswith("lost") else None)
    worker.tick()
    assert asked == []
    worker.begin(standalone_event(clock()), clock())
    worker.tick()
    worker.tick()
    assert asked == ["awake"]
    if end == "stop":
        worker.stop(clock(), "Scheduled end")
        settle(worker)
    elif end.startswith("lost"):
        deadline = time.monotonic() + 20
        while worker.current is not None and time.monotonic() < deadline:
            time.sleep(0.05)
            worker.tick()
        worker.tick()
        assert worker.current is None and asked == ["awake"], "it waits for its microphone"
        if end == "lost":
            clock.advance(minutes=31)
        else:
            worker.stop(clock(), "Stopped", request_id=str(uuid.uuid4()))
        worker.tick()
        assert asked == ["awake", "sleep"]
    worker.shutdown()
    assert asked == ["awake", "sleep"]


def test_segment_header_is_valid_while_recording(tmp_path):
    writer = capture_linux.WavSegmentWriter(tmp_path / capture_linux.segment_name())
    writer.write(b"\x01\x00" * 4800)
    writer.flush()
    with wave.open(str(writer.path), "rb") as audio:
        assert (audio.getframerate(), audio.getnchannels(), audio.getnframes()) == (48_000, 1, 4800)
    writer.write(b"\x02\x00" * 4800)
    writer.close()
    with wave.open(str(writer.path), "rb") as audio:
        assert audio.getnframes() == 9600
    assert SEGMENT.fullmatch(writer.path.name)


def test_recording_rotates_segments_and_keeps_every_frame(tmp_path):
    recording = fake_recorder(segment_seconds=0.05)(tmp_path / "stage")
    recording.start()
    time.sleep(0.6)
    assert not recording.completed
    assert recording.stop() is None
    recording.dispose()
    segments = sorted((tmp_path / "stage").glob("*.wav"))
    assert len(segments) >= 2 and all(SEGMENT.fullmatch(path.name) for path in segments)
    frames = []
    for path in segments:
        with wave.open(str(path), "rb") as audio:
            frames.append(audio.getnframes())
    assert all(count == 2400 for count in frames[:-1]) and 0 < frames[-1] <= 2400


def test_lost_recorder_is_reported_as_completed_with_an_error(tmp_path, capsys):
    # 200 chunks of 5 ms: the device is lost after the startup check (0.5 s).
    recording = fake_recorder("200")(tmp_path / "stage")
    recording.start()
    deadline = time.monotonic() + 10
    while not recording.completed and time.monotonic() < deadline:
        time.sleep(0.02)
    assert recording.completed
    assert str(recording.stop()) == capture_linux.MICROPHONE_STOPPED  # The student's words; the status is for the log.
    assert "status 3" in capsys.readouterr().err
    recording.dispose()


def test_microphone_test_records_exports_and_confirms(store):
    clock = Clock()
    worker = make_worker(store, clock)
    answer = capture.request(store, "test", wait_seconds=0)
    worker.tick()
    started = response(store, answer["requestID"])
    assert started["status"] == "RECORDING"
    runtime = json.loads(store.runtime_path.read_text())
    assert runtime["recording"] is True and runtime["currentSession"]["isTest"] is True
    assert set(runtime["capabilities"]) == {"standalone-recordings-v1", "calendar-recordings-v1"}
    assert {"schemaVersion", "updatedAt", "microphonePermission", "scheduleIssues", "blockedEvents"} <= runtime.keys()
    assert capture.capture_status(store)["running"] is True
    time.sleep(0.4)
    clock.advance(minutes=1, seconds=1)
    settle(worker)
    record = session(store, started["sessionID"])
    assert record["status"] == "COMPLETED" and record["durationSeconds"] > 0
    audio = Path(record["outputPath"])
    assert audio.name == "microphone-test.m4a" and Path(f"{audio}.capture.json").is_file()
    assert onboarding.confirm_capture_audio(store.workspace, audio, audible=True)["validated"] is True
    assert json.loads(store.runtime_path.read_text())["microphonePermission"] == "AUTHORIZED"
    worker.shutdown()
    assert json.loads(store.runtime_path.read_text())["pid"] == 0


def test_manual_start_and_stop_saves_a_partial_recording(store):
    clock = Clock()
    worker = make_worker(store, clock)
    event = standalone_event(clock.now)
    started = capture.request(store, "start", {"event": event}, wait_seconds=0)
    worker.tick()
    assert response(store, started["requestID"])["status"] == "RECORDING"
    time.sleep(0.4)
    stopped = capture.request(store, "stop", wait_seconds=0)
    settle(worker)
    answer = response(store, stopped["requestID"])
    assert answer["status"] == "PARTIAL", answer
    record = session(store, answer["sessionID"])
    assert Path(record["outputPath"]).parent == Path(store.config()["outputDirectory"])
    assert Path(record["outputPath"]).name == capture_linux.output_stem(record["event"]) + ".m4a"
    assert Path(record["outputPath"]).is_file() and record["reason"].endswith("Stopped manually")
    assert not list(Path(record["outputPath"]).parent.glob(".capture-*.tmp"))
    worker.shutdown()


def test_lost_device_interrupts_then_recovers_after_the_window(store):
    clock = Clock()
    worker = make_worker(store, clock, recorder=fake_recorder("200"))  # Lost after the startup check.
    event = standalone_event(clock.now, minutes=1)
    started = capture.request(store, "start", {"event": event}, wait_seconds=0)
    worker.tick()
    identity = response(store, started["requestID"])["sessionID"]
    deadline = time.monotonic() + 10
    while worker.current is not None and time.monotonic() < deadline:
        time.sleep(0.05)
        worker.tick()
    assert session(store, identity)["status"] == "INTERRUPTED"
    clock.advance(minutes=2)
    settle(worker)
    recovered = session(store, identity)
    assert recovered["status"] == "PARTIAL" and "Recovered after interruption" in recovered["reason"]
    worker.shutdown()


def test_a_recovery_with_nothing_to_recover_says_so(store):
    from mynotes.capture_outcome import NOTHING_THERE, recovery
    worker = make_worker(store, Clock())
    asked = capture.request(store, "recover", wait_seconds=0)
    worker.tick()
    answer = response(store, asked["requestID"])
    assert answer["status"] == "REJECTED" and answer["message"] == NOTHING_THERE[1] and recovery(answer)["code"] == NOTHING_THERE[0]
    worker.shutdown()


def test_a_recorder_that_exits_at_once_fails_the_lesson_once(store, monkeypatch, tmp_path, capsys):
    """No device or PipeWire session: one attempt and a clear error, not a relaunch every 500 ms."""
    monkeypatch.setenv("MYNOTES_USER_HOME", str(tmp_path / "user"))
    code = onboarding.add_first_course(store.workspace, "Economia")["code"]
    now = datetime.now(UTC).replace(microsecond=0)
    capture.import_schedule(store, {"events": [{"courseCode": code, "lessonNumber": 1, "title": "Economia",
                                                "startsAt": capture.iso(now - timedelta(minutes=1)),
                                                "endsAt": capture.iso(now + timedelta(minutes=30))}]})
    config = store.config()
    config["enabled"] = True
    store.save_config(config)
    launches, notifications = [], []
    exits_at_once = [sys.executable, "-c", "import sys; sys.stderr.write('Connection refused: no PipeWire session'); sys.exit(1)"]

    def recorder(folder):
        launches.append(folder)
        return capture_linux.MicrophoneRecording(folder, exits_at_once)

    monkeypatch.setattr(capture_linux, "notify", lambda *message: notifications.append(message))
    worker = make_worker(store, Clock(), recorder=recorder)
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        worker.tick()
        time.sleep(0.1)
    assert len(launches) == 1 and notifications == [("La registrazione non parte", next(iter(worker.sessions.values()))["event"]["title"])]
    assert worker.current is None and worker.recorder is None
    [failed] = [json.loads(path.read_text()) for path in (store.directory / "sessions").glob("*.json")]
    assert failed["status"] == "FAILED"
    assert failed["reason"].startswith("Il microfono non si è avviato")
    assert f"The recorder {Path(sys.executable).name} exited at once with status 1: Connection refused: no PipeWire session" in capsys.readouterr().err
    assert worker.detail == failed["reason"] and worker.permission == "UNAVAILABLE"
    assert dashboard(store)["runtime"]["title"] == "Recording failed"  # What the app looks for, to offer the saved audio.
    worker.shutdown()


def lose_the_microphone(worker):
    """Ticks until the fake recorder has ended and the worker has noticed; the clock stands still."""
    deadline = time.monotonic() + 15
    while worker.current is not None and time.monotonic() < deadline:
        time.sleep(0.05)
        worker.tick()
    assert worker.current is None


@pytest.mark.parametrize("started", ["by the calendar", "by hand while paused", "by hand during a lesson"])
def test_a_microphone_missing_for_a_moment_costs_only_that_moment(store, started):
    """Headphones unplugged mid-lesson: the same attempt goes on, and one file holds both halves."""
    clock = Clock()
    event = standalone_event(clock.now)
    schedule, config = store.schedule(), store.config()
    if started != "by hand while paused":
        schedule["events"] = [{**(event if started == "by the calendar" else standalone_event(clock.now)), "sourceID": "calendar"}]
    config["paused"] = started == "by hand while paused"
    store.save(store.schedule_path, schedule)
    store.save_config(config)
    if started != "by the calendar":
        capture.request(store, "start", {"event": event}, wait_seconds=0)
    launches = []

    def recorder(folder):
        launches.append(folder)
        if len(launches) == 1:
            return fake_recorder("200")(folder)  # Lost after the startup check.
        if len(launches) == 2:
            return capture_linux.MicrophoneRecording(folder, [sys.executable, "-c", "import sys; sys.exit(1)"])
        return fake_recorder()(folder)

    def waiting():
        """What the app reads, to say that the recorder waits and to offer Stop."""
        runtime = dashboard(store)["runtime"]
        return runtime["waitingSession"] and (runtime["recording"], runtime["waitingSession"]["event"]["id"])

    worker = make_worker(store, clock, recorder=recorder)
    worker.tick()
    assert waiting() is None
    lose_the_microphone(worker)
    clock.advance(seconds=4)
    worker.tick()
    assert len(launches) == 1 and waiting() == (False, event["id"])  # Not relaunched on every tick.
    assert worker.title == "Recording failed"
    clock.advance(seconds=1)
    worker.tick()
    assert len(launches) == 2 and worker.current is None
    clock.advance(seconds=29)
    worker.tick()
    assert len(launches) == 2
    clock.advance(seconds=1)
    worker.tick()
    assert len(launches) == 3 and worker.current is not None and waiting() is None
    time.sleep(0.4)
    clock.advance(hours=1)
    settle(worker)
    records = [json.loads(path.read_text()) for path in (store.directory / "sessions").glob("*.json")]
    [record] = [record for record in records if record["event"]["id"] == event["id"]]
    assert record["status"] == "PARTIAL" and set(map(str, launches)) == {record["directory"]}
    assert record["durationSeconds"] > 1.0 and Path(record["outputPath"]).is_file()
    worker.shutdown()


@pytest.mark.parametrize("change, minutes", [("longer", 92), ("shorter", 62), ("moved", 62), ("over another", 132)])
def test_a_lecture_that_goes_on_is_recorded_to_its_new_end(store, change, minutes):
    clock = Clock()
    begun = clock()

    def reschedule(start, length, *others):
        events = [capture.normalize_event({"id": f"calendar:{title}", "recordingID": digit * 32, "title": title, "startsAt": start_at,
                                           "endsAt": start_at + timedelta(minutes=lasts)}, set(), "calendar")
                  for title, digit, start_at, lasts in (("Ripasso", "a", start, length), *others)]
        store.save_schedule(events, store.config())

    reschedule(begun, 60)
    worker = make_worker(store, clock)
    worker.tick()
    worker.tick()
    assert worker.current is not None
    if change == "over another":  # Neither has a course: one recording, to the end of both.
        reschedule(begun, 90, ("Chimica", "b", begun + timedelta(minutes=70), 60))
    else:
        reschedule(begun + timedelta(hours=3 * (change == "moved")), {"longer": 90, "shorter": 30}.get(change, 60))
    clock.now = begun + timedelta(minutes=minutes, seconds=-1)
    worker.tick()
    assert worker.current is not None, "one second before the end it still records"
    time.sleep(0.3)
    clock.now = begun + timedelta(minutes=minutes)
    settle(worker)
    assert worker.current is None
    first = next(item for item in worker.sessions.values() if item["event"]["title"] == "Ripasso" and item["segments"])
    assert first["status"] == "COMPLETED" and not first["partial"]
    worker.shutdown()


def timetable(store, *lessons):
    """Each lesson as (identity, title, start, minutes) and its course if it has one, with the margins the calendar gives."""
    store.save_schedule([capture.normalize_event({"id": f"calendar:{key}", "recordingID": key * 32, "title": title, "startsAt": start,
                                                  "endsAt": start + timedelta(minutes=minutes), **dict(zip(["courseCode"], course))}, set(course), "calendar")
                         for key, title, start, minutes, *course in lessons], store.config())


def two_courses(store):
    """Which of two lessons to attend at the same time is asked only when both are of the student's courses."""
    settings = store.workspace.configuration_store().load()
    settings["courses"] = [{**course_template(), "code": code, "name": name} for code, name in (("MATH", "Matematica"), ("PHYS", "Fisica"))]
    store.workspace.configuration_store().save(settings)
    capture.configure(store, {})


def record(worker, clock, until, *, seconds=0.3):
    """The microphone hears something, then the clock reaches this instant and what is over is saved."""
    worker.tick()
    assert worker.current is not None
    time.sleep(seconds)
    clock.now = until
    settle(worker)


def attempts(worker):
    return sorted((item for item in worker.sessions.values() if item["segments"]), key=lambda item: item["actualStart"])


@pytest.mark.parametrize("title", ["Matematica", "MATH 5"])
@pytest.mark.parametrize("first", ["stopped", "recorded"])
def test_a_lesson_moved_to_another_day_is_recorded_there(store, title, first):
    """The teacher does not come: what was recorded on Monday is not Friday's lesson, also when both have the same number."""
    clock = Clock()
    monday, friday = clock.now, clock.now + timedelta(days=4)
    timetable(store, ("a", title, monday, 60))
    worker = make_worker(store, clock)
    if first == "stopped":
        worker.tick()
        time.sleep(0.3)
        capture.request(store, "stop", wait_seconds=0)
        settle(worker)
    else:
        record(worker, clock, monday + timedelta(minutes=62))
    clock.advance(minutes=5)
    timetable(store, ("a", title, friday, 60))
    clock.now = friday
    record(worker, clock, friday + timedelta(minutes=62))
    empty, lesson = attempts(worker)
    assert (empty["status"], lesson["status"]) == ("PARTIAL" if first == "stopped" else "COMPLETED", "COMPLETED")
    assert empty["outputPath"] != lesson["outputPath"] and all(Path(item["outputPath"]).is_file() for item in (empty, lesson))
    assert empty["event"]["recordingID"] != lesson["event"]["recordingID"], "the library shows one audio for each identity"
    assert lesson["event"]["id"] == empty["event"]["id"] == "calendar:a"
    clock.advance(minutes=-10)
    worker.tick()
    assert worker.current is None, "Friday's lesson is not recorded twice"
    worker.shutdown()


@pytest.mark.parametrize("first", ["stopped", "recorded"])
@pytest.mark.parametrize("moved, minutes", [(10, 60), (-10, 80), (0, 120), (30, 60)])
def test_a_recorded_lesson_that_moves_by_minutes_is_not_recorded_twice(store, first, moved, minutes):
    clock = Clock()
    begun = clock.now
    timetable(store, ("a", "MATH 5", begun, 60))
    worker = make_worker(store, clock)
    if first == "stopped":
        worker.tick()
        time.sleep(0.3)
        clock.advance(minutes=50)
        worker.stop(clock(), "Stopped manually", request_id=uuid.uuid4().hex)
        settle(worker)
    else:
        record(worker, clock, begun + timedelta(minutes=62))
    timetable(store, ("a", "MATH 5", begun + timedelta(minutes=moved), minutes))
    for _ in range(4):
        clock.advance(minutes=2)
        worker.tick()
        assert worker.current is None
    assert len(attempts(worker)) == 1
    worker.shutdown()


@pytest.mark.parametrize("lost", ["microphone", "sleep", "restart"])
@pytest.mark.parametrize("change", ["ends before", "ends later", "a lesson right after", "starts later", "another title"])
def test_a_timetable_that_changes_during_a_lesson_does_not_split_it(store, change, lost):
    """The attempt after the interruption joins the one before, which would otherwise never become a file."""
    clock = Clock()
    begun, offsets = clock.now, [0.0]
    launches = []

    def recorder(folder):
        launches.append(folder)
        return fake_recorder(*(["200"] if lost == "microphone" and len(launches) == 1 else []))(folder)

    timetable(store, ("a", "Matematica", begun, 60))
    worker = make_worker(store, clock, recorder=recorder, suspend=lambda: offsets[0])
    worker.tick()
    start, minutes, title = begun, {"ends before": 50, "ends later": 70}.get(change, 60), "Matematica (Aula 3)" if change == "another title" else "Matematica"
    if change == "starts later":
        start += timedelta(minutes=5)
    lessons = [("a", title, start, minutes)] + ([("b", "Fisica", begun + timedelta(minutes=60), 60)] if change == "a lesson right after" else [])
    timetable(store, *lessons)
    worker.tick()
    if lost == "microphone":
        lose_the_microphone(worker)
    else:
        time.sleep(0.3)
        if lost == "sleep":
            offsets[0] = 600.0
        else:
            worker.shutdown()
            worker = make_worker(store, clock, recorder=recorder, suspend=lambda: offsets[0])
    clock.advance(minutes=10)
    worker.tick()
    assert worker.current is not None, "the lesson goes on"
    ends = start + timedelta(minutes=minutes + (0 if change == "a lesson right after" else 2))
    clock.now = ends - timedelta(seconds=1)
    worker.tick()
    assert worker.current["event"]["title"] == "Matematica" and len(worker.current["segments"]) >= 1
    time.sleep(0.3)
    clock.now = ends
    settle(worker)
    [first] = [item for item in worker.sessions.values() if item["event"]["id"] == "calendar:a"]
    assert first["status"] == "PARTIAL" and Path(first["outputPath"]).is_file() and len(first["segments"]) >= 2
    worker.shutdown()


def staged_attempt(store, event, started, stopped, status="INTERRUPTED"):
    """An attempt whose audio was never saved, as the recorder of 0.5.0 left it."""
    identity = str(uuid.uuid4())
    stage = Path(store.config()["stageDirectory"]) / identity
    stage.mkdir(parents=True)
    writer = capture_linux.WavSegmentWriter(stage / capture_linux.segment_name())
    writer.write(b"\x10\x20" * 48000)
    writer.close()
    atomic_json_write(store.directory / "sessions" / f"{identity}.json", {
        "schemaVersion": 1, "id": identity, "event": event, "directory": str(stage), "actualStart": capture.iso(started),
        "actualStop": capture.iso(stopped), "status": status, "partial": True, "reason": "System sleep interrupted recording",
        "segments": [str(writer.path)], "outputPath": None, "destinationDirectory": store.config()["outputDirectory"], "durationSeconds": None,
        "requestID": None, "isTest": False, "exportSHA256": None, "exportTemporaryPath": None})
    return identity


@pytest.mark.parametrize("second", ["saved", "staged"])
@pytest.mark.parametrize("title", ["Matematica", "MATH 5"])
def test_two_attempts_of_a_lesson_are_two_files(store, title, second):
    """0.5.0 kept the first part in staging for ever, and « Recover » said that there was nothing."""
    clock = Clock()
    begun = clock.now - timedelta(hours=3)
    timetable(store, ("a", title, begun, 60))
    [event] = store.schedule()["events"]
    event = capture_linux.lesson(event)
    first = staged_attempt(store, {**event, "endsAt": capture.iso(begun + timedelta(minutes=70))}, begun, begun + timedelta(minutes=20))
    other = staged_attempt(store, event, begun + timedelta(minutes=30), begun + timedelta(minutes=62))
    if second == "saved":
        audio = Path(store.config()["outputDirectory"]) / f"{capture_linux.output_stem(event)}.m4a"
        audio.parent.mkdir(parents=True, exist_ok=True)
        audio.write_bytes(b"the second part")
        path = store.directory / "sessions" / f"{other}.json"
        atomic_json_write(path, {**json.loads(path.read_text()), "status": "PARTIAL", "outputPath": str(audio)})
    worker = make_worker(store, clock)
    settle(worker)
    parts = [worker.sessions[first], worker.sessions[other]]
    assert [part["status"] for part in parts] == ["PARTIAL", "PARTIAL"]
    assert len({part["outputPath"] for part in parts}) == len({part["event"]["recordingID"] for part in parts}) == 2
    assert all(Path(part["outputPath"]).is_file() for part in parts)
    assert second == "staged" or audio.read_bytes() == b"the second part"
    worker.shutdown()


@pytest.mark.parametrize("numbered", [True, False])
@pytest.mark.parametrize("suffix", [".m4a", ".wav"])
def test_last_years_audio_does_not_stand_for_this_years_lesson(store, suffix, numbered):
    """New semester, numbers from 1 again, the old files still in the folder: nothing is skipped and nothing is replaced."""
    clock = Clock()
    if numbered:  # A course with numbered lessons, whose name says only course and number.
        settings = store.workspace.configuration_store().load()
        settings["courses"] = [{**course_template(), "code": "MATH", "name": "Matematica"}]
        store.workspace.configuration_store().save(settings)
        config = store.config()
        store.save_schedule([capture.normalize_event({"courseCode": "MATH", "lessonNumber": 5, "title": "Matematica", "startsAt": clock.now,
                                                      "endsAt": clock.now + timedelta(minutes=60)}, {"MATH"}, "calendar")], config)
        store.save_config(config)
    else:
        timetable(store, ("a", "MATH 5", clock.now, 60))
        schedule = store.schedule()
        schedule["events"][0].pop("uniqueName", None)
        store.save(store.schedule_path, schedule)
    old = Path(store.config()["outputDirectory"]) / f"MATH_L05{suffix}"
    old.parent.mkdir(parents=True, exist_ok=True)
    old.write_bytes(b"last year")
    last_year = (clock.now - timedelta(days=365)).timestamp()
    os.utime(old, (last_year, last_year))
    worker = make_worker(store, clock)
    record(worker, clock, clock.now + timedelta(minutes=62))
    [lesson] = worker.sessions.values()
    assert lesson["status"] == "COMPLETED" and Path(lesson["outputPath"]).is_file() and lesson["event"]["lessonNumber"] == (5 if numbered else None)
    assert old.read_bytes() == b"last year" and lesson["outputPath"] != str(old)
    worker.shutdown()


def test_the_file_of_this_lesson_still_stands_for_it(store):
    """Put there by the student, or left by a recorder that has lost its state: the lesson is not recorded over again."""
    clock = Clock()
    timetable(store, ("a", "MATH 5", clock.now, 60))
    clock.advance(minutes=1)
    audio = Path(store.config()["outputDirectory"]) / "MATH_L05.m4a"
    audio.parent.mkdir(parents=True, exist_ok=True)
    audio.write_bytes(b"this lesson")
    worker = make_worker(store, clock)
    worker.tick()
    assert worker.current is None
    clock.advance(hours=2)
    worker.tick()
    assert [item["status"] for item in worker.sessions.values()] == ["EXISTING"]
    worker.shutdown()


@pytest.mark.parametrize("found_by", ["the calendar", "the recorder", "nobody"])
@pytest.mark.parametrize("lost", ["microphone", "sleep", "restart"])
def test_a_lesson_already_begun_goes_on_when_another_is_put_over_it(store, lost, found_by):
    clock = Clock()
    begun, offsets, launches = clock.now, [0.0], []

    def recorder(folder):
        launches.append(folder)
        return fake_recorder(*(["200"] if lost == "microphone" and len(launches) == 1 else []))(folder)

    two_courses(store)
    course = ["MATH"] * (found_by != "nobody")  # Without a course it gives way to the other: no conflict to find.
    timetable(store, ("a", "Matematica", begun, 60, *course))
    worker = make_worker(store, clock, recorder=recorder, suspend=lambda: offsets[0])
    worker.tick()
    timetable(store, ("a", "Matematica", begun, 60, *course), ("b", "Fisica", begun + timedelta(minutes=30), 60, "PHYS"))
    schedule = store.schedule()
    assert [event["eligibility"] for event in schedule["events"]] == (["CONFLICT"] * 2 if course else ["CANCELLED", "SCHEDULED"])
    if found_by == "the recorder":
        for event in schedule["events"]:
            event["eligibility"] = "SCHEDULED"
        store.save(store.schedule_path, schedule)
    if lost == "microphone":
        lose_the_microphone(worker)
    else:
        time.sleep(0.3)
        if lost == "sleep":
            offsets[0] = 600.0
        else:
            worker.shutdown()
            worker = make_worker(store, clock, recorder=recorder, suspend=lambda: offsets[0])
    clock.advance(minutes=1)
    worker.tick()
    assert worker.current is not None and worker.current["event"]["id"] == "calendar:a"
    record(worker, clock, begun + timedelta(minutes=62))
    lesson = attempts(worker)[0]
    assert lesson["status"] == "PARTIAL" and len(lesson["segments"]) >= 2 and Path(lesson["outputPath"]).is_file()
    if course:
        assert worker.current is None, "of two lessons in conflict, the one not begun still waits for a choice"
    else:
        assert worker.current["event"]["id"] == "calendar:b", "the other one starts when this one is over"
    worker.shutdown()


def test_two_lessons_in_conflict_before_they_begin_still_wait_for_a_choice(store):
    clock = Clock()
    two_courses(store)
    timetable(store, ("a", "Matematica", clock.now, 60, "MATH"), ("b", "Fisica", clock.now + timedelta(minutes=30), 60, "PHYS"))
    worker = make_worker(store, clock)
    for _ in range(3):
        worker.tick()
        clock.advance(minutes=20)
    assert worker.current is None and attempts(worker) == []
    worker.shutdown()


@pytest.mark.parametrize("known", [True, False])
def test_one_recording_for_a_lesson_and_what_is_at_the_same_time(store, known):
    """0.5.0 recorded neither: the lesson was lost for the office hours put over it."""
    clock = Clock()
    begun = clock.now
    two_courses(store)
    timetable(store, ("a", "Matematica", begun, 60, *["MATH"] * known), ("b", "Ricevimento", begun + timedelta(minutes=30), 60))
    worker = make_worker(store, clock)
    record(worker, clock, begun + timedelta(minutes=62 if known else 92))
    [lesson] = attempts(worker)
    assert lesson["status"] == "COMPLETED" and lesson["event"]["id"] == "calendar:a" and worker.current is None
    worker.shutdown()


@pytest.mark.parametrize("by_hand", [False, True])
def test_a_lesson_stopped_by_mistake_can_be_started_again(store, by_hand):
    """What was recorded is already a file: the rest is another one, protected like the first when the microphone drops."""
    clock = Clock()
    begun = clock.now
    timetable(store, ("a", "MATH 5", begun, 60))
    [event] = store.schedule()["events"]
    if by_hand:  # As "capture start --course MATH --lesson 5" asked twice.
        event = {**event, "id": "manual:MATH-L05", "sourceID": "manual"}
        store.save_schedule([], store.config())
    launches = []

    def recorder(folder):
        launches.append(folder)
        return fake_recorder(*(["200"] if len(launches) == 2 else []))(folder)

    worker = make_worker(store, clock, recorder=recorder)
    if by_hand:
        worker.begin(event, clock())
    worker.tick()
    time.sleep(0.3)
    worker.stop(clock(), "Stopped manually", request_id=uuid.uuid4().hex)
    settle(worker)
    clock.advance(seconds=30)
    worker.tick()
    assert worker.current is None and len(launches) == 1, "a stop is a stop"
    started = capture.request(store, "start", {"event": {**event, "startsAt": capture.iso(clock.now), "recordAt": capture.iso(clock.now)} if by_hand else event}, wait_seconds=0)
    clock.advance(seconds=1)
    worker.tick()
    assert response(store, started["requestID"])["status"] == "RECORDING"
    lose_the_microphone(worker)
    clock.advance(seconds=10)
    record(worker, clock, begun + timedelta(minutes=62))
    first, rest = attempts(worker)
    assert (first["status"], rest["status"]) == ("PARTIAL", "PARTIAL") and len(rest["segments"]) >= 2 and len(launches) == 3
    assert first["outputPath"] != rest["outputPath"] and all(Path(item["outputPath"]).is_file() for item in (first, rest))
    worker.shutdown()


@pytest.mark.parametrize("case", ["the export fails", "between two attempts", "between two attempts, by hand", "the recorder restarts"])
def test_what_the_student_stopped_does_not_start_again_by_itself(store, case):
    clock = Clock()
    event = standalone_event(clock.now)
    if case.endswith("by hand"):
        capture.request(store, "start", {"event": event}, wait_seconds=0)
    else:
        schedule = store.schedule()
        schedule["events"] = [{**event, "sourceID": "calendar"}]
        store.save(store.schedule_path, schedule)
    launches = []

    def recorder(folder):
        launches.append(folder)
        return fake_recorder(*(["200"] if case.startswith("between") else []))(folder)

    worker = make_worker(store, clock, recorder=recorder)
    worker.tick()
    if case.startswith("between"):
        lose_the_microphone(worker)
    else:
        time.sleep(0.4)
    if case == "the export fails":
        worker._start_export = lambda _id: capture_linux.BackgroundCommand([sys.executable, "-c", "raise SystemExit(1)"], worker._child_env())
    stop = capture.request(store, "stop", wait_seconds=0)
    if case == "the recorder restarts":
        worker.tick()  # The export has begun; killed here, before the file is saved.
        [(_session, job, _done)] = worker.exports.values()
        job.wait()
        worker.update_lease.close()
        worker.instance.close()
        worker = make_worker(store, clock, recorder=recorder)
    settle(worker)
    if case == "the export fails":
        assert response(store, stop["requestID"])["status"] == "FAILED"
        worker.shutdown()
        worker = make_worker(store, clock, recorder=recorder)  # Remembered by a new recorder too.
    elif case.startswith("between"):
        assert response(store, stop["requestID"])["status"] == "PARTIAL"
    for _ in range(3):
        clock.advance(seconds=40)
        worker.tick()
    assert len(launches) == 1 and worker.current is None and dashboard(store)["runtime"]["waitingSession"] is None
    clock.advance(hours=1)
    settle(worker)
    [record] = [json.loads(path.read_text()) for path in (store.directory / "sessions").glob("*.json")]
    assert record["status"] == "PARTIAL" and Path(record["outputPath"]).is_file()
    worker.shutdown()


def test_a_recording_started_by_hand_does_not_go_on_after_a_suspend(store):
    """The lid closes at the end of the lesson and opens at home: nothing records there by itself."""
    clock = Clock()
    offsets = [0.0]
    launches = []

    def recorder(folder):
        launches.append(folder)
        return fake_recorder("200")(folder)

    worker = make_worker(store, clock, recorder=recorder, suspend=lambda: offsets[0])
    capture.request(store, "start", {"event": standalone_event(clock.now)}, wait_seconds=0)
    worker.tick()
    lose_the_microphone(worker)
    offsets[0] = 600.0
    for _ in range(3):
        clock.advance(minutes=1)
        worker.tick()
    assert len(launches) == 1 and worker.current is None
    assert dashboard(store)["runtime"]["waitingSession"] is None  # Nor does the app say that it tries again.
    worker.shutdown()


def test_resume_from_suspend_interrupts_the_recording(store):
    clock = Clock()
    offsets = iter([0.0, 0.0, 60.0])
    worker = make_worker(store, clock, suspend=lambda: next(offsets, 60.0))
    started = capture.request(store, "start", {"event": standalone_event(clock.now)}, wait_seconds=0)
    worker.tick()
    identity = response(store, started["requestID"])["sessionID"]
    time.sleep(0.3)
    worker.tick()
    record = session(store, identity)
    assert record["status"] == "INTERRUPTED" and "sleep" in record["reason"]
    worker.shutdown()


def test_a_status_that_cannot_be_written_does_not_stop_the_recording(store, monkeypatch):
    """A disk full for a moment: the app sees an old status, and the lesson goes on."""
    clock = Clock()
    worker = make_worker(store, clock)
    capture.request(store, "start", {"event": standalone_event(clock.now)}, wait_seconds=0)
    worker.tick()
    write = capture_linux.atomic_json_write

    def full(path, *_):
        raise OSError(28, "No space left on device", str(path))
    monkeypatch.setattr(capture_linux, "atomic_json_write", full)
    clock.advance(seconds=5)
    worker.tick()
    monkeypatch.setattr(capture_linux, "atomic_json_write", write)
    clock.advance(seconds=5)
    worker.tick()
    assert worker.current is not None and dashboard(store)["runtime"]["recording"]
    worker.shutdown()


NO_SPACE = "Lo spazio sul disco è finito"


@pytest.mark.parametrize("end", ["the lesson ends", "the student stops", "the microphone drops"])
def test_a_full_disk_does_not_end_the_recorder_and_the_lesson_is_saved_when_there_is_room(store, monkeypatch, end):
    clock = Clock()
    begun = clock.now
    timetable(store, ("a", "Matematica", begun, 60))
    worker = make_worker(store, clock, recorder=fake_recorder(*(["200"] if end == "the microphone drops" else [])))
    worker.tick()
    time.sleep(0.3)
    stop = capture.request(store, "stop", wait_seconds=0) if end == "the student stops" else None
    write = capture_linux.atomic_json_write

    def full(path, *_):
        raise OSError(28, "No space left on device", str(path))
    monkeypatch.setattr(capture_linux, "atomic_json_write", full)
    if end == "the microphone drops":
        lose_the_microphone(worker)
    if end != "the student stops":
        clock.now = begun + timedelta(minutes=62)
    for _ in range(4):
        worker.tick()
        clock.advance(seconds=40)
    assert worker.current is None and not worker.exports and NO_SPACE in worker.detail
    monkeypatch.setattr(capture_linux, "atomic_json_write", write)
    clock.now = begun + timedelta(minutes=70)
    settle(worker)
    [lesson] = attempts(worker)
    assert lesson["status"] == "PARTIAL" and Path(lesson["outputPath"]).is_file()
    assert session(store, lesson["id"])["status"] == "PARTIAL" and dashboard(store)["runtime"]["title"] == "Audio salvato"
    assert not stop or lesson["stopped"] and response(store, stop["requestID"]), "the stop counts, and its request is answered"
    worker.shutdown()


def test_a_lesson_that_does_not_fit_on_the_disk_waits_for_room(store, monkeypatch):
    """The state is written, the audio is not: no attempt is spent while there is no room, and none leaves a file behind."""
    clock = Clock()
    begun = clock.now
    timetable(store, ("a", "Matematica", begun, 60))
    worker = make_worker(store, clock)
    worker.tick()
    time.sleep(0.3)
    exports, begin = [], worker._start_export
    usage = capture_linux.shutil.disk_usage

    def fails(identity):
        exports.append(identity)
        Path(worker.sessions[identity]["exportTemporaryPath"]).write_bytes(b"as much as there was room for")
        return capture_linux.BackgroundCommand([sys.executable, "-c", "raise SystemExit(1)"], worker._child_env())
    worker._start_export = fails
    monkeypatch.setattr(capture_linux.shutil, "disk_usage", lambda path: usage(path)._replace(free=2**20))
    told = []
    monkeypatch.setattr(capture_linux, "notify", lambda summary, body: told.append(summary))
    clock.now = begun + timedelta(minutes=62)
    settle(worker)
    assert NO_SPACE in attempts(worker)[0]["reason"]
    for _ in range(5):
        clock.advance(minutes=1)
        settle(worker)
    assert told == ["Registrazione terminata", "Audio non salvato"]  # Once, not at every attempt.
    assert len(exports) == 1 and worker.title == capture_linux.NOT_SAVED_TITLE and NO_SPACE in dashboard(store)["runtime"]["detail"]
    assert not list(Path(store.config()["outputDirectory"]).glob(".capture-*.tmp"))
    worker._start_export = begin
    monkeypatch.setattr(capture_linux.shutil, "disk_usage", usage)
    clock.advance(minutes=1)
    settle(worker)
    [lesson] = attempts(worker)
    assert lesson["status"] == "PARTIAL" and Path(lesson["outputPath"]).is_file()
    worker.shutdown()


def test_room_that_runs_out_while_a_lesson_is_saved_spends_no_attempt(store, monkeypatch):
    """Two lessons wait and there is room for one: "saved as soon as there is room" is true also for the second."""
    clock = Clock()
    begun = clock.now
    timetable(store, ("a", "Matematica", begun, 60))
    worker = make_worker(store, clock)
    worker.tick()
    time.sleep(0.3)
    room, begin, usage = [True], worker._start_export, capture_linux.shutil.disk_usage
    monkeypatch.setattr(capture_linux.shutil, "disk_usage", lambda path: usage(path) if room[0] else usage(path)._replace(free=2**20))

    def fails(identity):
        room[0] = False
        return capture_linux.BackgroundCommand([sys.executable, "-c", "raise SystemExit(1)"], worker._child_env())
    worker._start_export = fails
    clock.now = begun + timedelta(minutes=62)
    for _ in range(3):
        room[0] = True
        settle(worker)
        clock.advance(minutes=1)
    assert attempts(worker)[0]["status"] == "FAILED" and NO_SPACE in attempts(worker)[0]["reason"]
    worker._start_export, room[0] = begin, True
    clock.advance(minutes=1)
    settle(worker)
    [lesson] = attempts(worker)
    assert lesson["status"] == "PARTIAL" and Path(lesson["outputPath"]).is_file()
    worker.shutdown()


def test_a_file_of_the_student_that_takes_the_name_during_the_lesson_does_not_cost_the_audio(store):
    clock = Clock()
    begun = clock.now
    timetable(store, ("a", "Matematica", begun, 60))
    worker = make_worker(store, clock)
    worker.tick()
    time.sleep(0.3)
    own = Path(store.config()["outputDirectory"]) / f"{capture_linux.output_stem(store.schedule()['events'][0])}.m4a"
    own.parent.mkdir(parents=True, exist_ok=True)
    own.write_bytes(b"put here by the student")
    clock.now = begun + timedelta(minutes=62)
    settle(worker)
    [lesson] = attempts(worker)
    assert lesson["status"] in {"COMPLETED", "PARTIAL"} and Path(lesson["outputPath"]).is_file() and Path(lesson["outputPath"]) != own
    assert own.read_bytes() == b"put here by the student"
    worker.shutdown()


def test_invalid_requests_are_rejected_and_disable_ends_the_loop(store):
    clock = Clock()
    worker = make_worker(store, clock)
    expired = uuid.uuid4().hex
    atomic_json_write(store.directory / "requests" / f"{expired}.json", {
        "schemaVersion": 1, "id": expired, "action": "test", "payload": {},
        "createdAt": capture.iso(clock.now - timedelta(minutes=5)), "expiresAt": capture.iso(clock.now - timedelta(minutes=4))})
    unknown = capture.request(store, "dance", wait_seconds=0)
    worker.tick()
    assert response(store, expired) == {"status": "REJECTED", "requestID": expired, "message": "Il registratore ha ricevuto la richiesta troppo tardi: riprova.",
                                        "sessionID": None, "outputPath": None}
    assert response(store, unknown["requestID"])["status"] == "REJECTED"
    assert not list((store.directory / "requests").glob("*.json"))
    config = store.config()
    config["enabled"] = False
    store.save_config(config)
    assert worker.tick() is False
    worker.shutdown()


def test_restart_marks_unfinished_sessions_interrupted_and_lease_is_exclusive(store):
    clock = Clock()
    identity = str(uuid.uuid4())
    stage = Path(store.config()["stageDirectory"]) / identity
    event = standalone_event(clock.now)
    atomic_json_write(store.directory / "sessions" / f"{identity}.json", {
        "schemaVersion": 1, "id": identity, "event": event, "directory": str(stage), "actualStart": capture.iso(clock.now),
        "actualStop": None, "status": "RECORDING", "partial": False, "reason": "", "segments": [], "outputPath": None,
        "destinationDirectory": store.config()["outputDirectory"], "durationSeconds": None, "requestID": None,
        "isTest": False, "exportSHA256": None, "exportTemporaryPath": None})
    worker = make_worker(store, clock)
    assert session(store, identity)["status"] == "INTERRUPTED"
    with pytest.raises(capture_linux.CaptureBusyError):
        make_worker(store, clock)
    worker.shutdown()


def test_recorder_prefers_pipewire_then_pulse_through_ffmpeg(monkeypatch):
    monkeypatch.delenv(capture_linux.RECORDER_ENV, raising=False)
    tools = {"pw-record": "/usr/bin/pw-record", "ffmpeg": "/usr/bin/ffmpeg"}
    raw = "pw-record [options] [<file>|-]\n  -a, --raw                             RAW mode\n"
    command = capture_linux.recorder_command("lecture.monitor", which=tools.get, help_of=lambda _: raw)
    assert command[:2] == ["/usr/bin/pw-record", "--raw"] and command[-3:] == ["--target", "lecture.monitor", "-"]
    assert ["--rate", "48000"] == command[2:4] and "s16" in command
    fallback = capture_linux.recorder_command("", which={"ffmpeg": "/usr/bin/ffmpeg"}.get)
    assert fallback[0] == "/usr/bin/ffmpeg" and fallback[fallback.index("-i") + 1] == "default"
    assert fallback[-3:] == ["-f", "s16le", "-"]
    monkeypatch.setenv(capture_linux.RECORDER_ENV, "ffmpeg")
    assert capture_linux.recorder_command("", which=tools.get)[0] == "/usr/bin/ffmpeg"
    with pytest.raises(capture.CaptureError, match="PipeWire"):
        capture_linux.recorder_command("", which=lambda _: None)


def test_notifications_are_opt_in(monkeypatch):
    calls = []
    monkeypatch.setattr(capture_linux.shutil, "which", lambda name: f"/usr/bin/{name}")
    monkeypatch.setattr(capture_linux.subprocess, "run", lambda command, **kwargs: calls.append(command))
    monkeypatch.delenv(capture_linux.NOTIFY_ENV, raising=False)
    capture_linux.notify("Registrazione in corso", "Lezione")
    assert calls == []
    monkeypatch.setenv(capture_linux.NOTIFY_ENV, "1")
    capture_linux.notify("Registrazione in corso", "Lezione")
    assert calls == [["/usr/bin/notify-send", "--app-name=MyNotes Capture", "Registrazione in corso", "Lezione"]]


def test_service_unit_quotes_paths_and_mirrors_the_launch_agent(tmp_path):
    workspace = tmp_path / 'corsi "A" & 100% $HOME'
    text = capture_linux.unit_text(Path("/opt/mynotes/venv/bin/python"), workspace, tmp_path / "Capture")
    exec_start = next(line for line in text.splitlines() if line.startswith("ExecStart="))
    assert exec_start.startswith('ExecStart="/opt/mynotes/venv/bin/python" "-I" "-X" "utf8" "-m" "mynotes.capture_linux"')
    assert '\\"A\\" & 100%% $$HOME' in exec_start
    for line in ("Restart=on-failure", "RestartSec=30", "KillMode=mixed", "WantedBy=default.target",
                 'Environment="MYNOTES_CAPTURE_NOTIFY=1"'):
        assert line in text.splitlines()
    with pytest.raises(capture.CaptureError):
        capture_linux.unit_text(Path("/usr/bin/python3"), tmp_path / "bad\nname", tmp_path)
    with pytest.raises(capture.CaptureError):
        capture_linux.unit_text(Path("python3"), workspace, tmp_path)


def test_service_unit_carries_the_recorder_settings_of_the_enabling_shell(tmp_path):
    settings = capture_linux.recorder_environment({"MYNOTES_CAPTURE_SOURCE": "alsa_input.usb-mic", "MYNOTES_CAPTURE_RECORDER": "ffmpeg",
                                                   "MYNOTES_CAPTURE_NOTIFY": "0", "HOME": "/home/someone"})
    assert settings == {"MYNOTES_CAPTURE_SOURCE": "alsa_input.usb-mic", "MYNOTES_CAPTURE_RECORDER": "ffmpeg"}
    text = capture_linux.unit_text(Path("/opt/mynotes/venv/bin/python"), tmp_path / "w", tmp_path / "Capture", settings)
    assert [line for line in text.splitlines() if line.startswith("Environment=")] == [
        'Environment="MYNOTES_CAPTURE_NOTIFY=1"', 'Environment="MYNOTES_CAPTURE_RECORDER=ffmpeg"',
        'Environment="MYNOTES_CAPTURE_SOURCE=alsa_input.usb-mic"']
    assert capture_linux.recorder_environment({}) == {}
    with pytest.raises(capture.CaptureError, match="pw-record or ffmpeg"):
        capture_linux.recorder_environment({"MYNOTES_CAPTURE_RECORDER": "arecord"})


def installed_versions(root: Path, *versions: str) -> Path:
    """`setup_runtime.py`'s layout: versions/<v>/venv/bin/python and a `current` symlink."""
    for version in versions:
        python = root / "versions" / version / "venv/bin/python"
        python.parent.mkdir(parents=True)
        python.write_text("#!/bin/sh\n")
    (root / "current").symlink_to(root / "versions" / versions[0])
    return root


def test_the_service_names_the_current_version_of_an_installed_runtime(tmp_path):
    app = installed_versions(tmp_path / "app", "0.4.1", "0.4.2")
    selected = app / "versions/0.4.1/venv/bin/python"
    assert capture_linux.stable_python(selected) == app / "current/venv/bin/python"
    other = app / "versions/0.4.2/venv/bin/python"  # Installed, but not the one `current` selects.
    assert capture_linux.stable_python(other) == other
    checkout = tmp_path / "checkout/.venv/bin/python"
    assert capture_linux.stable_python(checkout) == checkout


def test_after_an_update_the_recorder_exports_with_the_new_version(store, monkeypatch, tmp_path):
    app = installed_versions(tmp_path / "app", "0.4.1", "0.4.2")
    monkeypatch.setattr(sys, "executable", str(app / "versions/0.4.1/venv/bin/python"))
    store.save_config(store.config())
    worker = make_worker(store, Clock())
    (app / "current").unlink()
    (app / "current").symlink_to(app / "versions/0.4.2")
    assert Path(worker._python()[0]).resolve().is_relative_to(app / "versions/0.4.2")
    worker.shutdown()


def test_enable_rewrites_and_restarts_a_running_service_whose_unit_is_outdated(store, monkeypatch, tmp_path):
    """After an update the old unit named versions/<old>/…/python; `capture enable` must not answer alreadyRunning."""
    app = installed_versions(tmp_path / "app", "0.4.2")
    monkeypatch.setattr(sys, "executable", str(app / "versions/0.4.2/venv/bin/python"))
    monkeypatch.setattr(capture_linux, "recorder_available", lambda: True)
    monkeypatch.setattr(capture_linux, "capture_status", lambda _store: {"running": True})
    monkeypatch.delenv("MYNOTES_CAPTURE_SOURCE", raising=False)
    monkeypatch.delenv("MYNOTES_CAPTURE_RECORDER", raising=False)
    home = capture.runtime_home().resolve()
    home.mkdir(parents=True, exist_ok=True)
    workspace = store.workspace.root.resolve()
    (home / "active.json").write_text(json.dumps({"workspace": str(workspace)}))
    unit = capture_linux.unit_path()
    unit.parent.mkdir(parents=True, exist_ok=True)
    unit.write_text(capture_linux.unit_text(app / "versions/0.4.1/venv/bin/python", workspace, home))
    run, calls = fake_systemctl()
    assert capture_linux.set_enabled(store, True, systemctl=run) == {"status": "ENABLED", "audioReadinessVerified": False}
    assert calls == [("daemon-reload",), ("enable", "mynotes-capture.service"), ("restart", "mynotes-capture.service")]
    assert f'ExecStart="{app / "current/venv/bin/python"}"' in unit.read_text()
    calls.clear()
    assert capture_linux.set_enabled(store, True, systemctl=run) == {"status": "ENABLED", "alreadyRunning": True}
    assert calls == []  # Up to date: nothing to restart.
    monkeypatch.setenv("MYNOTES_CAPTURE_SOURCE", "alsa_input.usb-mic")  # A new recorder setting is a change too.
    assert "alreadyRunning" not in capture_linux.set_enabled(store, True, systemctl=run)
    assert calls[-1] == ("restart", "mynotes-capture.service")
    assert 'Environment="MYNOTES_CAPTURE_SOURCE=alsa_input.usb-mic"' in unit.read_text().splitlines()


def fake_systemctl(fail=None):
    calls = []

    def run(*arguments):
        calls.append(arguments)
        failed = fail is not None and arguments[0] == fail
        return subprocess.CompletedProcess(["systemctl", "--user", *arguments], int(failed), "", "unavailable" if failed else "")
    return run, calls


def test_enable_installs_and_starts_the_user_service(store, monkeypatch):
    monkeypatch.setattr(capture_linux, "recorder_available", lambda: True)
    run, calls = fake_systemctl()
    assert capture_linux.set_enabled(store, True, systemctl=run) == {"status": "ENABLED", "audioReadinessVerified": False}
    assert calls == [("daemon-reload",), ("enable", "mynotes-capture.service"), ("restart", "mynotes-capture.service")]
    unit = capture_linux.unit_path()
    assert unit == Path(store.workspace.root.parent / "xdg/systemd/user/mynotes-capture.service")
    assert f'"{sys.executable}"' in unit.read_text() and str(store.workspace.root.resolve()) in unit.read_text()
    assert json.loads((capture.runtime_home() / "active.json").read_text())["workspace"] == str(store.workspace.root.resolve())
    assert capture.standalone_supported(store) is True

    calls.clear()
    assert capture_linux.set_enabled(store, False, systemctl=run) == {"status": "DISABLED"}
    assert calls == [("disable", "--now", "mynotes-capture.service"), ("daemon-reload",)]
    assert not unit.exists() and not (capture.runtime_home() / "active.json").exists()
    assert store.config()["enabled"] is False
    assert capture.standalone_supported(store) is False


def initialized(root):
    from mynotes.workspace import Workspace
    workspace = Workspace(root)
    workspace.initialize()
    return capture.CaptureStore(workspace)


def test_another_workspace_is_refused_and_the_advice_works(store, monkeypatch, tmp_path):
    """The installed service decides, even when active.json of this Capture home says something else."""
    monkeypatch.setattr(capture_linux, "recorder_available", lambda: True)
    run, calls = fake_systemctl()
    other = initialized(tmp_path / "other $5 100% workspace")
    unit = capture_linux.unit_path()
    unit.parent.mkdir(parents=True, exist_ok=True)
    unit.write_text(capture_linux.unit_text(Path(sys.executable), other.workspace.root.resolve(), capture.runtime_home().resolve()))
    before = unit.read_text()
    capture.runtime_home().mkdir(parents=True, exist_ok=True)
    (capture.runtime_home() / "active.json").write_text(json.dumps({"workspace": str(store.workspace.root.resolve())}))
    for enabled in (True, False):
        with pytest.raises(capture.CaptureError, match="un’altra cartella di lavoro"):
            capture_linux.set_enabled(store, enabled, systemctl=run)
    assert calls == [] and unit.read_text() == before
    assert capture_linux.set_enabled(other, False, systemctl=run) == {"status": "DISABLED"}
    assert capture_linux.set_enabled(store, True, systemctl=run)["status"] == "ENABLED"


def test_a_moved_workspace_takes_its_service_over(store, monkeypatch, tmp_path):
    monkeypatch.setattr(capture_linux, "recorder_available", lambda: True)
    run, _ = fake_systemctl()
    home = capture.runtime_home().resolve()
    home.mkdir(parents=True, exist_ok=True)
    unit = capture_linux.unit_path()
    unit.parent.mkdir(parents=True, exist_ok=True)
    unit.write_text(capture_linux.unit_text(Path(sys.executable), tmp_path / "gone", home))
    (home / "active.json").write_text(json.dumps({"workspace": str(tmp_path / "gone")}))
    assert capture_linux.set_enabled(store, True, systemctl=run)["status"] == "ENABLED"
    assert capture_linux.installed_option("--workspace") == str(store.workspace.root.resolve())
    assert json.loads((home / "active.json").read_text())["workspace"] == str(store.workspace.root.resolve())


def test_a_recording_in_the_capture_home_of_the_service_is_not_interrupted(store, monkeypatch, tmp_path):
    from mynotes import file_lock
    monkeypatch.setattr(capture_linux, "recorder_available", lambda: True)
    recording_home = tmp_path / "first home"
    recording_home.mkdir()
    unit = capture_linux.unit_path()
    unit.parent.mkdir(parents=True, exist_ok=True)
    unit.write_text(capture_linux.unit_text(Path(sys.executable), store.workspace.root.resolve(), recording_home))
    run, calls = fake_systemctl()
    with (recording_home / "update.lock").open("a+b") as lease:
        file_lock.flock(lease, file_lock.LOCK_EX)
        with pytest.raises(capture.CaptureError, match="Finish the active recording"):
            capture_linux.set_enabled(store, True, systemctl=run)
    assert calls == []


def test_failed_service_start_rolls_back(store, monkeypatch):
    monkeypatch.setattr(capture_linux, "recorder_available", lambda: True)
    config = store.config()
    config["enabled"] = False
    store.save_config(config)
    run, calls = fake_systemctl(fail="restart")
    with pytest.raises(capture.CaptureError, match="could not start"):
        capture_linux.set_enabled(store, True, systemctl=run)
    assert calls[-2:] == [("disable", "--now", "mynotes-capture.service"), ("daemon-reload",)]
    assert not capture_linux.unit_path().exists()
    assert store.config()["enabled"] is False
    assert not (capture.runtime_home() / "active.json").exists()


def test_enable_is_refused_while_the_recorder_holds_the_update_lease(store, monkeypatch):
    from mynotes import file_lock
    monkeypatch.setattr(capture_linux, "recorder_available", lambda: True)
    home = capture.runtime_home()
    home.mkdir(parents=True, exist_ok=True)
    with (home / "update.lock").open("a+b") as lease:
        file_lock.flock(lease, file_lock.LOCK_EX)
        with pytest.raises(capture.CaptureError, match="Finish the active recording"):
            capture_linux.set_enabled(store, True, systemctl=fake_systemctl()[0])


def install_guard():
    spec = importlib.util.spec_from_file_location("capture_install_guard", Path(__file__).parents[1] / "scripts/capture_install_guard.py")
    guard = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(guard)
    return guard


@pytest.mark.parametrize("name", ["plain", "with space", 'quote " and \\\\ slash', "100% $HOME $$5 è"])
def test_the_app_and_the_installer_read_the_same_service(name, monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    unit = capture_linux.unit_path()
    unit.parent.mkdir(parents=True)
    unit.write_text(capture_linux.unit_text(Path(sys.executable), tmp_path / name, tmp_path / "home"), encoding="utf-8")
    for read in (capture_linux.installed_option, lambda option: install_guard().installed_option(unit, option)):
        assert (read("--workspace"), read("--capture-home"), read("--absent")) == (str(tmp_path / name), str(tmp_path / "home"), None)


def test_install_guard_restarts_the_systemd_service(tmp_path, monkeypatch):
    guard = install_guard()
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    monkeypatch.setattr(guard, "LINUX", True)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    home = tmp_path / "Capture"
    home.mkdir()
    (home / "active.json").write_text(json.dumps({"workspace": str(tmp_path / "workspace")}))
    unit = tmp_path / "xdg/systemd/user/mynotes-capture.service"
    unit.parent.mkdir(parents=True)
    unit.write_text(capture_linux.unit_text(Path(sys.executable), tmp_path / "workspace", home))
    monkeypatch.setenv("MYNOTES_CAPTURE_HOME", str(home))
    monkeypatch.setattr(sys, "argv", ["guard", sys.executable, "-c", "raise SystemExit(0)"])
    calls = []
    monkeypatch.setattr(guard.subprocess, "run", lambda command, **kwargs: calls.append(command) or subprocess.CompletedProcess(command, 0))
    assert guard.main() == 0
    assert calls == [["systemctl", "--user", "stop", "mynotes-capture.service"],
                     ["systemctl", "--user", "start", "mynotes-capture.service"]]


def test_scheduled_lessons_start_alone_and_elapsed_ones_are_reported(store, monkeypatch, tmp_path):
    monkeypatch.setenv("MYNOTES_USER_HOME", str(tmp_path / "user"))
    first = onboarding.add_first_course(store.workspace, "Economia")["code"]
    second = onboarding.add_first_course(store.workspace, "Finanza")["code"]
    now = datetime.now(UTC).replace(microsecond=0)
    at = lambda **delta: capture.iso(now + timedelta(**delta))  # noqa: E731
    capture.import_schedule(store, {"events": [
        {"courseCode": first, "lessonNumber": 1, "title": "Economia", "startsAt": at(hours=-3), "endsAt": at(hours=-2)},
        {"courseCode": first, "lessonNumber": 2, "title": "Economia", "startsAt": at(minutes=-1), "endsAt": at(minutes=30)},
        {"courseCode": first, "lessonNumber": 3, "title": "FIN L3", "startsAt": at(days=1), "endsAt": at(days=1, hours=1)},
        {"courseCode": second, "lessonNumber": 3, "title": "FIN L3", "startsAt": at(days=2), "endsAt": at(days=2, hours=1)},
    ]})
    config = store.config()
    config["enabled"] = True
    store.save_config(config)
    told = []
    monkeypatch.setattr(capture_linux, "notify", lambda *message: told.append(message))
    worker = make_worker(store, Clock())
    worker.tick()
    assert sorted(summary for summary, _ in told) == ["Lezione non registrata", "Registrazione in corso"]
    assert worker.current is not None and worker.current["event"]["lessonNumber"] == 2
    assert worker.current["partial"] is True and "Started late" in worker.current["reason"]
    sessions = [json.loads(path.read_text()) for path in (store.directory / "sessions").glob("*.json")]
    assert [s["event"]["lessonNumber"] for s in sessions if s["status"] == "MISSED"] == [1]
    runtime = json.loads(store.runtime_path.read_text())
    assert sorted(runtime["scheduleIssues"]) == ["FIN L3: Duplicate recording filename"] * 2
    worker.shutdown()
    assert session(store, runtime["currentSession"]["id"])["status"] == "INTERRUPTED"


def mode(path: Path) -> int:
    return stat.S_IMODE(path.stat().st_mode)


def test_recordings_and_their_folders_are_owner_only(store):
    previous = os.umask(0o022)
    try:
        clock = Clock()
        stage_root = Path(store.config()["stageDirectory"])
        stage_root.chmod(0o755)
        worker = make_worker(store, clock)
        started = capture.request(store, "start", {"event": standalone_event(clock.now)}, wait_seconds=0)
        worker.tick()
        record = session(store, response(store, started["requestID"])["sessionID"])
        deadline = time.monotonic() + 10
        while not list(Path(record["directory"]).glob("*.wav")) and time.monotonic() < deadline:
            time.sleep(0.05)
        segments = list(Path(record["directory"]).glob("*.wav"))
        assert segments and all(mode(path) == 0o600 for path in segments)
        capture.request(store, "stop", wait_seconds=0)
        settle(worker)
        audio = Path(session(store, record["id"])["outputPath"])
        assert audio.is_file() and mode(audio) == 0o600
        for folder in (capture.runtime_home(), stage_root, Path(record["directory"]), store.directory,
                       store.directory / "requests", store.directory / "responses", store.directory / "sessions"):
            assert mode(folder) == 0o700, folder
        assert all(mode(path) == 0o600 for path in (store.directory / "sessions").glob("*.json"))
        worker.shutdown()
    finally:
        os.umask(previous)
