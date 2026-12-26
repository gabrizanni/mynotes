from __future__ import annotations

import subprocess
import uuid
import wave
from pathlib import Path
from xml.etree import ElementTree as ET

import pytest

from mynotes import capture, capture_windows
from mynotes.utils import atomic_json_write
from mynotes.workspace import Workspace


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("MYNOTES_CAPTURE_HOME", str(tmp_path / "private Capture"))
    workspace = Workspace.from_value(tmp_path / "corsi & lezioni")
    workspace.initialize()
    result = capture.CaptureStore(workspace)
    capture.configure(result, {})
    return result


def test_task_identity_and_paths_are_scoped_to_current_user(tmp_path):
    sid = "S-1-5-21-100-101-102-1001"
    binary = tmp_path / "MyNotes program" / "MyNotes.Capture.exe"
    workspace = tmp_path / "corsi & lezioni"
    home = tmp_path / "private Capture"
    xml = ET.fromstring(capture_windows.task_xml(sid, binary, workspace, home))
    ns = {"t": capture_windows.TASK_NAMESPACE}
    assert capture_windows.task_name(sid) == f"MyNotes Capture {sid}"
    assert xml.findtext("t:Principals/t:Principal/t:UserId", namespaces=ns) == sid
    assert xml.findtext("t:Principals/t:Principal/t:LogonType", namespaces=ns) == "InteractiveToken"
    assert xml.findtext("t:Principals/t:Principal/t:RunLevel", namespaces=ns) == "LeastPrivilege"
    assert xml.findtext("t:Actions/t:Exec/t:Command", namespaces=ns) == str(binary)
    assert xml.findtext("t:Actions/t:Exec/t:Arguments", namespaces=ns) == (
        f'--workspace "{workspace}" --capture-home "{home}"'
    )
    assert int(xml.findtext("t:Settings/t:RestartOnFailure/t:Count", namespaces=ns)) == 255  # One byte: more is not a valid task.


def test_failed_task_start_rolls_back_config(store, monkeypatch, tmp_path):
    binary = tmp_path / "MyNotes.Capture.exe"
    binary.touch()
    monkeypatch.setenv("MYNOTES_CAPTURE_EXE", str(binary))
    monkeypatch.setattr(capture_windows, "_user_sid", lambda: "S-1-5-21-100-101-102-1001")
    commands = []

    def fake_task(action, name, *arguments):
        commands.append(action)
        return subprocess.CompletedProcess([action, name, *arguments], int(action == "/Run"), "", "unavailable")

    monkeypatch.setattr(capture_windows, "_task", fake_task)
    with pytest.raises(capture.CaptureError, match="could not start"):
        capture_windows.set_enabled(store, True)
    assert commands == ["/Create", "/Run", "/Delete"]
    assert store.config()["enabled"] is False
    assert not (capture.runtime_home() / "active.json").exists()


def test_export_converts_multiple_wavs_and_preserves_final_output(store):
    session_id = str(uuid.uuid4())
    stage = store.directory / session_id
    stage.mkdir()
    destination = stage / "microphone-test.m4a"
    temporary = stage / (f".capture-{session_id}-" + "1" * 32 + ".tmp")
    destination.write_bytes(b"original")
    for index, rate in enumerate((16_000, 48_000)):
        filename = stage / f"{index:019d}-{uuid.uuid4().hex}.wav"
        with wave.open(str(filename), "wb") as audio:
            audio.setnchannels(1)
            audio.setsampwidth(2)
            audio.setframerate(rate)
            audio.writeframes(b"\x00\x08" * (rate // 2))
    atomic_json_write(store.directory / "sessions" / f"{session_id}.json", {
        "id": session_id, "status": "EXPORTING", "directory": str(stage),
        "outputPath": str(destination), "exportTemporaryPath": str(temporary),
    })

    assert capture_windows.export(store, session_id) == pytest.approx(1.0, rel=0.01)
    assert capture_windows.valid_audio(temporary)
    assert destination.read_bytes() == b"original"
    with pytest.raises(FileExistsError):
        capture_windows.export(store, session_id)
    assert capture_windows.valid_audio(temporary)


def test_the_first_recording_without_a_calendar_makes_its_folder(store):
    identity = str(uuid.uuid4())
    stage = store.directory / identity
    stage.mkdir()
    with wave.open(str(stage / f"{0:019d}-{uuid.uuid4().hex}.wav"), "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(48_000)
        audio.writeframes(b"\x00\x08" * 48_000)
    destination = store.workspace.root / "recordings" / "capture" / "STAT" / "lesson.m4a"
    temporary = destination.parent / f".capture-{identity}-{uuid.uuid4().hex}.tmp"
    assert not destination.parent.exists()
    atomic_json_write(store.directory / "sessions" / f"{identity}.json", {
        "id": identity, "status": "EXPORTING", "directory": str(stage), "outputPath": str(destination), "exportTemporaryPath": str(temporary)})
    assert capture_windows.export(store, identity) == pytest.approx(1.0, rel=0.01)
    assert capture_windows.valid_audio(temporary)


def test_a_lesson_begun_before_an_update_of_the_recorder_is_one_file(store):
    """Until 0.5.1 a piece was staged as the microphone gave it, in 32-bit stereo; now it is 16-bit mono."""
    import av

    identity = str(uuid.uuid4())
    stage, destination = store.workspace.root / "stage" / identity, store.workspace.root / "audio" / "DEMO_L02.m4a"
    stage.mkdir(parents=True)
    for index, (codec, form, layout) in enumerate([("pcm_f32le", "flt", "stereo"), ("pcm_s16le", "s16", "mono")] * 2):
        with av.open(str(stage / f"{index:019d}-{uuid.uuid4().hex}.wav"), "w") as output:
            stream = output.add_stream(codec, rate=48_000, layout=layout)
            frame = av.AudioFrame(format=form, layout=layout, samples=48_000)
            frame.sample_rate = 48_000
            frame.planes[0].update(bytes(frame.planes[0].buffer_size))
            output.mux(stream.encode(frame))
            output.mux(stream.encode(None))
    temporary = destination.parent / f".capture-{identity}-{uuid.uuid4().hex}.tmp"
    atomic_json_write(store.directory / "sessions" / f"{identity}.json", {
        "id": identity, "status": "EXPORTING", "directory": str(stage), "outputPath": str(destination), "exportTemporaryPath": str(temporary)})
    assert capture_windows.export(store, identity) == pytest.approx(4.0, abs=0.01)
    assert capture_windows.valid_audio(temporary)


@pytest.mark.parametrize("damaged", [b"", b"RIFF\x00\x00\x00\x00WAVE", b"\x00" * 4096], ids=["empty", "cut", "zeroed"])
def test_a_segment_damaged_by_a_power_cut_does_not_lose_the_rest_of_the_lesson(store, damaged):
    identity = str(uuid.uuid4())
    stage, destination = store.workspace.root / "stage" / identity, store.workspace.root / "audio" / "DEMO_L02.m4a"
    stage.mkdir(parents=True)
    destination.parent.mkdir(parents=True, exist_ok=True)
    for index in (1, 3):
        with wave.open(str(stage / f"{index:019d}-{uuid.uuid4().hex}.wav"), "wb") as output:
            output.setparams((1, 2, 48_000, 0, "NONE", "not compressed"))
            output.writeframes(b"\x01\x00" * 48_000)
    broken = stage / f"{2:019d}-{uuid.uuid4().hex}.wav"
    broken.write_bytes(damaged)
    receipt = {"id": identity, "status": "EXPORTING", "directory": str(stage), "outputPath": str(destination), "partial": False,
               "exportTemporaryPath": str(destination.parent / f".capture-{identity}-{uuid.uuid4().hex}.tmp")}
    path = store.directory / "sessions" / f"{identity}.json"
    atomic_json_write(path, receipt)
    # An attempt reported as complete never hides a hole: it fails, becomes partial, and is recovered.
    with pytest.raises((OSError, ValueError)):
        capture_windows.export(store, identity)
    assert not Path(receipt["exportTemporaryPath"]).exists()
    atomic_json_write(path, {**receipt, "partial": True})
    assert capture_windows.export(store, identity) == pytest.approx(2, abs=0.1)
    assert broken.read_bytes() == damaged


def test_installer_quiesce_reports_owned_task_state_and_checks_worker(monkeypatch, tmp_path):
    binary = tmp_path / "MyNotes.Capture.exe"
    calls = []

    def control(operation, target):
        calls.append((operation, target))
        return {"quiesce": "ENABLED", "resume": "RESUMED"}[operation]

    def still_running(home):
        raise capture.CaptureError(f"Still running in {home}")

    monkeypatch.setattr(capture_windows, "_control_task", control)
    monkeypatch.setattr(capture_windows, "_verify_worker_stopped", still_running)
    with pytest.raises(capture.CaptureError, match="Still running"):
        capture_windows.maintenance("quiesce", binary, tmp_path)
    assert calls == [("quiesce", binary), ("resume", binary)]


@pytest.mark.parametrize(("prior", "expected"), [("ABSENT", "ABSENT"), ("DISABLED", "REMOVED")])
def test_installer_remove_is_idempotent_for_absent_task(monkeypatch, tmp_path, prior, expected):
    binary = tmp_path / "MyNotes.Capture.exe"
    calls = []

    def control(operation, target):
        assert target == binary
        calls.append(operation)
        return {"quiesce": prior, "remove": "REMOVED"}[operation]

    monkeypatch.setattr(capture_windows, "_control_task", control)
    assert capture_windows.maintenance("remove", binary, tmp_path) == expected
    assert calls == (["quiesce"] if prior == "ABSENT" else ["quiesce", "remove"])
    assert not list(tmp_path.iterdir())


def test_maintenance_uses_native_result_tokens(monkeypatch, tmp_path):
    binary = tmp_path / "MyNotes.Capture.exe"
    monkeypatch.setattr(capture_windows, "_user_sid", lambda: "S-1-5-21-100-101-102-1001")

    def run(tool, *args, environment):
        assert tool.endswith("powershell.exe")
        assert environment["MYNOTES_INSTALLER_CAPTURE_OPERATION"] == "quiesce"
        assert environment["MYNOTES_INSTALLER_CAPTURE_TASK"] == "MyNotes Capture S-1-5-21-100-101-102-1001"
        assert environment["MYNOTES_INSTALLER_CAPTURE_EXE"] == str(binary)
        return subprocess.CompletedProcess([tool, *args], 0, "ABSENT\n", "")

    monkeypatch.setattr(capture_windows, "_system_tool", run)
    assert capture_windows.maintenance("quiesce", binary, tmp_path) == "ABSENT"


@pytest.mark.parametrize("exists", [True, False], ids=["another workspace", "moved or deleted"])
def test_only_a_workspace_that_still_exists_keeps_the_recorder(store, tmp_path, monkeypatch, exists):
    binary = tmp_path / "MyNotes.Capture.exe"
    binary.touch()
    monkeypatch.setenv("MYNOTES_CAPTURE_EXE", str(binary))
    monkeypatch.setattr(capture_windows, "_user_sid", lambda: "S-1-5-21-100-101-102-1001")
    monkeypatch.setattr(capture_windows, "_control_task", lambda operation, target: "ABSENT")
    # A renamed folder brings its own state along: enabled, with the old recorder still running.
    monkeypatch.setattr(capture_windows, "capture_status", lambda _store: {"running": True})
    config = store.config()
    config["enabled"] = True
    store.save_config(config)
    commands = []
    monkeypatch.setattr(capture_windows, "_task", lambda action, name, *arguments:
                        commands.append(action) or subprocess.CompletedProcess([action], 0, "", ""))
    owner = Workspace(tmp_path / "first workspace")
    if exists:
        owner.initialize()
    active = capture.runtime_home() / "active.json"
    active.parent.mkdir(parents=True, exist_ok=True)
    atomic_json_write(active, {"workspace": str(owner.root)})
    if exists:
        with pytest.raises(capture.CaptureError, match="è già di un’altra cartella di lavoro"):
            capture_windows.set_enabled(store, True)
        assert commands == [] and capture.read_json(active) == {"workspace": str(owner.root)}
    else:
        assert "alreadyRunning" not in capture_windows.set_enabled(store, True)
        assert "/Create" in commands and capture.read_json(active) == {"workspace": str(store.workspace.root)}


def test_normal_disable_handles_stale_configuration_without_a_task(store, tmp_path, monkeypatch):
    binary = tmp_path / "MyNotes.Capture.exe"
    binary.touch()
    monkeypatch.setenv("MYNOTES_CAPTURE_EXE", str(binary))
    monkeypatch.setattr(capture_windows, "_user_sid", lambda: "S-1-5-21-100-101-102-1001")
    monkeypatch.setattr(capture_windows, "_control_task", lambda operation, target: "ABSENT")
    config = store.config()
    config["enabled"] = True
    store.save_config(config)
    active = capture.runtime_home() / "active.json"
    atomic_json_write(active, {"workspace": str(store.workspace.root)})
    assert capture_windows.set_enabled(store, False) == {"status": "DISABLED"}
    assert not active.exists()
    assert store.config()["enabled"] is False
