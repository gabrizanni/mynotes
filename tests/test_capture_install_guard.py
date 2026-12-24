"""Recorder recovery stays paired with installer lease release, for this home's own recorder only.

launchctl and the home folder are synthetic: no test reads or writes ~/Library/LaunchAgents.
"""
import fcntl
import importlib.util
import json
import os
import shutil
import signal
import subprocess
import sys
from pathlib import Path

import pytest

from mynotes import capture
from mynotes.workspace import Workspace
from test_capture_service_ownership import install, unknown_owner

spec = importlib.util.spec_from_file_location("capture_install_guard", Path(__file__).parents[1] / "scripts/capture_install_guard.py")
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


@pytest.fixture
def active_guard(tmp_path, monkeypatch):
    monkeypatch.setattr(guard, "LINUX", False)  # The recorder of a Mac, also when Linux runs these tests.
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: tmp_path))
    home = tmp_path / "Library/Application Support/MyNotes/Capture"
    home.mkdir(parents=True)
    workspace = tmp_path / "workspace"
    (home / "active.json").write_text(json.dumps({"workspace": str(workspace)}))
    plist = tmp_path / "Library/LaunchAgents/com.gabrizanni.mynotes-capture.plist"
    plist.parent.mkdir(parents=True)
    install(plist, workspace)
    monkeypatch.delenv("MYNOTES_CAPTURE_HOME", raising=False)
    monkeypatch.setattr(sys, "argv", ["guard", "fake-installer"])
    calls = []
    def run(command, **kwargs):
        calls.append(command)
        if command[1] == "bootstrap":
            # Recorder can acquire its shared update lease only after unlock.
            with (home / "update.lock").open("a+") as check:
                fcntl.flock(check.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                fcntl.flock(check.fileno(), fcntl.LOCK_UN)
        return subprocess.CompletedProcess(command, 0)
    monkeypatch.setattr(guard.subprocess, "run", run)
    monkeypatch.setattr(guard.os, "killpg", lambda *args: None)
    return home, calls


def fake_child(error=None, code=0, signal_received=None):
    class Child:
        pid = 4321
        def __init__(self, *args, **kwargs): self.waited = False
        def __enter__(self): return self
        def __exit__(self, *args): return False
        def poll(self): return 0 if self.waited else None
        def send_signal(self, signum):
            if signal_received is not None:
                signal_received.append(signum)
        def wait(self, timeout=None):
            if error is not None and not self.waited:
                self.waited = True
                raise error
            return code
    return Child


@pytest.mark.parametrize("error", [KeyboardInterrupt(), OSError("installer failed")])
def test_interrupt_or_exception_restarts_after_releasing_lock(active_guard, monkeypatch, error):
    home, calls = active_guard
    previous = {s: signal.getsignal(s) for s in (signal.SIGINT, signal.SIGTERM)}
    monkeypatch.setattr(guard.subprocess, "Popen", fake_child(error))
    with pytest.raises(type(error)):
        guard.main()
    assert [command[1] for command in calls] == ["bootout", "bootstrap"]
    assert {s: signal.getsignal(s) for s in previous} == previous
    with (home / "update.lock").open("a+") as lease:
        fcntl.flock(lease.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)


def test_install_failure_returns_code_and_restarts(active_guard, monkeypatch):
    _, calls = active_guard
    monkeypatch.setattr(guard.subprocess, "Popen", fake_child(code=2))
    assert guard.main() == 2
    assert [command[1] for command in calls] == ["bootout", "bootstrap"]


def test_targeted_sigterm_forwarded_and_recovered(active_guard, monkeypatch):
    _, calls = active_guard
    received = []
    class InterruptedChild(fake_child(signal_received=received)):
        def poll(self): return None
        def wait(self, timeout=None):
            if not self.waited:
                self.waited = True
                signal.getsignal(signal.SIGTERM)(signal.SIGTERM, None)
            return 143
    monkeypatch.setattr(guard.subprocess, "Popen", InterruptedChild)
    monkeypatch.setattr(guard.os, "killpg", lambda pid,signum: received.append(signum))
    with pytest.raises(SystemExit) as ended:
        guard.main()
    assert ended.value.code == 143
    assert received[0] == signal.SIGTERM and received[-1] == signal.SIGKILL  # Asked first; then whoever is left is ended.
    assert [command[1] for command in calls] == ["bootout", "bootstrap"]


def test_busy_lease_never_stops_capture(active_guard, monkeypatch):
    home, calls = active_guard
    with (home / "update.lock").open("a+") as lease:
        fcntl.flock(lease.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert guard.main() == guard.BUSY
    assert calls == []


@pytest.mark.parametrize("owner", ["workspace", "other workspace"])
def test_a_separate_home_waits_only_for_the_recorder_it_would_stop(active_guard, monkeypatch, tmp_path, owner):
    """launchd starts the recorder without MYNOTES_CAPTURE_HOME: while recording it holds the default home's lease."""
    home, calls = active_guard
    separate = tmp_path / "separate"
    separate.mkdir()
    (separate / "active.json").write_text((home / "active.json").read_text())
    monkeypatch.setenv("MYNOTES_CAPTURE_HOME", str(separate))
    install(tmp_path / "Library/LaunchAgents/com.gabrizanni.mynotes-capture.plist", tmp_path / owner)
    monkeypatch.setattr(guard.subprocess, "Popen", fake_child())
    with (home / "update.lock").open("a+") as lease:
        fcntl.flock(lease.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        assert guard.main() == (guard.BUSY if owner == "workspace" else 0)
    assert calls == []
    assert guard.main() == 0
    assert [command[1] for command in calls] == (["bootout", "bootstrap"] if owner == "workspace" else [])


REFRESH = (Path(__file__).parents[1] / "scripts/install-mynotes.sh").read_text().split("<<'PY_CAPTURE'\n")[1].split("\nPY_CAPTURE")[0]


@pytest.mark.parametrize("fate", ["present", "deleted", "leftovers", "no hint"])
def test_the_update_goes_on_when_the_recorders_workspace_is_gone(tmp_path, fate):
    """The real step of install-mynotes.sh, with a synthetic home and the real `mynotes capture configure`."""
    workspace = Workspace.from_value(tmp_path / "workspace")
    workspace.initialize()
    home = tmp_path / "Capture"
    home.mkdir()
    if fate != "no hint":
        (home / "active.json").write_text(json.dumps({"workspace": str(workspace.root)}))
    if fate in {"deleted", "leftovers"}:
        shutil.rmtree(workspace.root)
    if fate == "leftovers":
        (workspace.root / "state/capture").mkdir(parents=True)
    cli = tmp_path / "mynotes"
    cli.write_text(f'#!/bin/sh\nexec "{sys.executable}" -m mynotes "$@"\n')
    cli.chmod(0o755)
    result = subprocess.run([sys.executable, "-", str(cli)], input=REFRESH, capture_output=True, text=True, timeout=60, env={
        "HOME": str(tmp_path), "MYNOTES_CAPTURE_HOME": str(home), "PATH": "/usr/bin:/bin",
        "PYTHONPATH": str(Path(capture.__file__).parents[1])})
    assert result.returncode == 0, result.stderr
    assert (workspace.root / "config/capture.json").exists() is (fate == "present")
    if fate in {"deleted", "leftovers"}:
        assert result.stderr.splitlines() == [f"MyNotes notice [recorder-moved]: the workspace of MyNotes Capture is no longer in {workspace.root}. The update continues; "
                                              "enable Capture again from your current workspace."]
    else:
        assert result.stderr == ""


def test_real_targeted_termination_stops_child_and_releases_lease(tmp_path):
    """Real isolated processes; no active Capture or account configuration."""
    import time
    home = tmp_path / "guard"
    pid_file = tmp_path / "child.pid"
    command = [sys.executable, str(Path(__file__).parents[1] / "scripts/capture_install_guard.py"),
               sys.executable, "-c", "import os,time,sys;from pathlib import Path;Path(sys.argv[1]).write_text(str(os.getpid()));time.sleep(60)", str(pid_file)]
    environment = dict(os.environ, HOME=str(tmp_path), MYNOTES_CAPTURE_HOME=str(home))
    with subprocess.Popen(command, env=environment, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
        deadline = time.monotonic() + 5
        while not pid_file.exists() and time.monotonic() < deadline:
            time.sleep(0.02)
        assert pid_file.exists()
        child_pid = int(pid_file.read_text())
        process.send_signal(signal.SIGTERM)
        process.communicate(timeout=10)
        assert process.returncode == 143
    with pytest.raises(ProcessLookupError):
        os.kill(child_pid, 0)
    with (home / "update.lock").open("a+") as lease:
        fcntl.flock(lease.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)



def test_a_step_that_did_not_hear_the_end_is_ended_too(tmp_path):
    """A signal can miss a process that is starting, and the step it leaves would go on writing while the recorder starts again."""
    deaf = "import signal, sys, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); print('ready', flush=True); time.sleep(60)"
    installer = f"import subprocess, sys; subprocess.run([sys.executable, '-c', {deaf!r}])"
    environment = dict(os.environ, HOME=str(tmp_path), MYNOTES_CAPTURE_HOME=str(tmp_path / "capture"))
    with subprocess.Popen([sys.executable, str(Path(guard.__file__)), sys.executable, "-c", installer], env=environment, stdout=subprocess.PIPE, text=True) as process:
        assert process.stdout.readline() == "ready\n"
        process.send_signal(signal.SIGTERM)
        assert process.communicate(timeout=20)[0] == ""  # Nobody holds the output any more.


def test_uncheckable_recording_process_defers_update(active_guard, monkeypatch):
    home, calls = active_guard
    workspace = Path(json.loads((home / "active.json").read_text())["workspace"])
    runtime = workspace / "state/capture/runtime.json"
    runtime.parent.mkdir(parents=True)
    runtime.write_text(json.dumps({"pid": 9999, "recording": True}))
    monkeypatch.setattr(guard.os, "kill", lambda *args: (_ for _ in ()).throw(PermissionError("probe denied")))
    monkeypatch.setattr(guard.subprocess, "Popen", lambda *args,**kwargs: pytest.fail("Must not launch installer"))
    assert guard.main() == guard.BUSY
    assert calls == []


def recording(workspace: Path) -> None:
    """A recorder of `workspace` that is alive and recording now."""
    runtime = workspace / "state/capture/runtime.json"
    runtime.parent.mkdir(parents=True)
    runtime.write_text(json.dumps({"pid": os.getpid(), "recording": True}))


@pytest.mark.parametrize("busy", [None, "workspace", "other workspace"])
def test_another_workspaces_recorder_is_left_running(active_guard, monkeypatch, tmp_path, capsys, busy):
    _, calls = active_guard
    plist = tmp_path / "Library/LaunchAgents/com.gabrizanni.mynotes-capture.plist"
    other = tmp_path / "other workspace"
    before = install(plist, other)
    if busy:  # Neither would be stopped, so neither can hold the installation back.
        recording(tmp_path / busy)
    monkeypatch.setattr(guard.subprocess, "Popen", fake_child(code=7))
    assert guard.main() == 7
    assert calls == []
    assert plist.read_bytes() == before
    said = capsys.readouterr()
    assert said.out == "" and len(said.err.splitlines()) == 1
    assert f"another workspace: {other}" in said.err and "will not stop or restart it" in said.err


def test_a_recording_in_progress_defers_the_update_of_its_own_recorder(active_guard, monkeypatch, tmp_path, capsys):
    """The installed recorder is this home's, even when its plist names the workspace through a link."""
    _, calls = active_guard
    recording(tmp_path / "workspace")
    alias = tmp_path / "alias"
    alias.symlink_to(tmp_path / "workspace", target_is_directory=True)
    install(tmp_path / "Library/LaunchAgents/com.gabrizanni.mynotes-capture.plist", alias)
    monkeypatch.setattr(guard.subprocess, "Popen", lambda *args, **kwargs: pytest.fail("Must not launch installer"))
    assert guard.main() == guard.BUSY
    assert calls == [] and "Capture is busy" in capsys.readouterr().err
    (tmp_path / "workspace/state/capture/runtime.json").unlink()
    monkeypatch.setattr(guard.subprocess, "Popen", fake_child())
    assert guard.main() == 0
    assert [command[1] for command in calls] == ["bootout", "bootstrap"]


@unknown_owner
def test_a_recorder_of_unknown_owner_is_left_alone(active_guard, monkeypatch, tmp_path, capsys, content):
    _, calls = active_guard
    plist = tmp_path / "Library/LaunchAgents/com.gabrizanni.mynotes-capture.plist"
    plist.unlink() if content is None else plist.write_bytes(content)
    monkeypatch.setattr(guard.subprocess, "Popen", fake_child())
    assert guard.main() == 0
    assert calls == []
    assert len(capsys.readouterr().err.splitlines()) == (0 if content is None else 1)
    # The script cannot import the package: its copy must read a plist the same way.
    assert guard.installed_option(plist, "--workspace") is capture.installed_workspace(plist) is None
    install(plist, tmp_path / "workspace")
    assert guard.installed_option(plist, "--workspace") == capture.installed_workspace(plist) == str(tmp_path / "workspace")


@pytest.mark.parametrize("owner", ["workspace", "other workspace"])
def test_the_real_script_runs_without_the_package(tmp_path, owner):
    """A real process with a synthetic user and launchctl; -S hides site-packages, as before the first install."""
    home = tmp_path / "Capture"
    home.mkdir()
    (home / "active.json").write_text(json.dumps({"workspace": str(tmp_path / "workspace")}))
    plist = tmp_path / "Library/LaunchAgents/com.gabrizanni.mynotes-capture.plist"
    plist.parent.mkdir(parents=True)
    install(plist, tmp_path / owner)
    launchctl = tmp_path / "bin/launchctl"
    launchctl.parent.mkdir()
    launchctl.write_text(f'#!/bin/sh\necho "$1" >> "{tmp_path}/launchctl.log"\n')
    launchctl.chmod(0o755)
    result = subprocess.run(
        [sys.executable, "-S", str(Path(guard.__file__)), sys.executable, "-S", "-c",
         "import importlib.util; print('installed', importlib.util.find_spec('mynotes'))"],
        env={"HOME": str(tmp_path), "MYNOTES_CAPTURE_HOME": str(home), "PATH": f"{launchctl.parent}:/usr/bin:/bin"},
        capture_output=True, text=True, timeout=30)
    assert (result.returncode, result.stdout) == (0, "installed None\n"), result.stderr
    log = tmp_path / "launchctl.log"
    if owner == "workspace":
        assert log.read_text().split() == ["bootout", "bootstrap"] and result.stderr == ""
    else:
        assert not log.exists() and len(result.stderr.splitlines()) == 1
