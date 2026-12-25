"""The recorder of the Mac, with a microphone, on a computer of GitHub. Never on the Mac of a student: it plays and records.

It plays a generated speech into a virtual cable, records it with the real recorder as lessons, and kills the recorder in
the middle of them. Every second of what was saved is then looked for in the speech, so holes are measured, not listened for.

    recorder_mac.py --new "MyNotes Capture.app" --old "MyNotes Capture.app" --microphone PROGRAM --out FOLDER
"""
from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
import time
import traceback
import wave
from datetime import UTC, datetime, timedelta
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
RATE = 4000  # Enough to recognise a piece of speech, to a quarter of a millisecond.
F_FULLFSYNC = 51
PLANT = """
from mynotes.capture import CaptureStore, _save_enabled, configure
from mynotes.capture_courses import add_course
from mynotes.workspace import Workspace
workspace = Workspace.from_value(None)
workspace.initialize()
code = add_course(workspace, "Rhetoric")["course"]["code"]
store = CaptureStore(workspace)
store.prepare()
configure(store, {"recordAfterSeconds": 0})
_save_enabled(store, True)
print(code)
"""


def run(*command, **more) -> str:
    done = subprocess.run([str(part) for part in command], capture_output=True, text=True, **more)
    if done.returncode:
        raise RuntimeError(f"{command[0]} {command[1]}: {done.stdout[-800:]} {done.stderr[-800:]}")
    return done.stdout


# --- The speech, and where a recording is in it

def make_speech(folder: Path) -> Path:
    """The public documents of MyNotes read aloud, with a faint noise under them: two moments of it are never the same."""
    text = " ".join((ROOT / name).read_text(encoding="utf-8") for name in ("docs/PRINCIPLES.md", "README.md", "docs/CAPTURE.md"))
    words = re.sub(r"[^A-Za-z0-9.,;:' ]+", " ", re.sub(r"<[^>]+>|https?://\S+", " ", text)).split()[:1500]
    (folder / "speech.txt").write_text(" ".join(words))
    voices = run("say", "-v", "?")
    voice = next((name for name in ("Samantha", "Daniel", "Fred") if re.search(rf"^{name}\s+en", voices, re.M)), None)
    run("say", *(["-v", voice] if voice else []), "-f", folder / "speech.txt", "-o", folder / "said.aiff", timeout=300)
    run("afconvert", "-f", "WAVE", "-d", "LEI16@48000", "-c", "1", folder / "said.aiff", folder / "said.wav")
    said = samples(folder / "said.wav", 48_000)
    said = said / np.abs(said).max() * 0.6 + np.random.default_rng(1).normal(0, 10 ** (-42 / 20), len(said))
    speech = folder / "speech.wav"
    with wave.open(str(speech), "wb") as out:
        out.setnchannels(2), out.setsampwidth(2), out.setframerate(48_000)
        out.writeframes(np.repeat((np.clip(said, -1, 1) * 32767).astype("<i2"), 2).tobytes())
    print(f"speech: {len(said) / 48_000:.0f} s, voice {voice}")
    if len(said) < 370 * 48_000:
        raise SystemExit("The speech is shorter than the longest lesson")
    return speech


def samples(audio: Path, rate: int = RATE) -> np.ndarray:
    """What can be heard of a file; nothing, if macOS cannot open it."""
    decoded = OUT / "decoded.wav"
    decoded.unlink(missing_ok=True)
    if subprocess.run(["afconvert", "-f", "WAVE", "-d", f"LEI16@{rate}", "-c", "1", audio, decoded], capture_output=True).returncode:
        return np.zeros(0)
    with wave.open(str(decoded)) as file:
        return np.frombuffer(file.readframes(file.getnframes()), "<i2").astype(np.float64) / 32768


def level(sound: np.ndarray) -> float:
    return 20 * np.log10(max(1e-6, float(np.sqrt(np.mean(sound ** 2))) if len(sound) else 0))


def low(sound: np.ndarray) -> np.ndarray:
    """Only the low sounds: between two files the samples do not fall on the same instants, and the high ones would not look alike."""
    return np.convolve(sound, np.ones(6) / 6, "same") if len(sound) else sound


class Speech:
    def __init__(self, audio: Path):
        self.sound = low(samples(audio))
        self.size = 2 ** int(np.ceil(np.log2(len(self.sound) + RATE)))
        self.spectrum = np.fft.rfft(self.sound, self.size)
        self.power = np.concatenate([[0], np.cumsum(self.sound ** 2)])

    def likeness(self, piece: np.ndarray, at: int) -> float:
        there = self.sound[at:at + len(piece)] if at >= 0 else np.zeros(0)
        if len(there) < len(piece):
            return 0
        return abs(float(piece @ there)) / (np.sqrt(float(piece @ piece) * float(there @ there)) + 1e-9)

    def find(self, piece: np.ndarray) -> int | None:
        if level(piece) < -70:
            return None
        found = np.abs(np.fft.irfft(self.spectrum * np.conj(np.fft.rfft(piece, self.size)), self.size))[:len(self.sound) - len(piece)]
        power = self.power[len(piece):len(piece) + len(found)] - self.power[:len(found)]
        at = int(np.argmax(found / (np.sqrt(power * float(piece @ piece)) + 1e-3)))
        return at if self.likeness(piece, at) > 0.7 else None

    def follow(self, sound: np.ndarray) -> dict:
        """The stretches of a recording that follow the speech without a jump, and what is lost between them."""
        loud, sound = level(sound), low(sound)
        step, stretches, missed, total = RATE // 2, [], 0, 0
        for start in range(0, len(sound) - RATE + 1, step):
            piece, total = sound[start:start + RATE], total + 1
            shift = None
            if stretches:
                last = stretches[-1]["shift"]
                best = max(range(last - 2, last + 3), key=lambda other: self.likeness(piece, start + other))
                shift = best if self.likeness(piece, start + best) > 0.8 else None
            if shift is None:
                at = self.find(piece)
                shift = None if at is None else at - start
            if shift is None:
                missed += 1
            elif stretches and abs(stretches[-1]["shift"] - shift) <= 2:
                stretches[-1].update(end=start + RATE, shift=shift, pieces=stretches[-1]["pieces"] + 1)
            else:
                stretches.append({"start": start, "end": start + RATE, "first": shift, "shift": shift, "pieces": 1})
        joins = []
        for before, after in zip(stretches, stretches[1:]):
            # From inside the two stretches towards the join, 5 ms at a time, while 50 ms of sound are still those of the speech.
            frame, hop = RATE // 20, RATE // 200
            def like(at: int, shift: int) -> bool:
                return at + frame <= len(sound) and max(self.likeness(sound[at:at + frame], at + shift + around) for around in (-1, 0, 1)) > 0.8
            stops, starts = before["end"] - RATE, after["start"] + RATE - frame
            while like(stops, before["shift"]):
                stops += hop
            while starts > 0 and like(starts, after["first"]):
                starts -= hop
            stops, starts = stops + frame - hop, starts + hop
            joins.append({"at": round(stops / RATE, 2), "speech_lost_ms": round((starts + after["first"] - stops - before["shift"]) / RATE * 1000),
                          "silence_ms": round((starts - stops) / RATE * 1000), "jump_ms": round((after["first"] - before["shift"]) / RATE * 1000)})
        return {"seconds": round(len(sound) / RATE, 2), "level_db": round(loud, 1),
                "recognised": round(1 - missed / total, 3) if total else 0, "joins": joins,
                "stretches": [{"from": round(s["start"] / RATE, 1), "to": round(s["end"] / RATE, 1),
                               "speech_from": round((s["start"] + s["first"]) / RATE, 2), "speech_to": round((s["end"] + s["shift"]) / RATE, 2)}
                              for s in stretches]}


# --- A student, their recorder and their lesson

class Student:
    """A home of its own, with a recorder of its own."""
    def __init__(self, name: str, app: Path, home: Path | None = None):
        self.name, self.app, self.home = name, app, home or OUT / name
        self.home.mkdir(parents=True, exist_ok=True)
        self.workspace = self.home / "workspace"
        self.environment = {**os.environ, "MYNOTES_HOME": str(self.home / "runtime"), "MYNOTES_CAPTURE_HOME": str(self.home / "capture"),
                            "MYNOTES_USER_HOME": str(self.home / "user"), "MYNOTES_WORKSPACE": str(self.workspace)}
        self.process: subprocess.Popen | None = None
        self.code = run(sys.executable, "-c", PLANT, env=self.environment).split()[-1]

    def mynotes(self, *command) -> dict:
        return json.loads(run(sys.executable, "-m", "mynotes", "capture", *command, env=self.environment))

    def open_recorder(self) -> None:
        with (OUT / f"{self.name}.log").open("a") as log:
            self.process = subprocess.Popen([str(self.app / "Contents/MacOS/MyNotesCapture"), "--workspace", str(self.workspace)],
                                            env=self.environment, cwd="/", stdout=log, stderr=log)
        STARTED.append(self.process)
        wait(lambda: self.runtime().get("pid") == self.process.pid, 20, f"{self.name}: the recorder does not start")
        if self.runtime()["microphonePermission"] != "AUTHORIZED":
            raise RuntimeError(f"{self.name}: microphone {self.runtime()['microphonePermission']}")

    def close_recorder(self) -> None:
        self.process.terminate()
        self.process.wait(20)

    def cut(self) -> float:
        now = time.time()
        os.kill(self.process.pid, signal.SIGKILL)
        self.process.wait()
        return now

    def runtime(self) -> dict:
        try:
            return json.loads((self.workspace / "state/capture/runtime.json").read_text())
        except FileNotFoundError:
            return {}

    def lesson(self, starts: datetime, seconds: int) -> None:
        file = OUT / f"{self.name}-timetable.json"
        file.write_text(json.dumps([{"courseCode": self.code, "lessonNumber": 1, "timezone": "UTC", "title": "Rhetoric",
                                     "startsAt": starts.isoformat(), "endsAt": (starts + timedelta(seconds=seconds)).isoformat()}]))
        self.mynotes("import", "--file", file)

    def segments(self) -> list[Path]:
        return sorted((self.home / "capture").glob("workspaces/*/staging/*/segment-*"))

    def saved(self, seconds: float) -> tuple[Path, dict]:
        """The file of the lesson, once the recorder says it is saved."""
        def session():
            return next((s for s in self.runtime().get("sessions", []) if s["status"] in {"COMPLETED", "PARTIAL"}), None)
        wait(session, seconds, f"{self.name}: no lesson was saved")
        kept = OUT / f"{self.name}.m4a"
        shutil.copy2(session()["outputPath"], kept)
        return kept, session()


def wait(ready, seconds: float, otherwise: str) -> None:
    deadline = time.monotonic() + seconds
    while not ready():
        if time.monotonic() > deadline:
            raise RuntimeError(otherwise)
        time.sleep(0.1)


def play() -> subprocess.Popen:
    player = subprocess.Popen(["afplay", str(SPEECH_FILE)])
    STARTED.append(player)
    return player


def next_second(ahead: int) -> datetime:
    return (datetime.now(UTC) + timedelta(seconds=ahead + 1)).replace(microsecond=0)


def sleep_until(moment: float) -> None:
    time.sleep(max(0, moment - time.time()))


class Growth(threading.Thread):
    """When the open segments grow on the disk, and by how much."""
    def __init__(self, students: list[Student]):
        super().__init__(daemon=True)
        self.students, self.seen, self.over = students, {student.name: [] for student in students}, threading.Event()
        self.start()

    def run(self) -> None:
        while not self.over.wait(0.02):
            for student in self.students:
                for segment in student.segments()[-1:]:
                    size, seen = segment.stat().st_size, self.seen[student.name]
                    if not seen or seen[-1][1:] != (segment.name, size):
                        seen.append((time.time(), segment.name, size))

    def stop(self) -> dict:
        self.over.set()
        self.join()
        result = {}
        for name, seen in self.seen.items():
            waits = [after[0] - before[0] for before, after in zip(seen, seen[1:]) if before[1] == after[1]]
            result[name] = {"writes": len(waits), "longest_wait_s": round(max(waits, default=0), 2), "bytes": seen[-1][2] if seen else 0}
        return result


def open_segment(segment: Path, until: float) -> dict:
    """What can be heard of a segment left open, against how long it had been recording."""
    began, head = segment.stat().st_birthtime, segment.read_bytes()[:4]
    heard = SPEECH.follow(samples(segment))
    return {"file": segment.name, "adts": len(head) > 1 and head[0] == 0xFF and head[1] & 0xF6 == 0xF0, "bytes": segment.stat().st_size,
            "recorded_s": round(until - began, 2), "heard_s": heard["seconds"], "lost_s": round(until - began - heard["seconds"], 2),
            "recognised": heard["recognised"], "jumps": len(heard["joins"])}


# --- The walks

def check(right: bool, sentence: str) -> None:
    print(("ok    " if right else "WRONG ") + sentence, flush=True)
    CHECKS.append((bool(right), sentence))


def walk_normal() -> dict:
    student = Student("normal", NEW)
    student.open_recorder()
    player = play()
    time.sleep(2)
    student.mynotes("start", "--course", student.code, "--lesson", "1", "--duration-minutes", "10")
    time.sleep(40)
    student.mynotes("stop", "--wait-seconds", "20")
    audio, session = student.saved(30)
    player.kill()
    student.close_recorder()
    heard, segment = SPEECH.follow(samples(audio)), student.segments()[0].stat()
    recorded = segment.st_mtime - segment.st_birthtime
    check(abs(heard["seconds"] - recorded) < 0.5, f"a lesson of {recorded:.2f} s gives a file of {heard['seconds']} s")
    check(heard["recognised"] > 0.97 and not heard["joins"], f"the speech is there: {heard['recognised']:.1%} recognised, {len(heard['joins'])} jumps, {heard['level_db']} dB")
    return {"recorded_s": round(recorded, 2), "status": session["status"], "segments": [s.name for s in student.segments()], **heard}


def walk_cut() -> dict:
    """The same cut for the recorder of this branch and for the one before it: both hear the same speech."""
    students = [Student("cut", NEW), Student("cut-old", OLD)]
    for student in students:
        student.open_recorder()
    starts = next_second(12)
    for student in students:
        student.lesson(starts, 115)
    player = play()
    growth = Growth(students)
    sleep_until(starts.timestamp() + 60)
    cuts = [student.cut() for student in students]
    result = {"growth": growth.stop()}
    for student, cut in zip(students, cuts):
        left = open_segment(student.segments()[-1], cut)
        shutil.copy2(student.segments()[-1], OUT / f"{student.name}-{left['file']}")
        result[student.name] = {"open_segment": left}
    sleep_until(starts.timestamp() + 75)
    for student in students:
        student.open_recorder()
    for student in students:
        audio, session = student.saved(starts.timestamp() + 115 - time.time() + 45)
        result[student.name].update(status=session["status"], reason=session["reason"], files=[s.name for s in student.segments()],
                                    restarted_after_s=round(student.segments()[-1].stat().st_birthtime - cuts[students.index(student)], 2),
                                    final=SPEECH.follow(samples(audio)))
        student.close_recorder()
    player.kill()
    new, old = result["cut"], result["cut-old"]
    check(new["open_segment"]["lost_s"] < 5, f"killed after {new['open_segment']['recorded_s']} s: {new['open_segment']['heard_s']} s can be heard, {new['open_segment']['lost_s']} s lost")
    check(old["open_segment"]["heard_s"] == 0, f"before the fix: {old['open_segment']['heard_s']} s can be heard of {old['open_segment']['recorded_s']} s")
    joins = new["final"]["joins"]
    check(len(joins) == 1, f"the lesson goes on after the cut: {len(new['final']['stretches'])} stretches of speech in {new['final']['seconds']} s")
    lost = joins[0]["speech_lost_ms"] / 1000 if joins else 1e9
    check(lost < new["restarted_after_s"] + 5, f"the hole is of {lost:.1f} s, with the recorder off for {new['restarted_after_s']} s")
    print(f"      before the fix the file has {old['final']['seconds']} s, from second {old['final']['stretches'][0]['speech_from'] if old['final']['stretches'] else '-'} of the speech")
    return result


class Disk:
    """A disk of its own for a student. A copy of it, taken while it is used, is what a Mac without power would find again."""
    def __init__(self, name: str):
        self.folder = OUT / f"disk-{name}"
        self.image, self.place, self.copies = self.folder / "disk.dmg", self.folder / "place", []
        self.place.mkdir(parents=True)
        run("hdiutil", "create", "-size", "200m", "-fs", "APFS", "-volname", name, self.image)
        self.attach(self.image)

    def attach(self, image: Path) -> None:
        run("hdiutil", "attach", "-nobrowse", "-noverify", "-noautofsck", "-mountpoint", self.place, image)

    def detach(self) -> None:
        for _ in range(5):
            if not subprocess.run(["hdiutil", "detach", "-force", str(self.place)], capture_output=True).returncode:
                return
            time.sleep(2)
        raise RuntimeError(f"{self.folder.name} stays attached")

    def copy(self) -> None:
        copy = self.folder / f"{len(self.copies)}.dmg"
        run("cp", "-c", self.image, copy)
        self.copies.append((time.time(), copy))


def flush(segments: list[Path]) -> float:
    began = time.time()
    for segment in segments[-1:]:
        descriptor = os.open(segment, os.O_RDONLY)
        fcntl.fcntl(descriptor, F_FULLFSYNC)
        os.close(descriptor)
    return time.time() - began


def walk_disk() -> dict:
    """Killed, a program leaves what it wrote to macOS; without power, only what macOS had put on the disk is left.
    The second student's open segment is put on the disk every 9 seconds, from outside: what doing it in the recorder would give."""
    names = ["disk", "disk-flushed"]
    disks = [Disk(name) for name in names]
    students = [Student(name, NEW, disk.place) for name, disk in zip(names, disks)]
    for student in students:
        student.open_recorder()
    starts = next_second(15)
    for student in students:
        student.lesson(starts, 100)
    player = play()
    sleep_until(starts.timestamp() + 0.5)
    flushes, end = [], starts.timestamp() + 95.5
    for tick in range(1, 32):
        sleep_until(starts.timestamp() + 0.5 + tick * 3)
        for disk in disks:
            disk.copy()
        if tick % 3 == 0:
            flushes.append(flush(students[1].segments()))
    sleep_until(end)
    for student in students:
        student.cut()
    began = [student.segments()[-1].stat().st_birthtime for student in students]
    player.kill()
    result = {"flush_ms": [round(value * 1000, 1) for value in flushes]}
    for student, disk, start in zip(students, disks, began):
        disk.detach()
        found = []
        for moment, copy in disk.copies:
            disk.attach(copy)
            segments = student.segments()
            heard = len(samples(segments[-1])) / RATE if segments else 0
            found.append({"recorded_s": round(moment - start, 1), "heard_s": round(heard, 1), "lost_s": round(moment - start - heard, 1)})
            disk.detach()
        # The Mac starts again after the end of the lesson, with the disk as the last copy has it.
        disk.attach(disk.copies[-1][1])
        sleep_until(starts.timestamp() + 101)
        student.open_recorder()
        audio, session = student.saved(75)
        student.close_recorder()
        disk.detach()
        lost = [copy["lost_s"] for copy in found]
        result[student.name] = {"copies": found, "worst_s": max(lost), "mean_s": round(sum(lost) / len(lost), 1), "status": session["status"],
                                "reason": session["reason"], "last_copy_heard_s": found[-1]["heard_s"], "final": SPEECH.follow(samples(audio))}
        final = result[student.name]["final"]
        check(abs(final["seconds"] - found[-1]["heard_s"]) < 1 and final["recognised"] > 0.95,
              f"{student.name}: started again after the lesson, the recorder saves {final['seconds']} s of the {found[-1]['recorded_s']} s recorded")
    check(result["disk"]["worst_s"] < 45, f"without power up to {result['disk']['worst_s']} s are lost, {result['disk']['mean_s']} s on average")
    check(result["disk-flushed"]["worst_s"] < 15, f"with the open segment put on the disk every 9 s, up to {result['disk-flushed']['worst_s']} s; it takes {max(result['flush_ms'])} ms")
    return result


def walk_join() -> dict:
    """A segment lasts five minutes: a lesson of a little more goes through a change of segment."""
    students = [Student("join", NEW), Student("join-old", OLD)]
    for student in students:
        student.open_recorder()
    starts = next_second(12)
    for student in students:
        student.lesson(starts, 340)
    player = play()
    result = {}
    for student in students:
        audio, session = student.saved(starts.timestamp() + 340 - time.time() + 60)
        result[student.name] = {"status": session["status"], "files": [s.name for s in student.segments()], "final": SPEECH.follow(samples(audio)),
                                "each": [round(len(samples(s)) / RATE, 2) for s in student.segments()]}
        student.close_recorder()
    player.kill()
    new, old = (result[student.name]["final"]["joins"] for student in students)
    check(len(result["join"]["files"]) == 2, f"two segments: {result['join']['files']}, of {result['join']['each']} s")
    if check_one(new, "this branch") and check_one(old, "before the fix"):
        check(new[0]["speech_lost_ms"] <= old[0]["speech_lost_ms"] + 150, "the change of segment costs no more than before")
    check(abs(result["join"]["final"]["seconds"] - 340) < 2, f"the lesson of 340 s gives a file of {result['join']['final']['seconds']} s")
    return result


def check_one(joins: list[dict], whose: str) -> bool:
    check(len(joins) == 1 and -20 <= joins[0]["speech_lost_ms"] < 1000, f"at the change of segment, {whose}: {joins}")
    return len(joins) == 1


def walk_sound() -> dict:
    """Without MyNotes: what is played is heard."""
    print(run(MICROPHONE, "hear", 3, OUT / "silence.wav"))
    player = play()
    time.sleep(1)
    print(run(MICROPHONE, "hear", 10, OUT / "sound.wav"))
    player.kill()
    silence, heard = level(samples(OUT / "silence.wav")), SPEECH.follow(samples(OUT / "sound.wav"))
    check(heard["level_db"] > -40 > silence and heard["recognised"] > 0.9 and not heard["joins"],
          f"the microphone hears what is played: {heard['level_db']} dB, {silence:.0f} dB in silence, {heard['recognised']:.0%} recognised, {len(heard['joins'])} jumps")
    return {"silence_db": round(silence, 1), **heard}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("--new", "--old", "--microphone", "--out"):
        parser.add_argument(name, type=Path, required=True)
    parser.add_argument("--only", help="names of walks, with commas")
    options = parser.parse_args()
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise SystemExit("Only on a computer of GitHub: it plays, records and kills the recorder.")
    NEW, OLD, MICROPHONE, OUT = (value.resolve() for value in (options.new, options.old, options.microphone, options.out))
    OUT.mkdir(parents=True, exist_ok=True)
    CHECKS: list[tuple[bool, str]] = []
    STARTED: list[subprocess.Popen] = []
    SPEECH_FILE = make_speech(OUT)
    SPEECH = Speech(SPEECH_FILE)
    results = {}
    for walk in (walk_sound, walk_normal, walk_cut, walk_disk, walk_join):
        name = walk.__name__.removeprefix("walk_")
        if options.only and name not in options.only.split(","):
            continue
        print(f"== {name}", flush=True)
        try:
            results[name] = walk()
            print(json.dumps(results[name], indent=1), flush=True)
        except Exception as error:
            traceback.print_exc()
            check(False, f"{name} did not end: {error}")
        for process in STARTED:
            if process.poll() is None:
                process.kill()
        STARTED.clear()
        if name == "sound" and not CHECKS[-1][0]:
            break
    (OUT / "results.json").write_text(json.dumps({"checks": CHECKS, **results}, indent=1))
    lines = [f"- {'✅' if right else '❌'} {sentence}" for right, sentence in CHECKS]
    if summary := os.environ.get("GITHUB_STEP_SUMMARY"):
        Path(summary).write_text("\n".join(lines) + "\n")
    print("\n".join(lines))
    sys.exit(not all(right for right, _ in CHECKS))
