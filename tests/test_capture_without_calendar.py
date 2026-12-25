"""Who skips the calendar in the first launch has a microphone too: the recorder turns on, tries it and records.

Launchd, Task Scheduler and systemd are synthetic."""
import subprocess
import sys
from pathlib import Path

import pytest

from mynotes import capture, capture_linux, capture_windows
from mynotes.workspace import Workspace
from test_capture import event


@pytest.fixture
def store(tmp_path, monkeypatch):
    monkeypatch.setenv("MYNOTES_CAPTURE_HOME", str(tmp_path / "Capture"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path / "home"))
    workspace = Workspace.from_value(tmp_path / "workspace")
    workspace.initialize()
    result = capture.CaptureStore(workspace)
    assert not result.config_path.exists() and not result.schedule_path.exists()
    return result


def enable(store, system, tmp_path, monkeypatch) -> dict:
    done = subprocess.CompletedProcess([], 0, "", "")
    if system == "linux":
        monkeypatch.setattr(capture_linux, "recorder_available", lambda: True)
        return capture_linux.set_enabled(store, True, systemctl=lambda *_: done)
    if system == "win32":
        binary = tmp_path / "MyNotes.Capture.exe"
        binary.touch()
        monkeypatch.setenv("MYNOTES_CAPTURE_EXE", str(binary))
        monkeypatch.setattr(capture_windows, "_user_sid", lambda: "S-1-5-21-100-101-102-1001")
        monkeypatch.setattr(capture_windows, "_task", lambda *_: done)
        return capture_windows.set_enabled(store, True)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(capture, "app_path", lambda: tmp_path / "Capture.app")
    monkeypatch.setattr(subprocess, "run", lambda *_, **__: done)
    return capture.set_enabled(store, True)


@pytest.mark.parametrize("system", ["darwin", "linux", "win32"])
def test_the_recorder_turns_on_with_no_calendar(store, tmp_path, monkeypatch, system):
    assert enable(store, system, tmp_path, monkeypatch)["status"] == "ENABLED"
    assert store.config()["enabled"] is True
    assert capture.read_json(store.schedule_path) == {"schemaVersion": 1, "revision": 1, "events": []}


def test_a_calendar_that_is_there_is_left_alone(store):
    capture.configure(store, {})
    configuration = store.workspace.configuration_store().load()
    configuration["courses"] = [{"code": "MATH", "name": "Mathematics"}]
    store.workspace.configuration_store().save(configuration)
    capture.import_schedule(store, [event()])
    before = [path.read_bytes() for path in (store.config_path, store.schedule_path)]
    store.prepare()
    assert [path.read_bytes() for path in (store.config_path, store.schedule_path)] == before
