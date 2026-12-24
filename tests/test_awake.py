"""The computer stays awake during a long job, and what keeps it so ends with the job."""
import os
import subprocess
import sys
import time

import pytest

from mynotes import execution, transcription_queue
from mynotes.workspace import Workspace

pytestmark = pytest.mark.skipif(os.name == "nt", reason="Windows has a call of its own")


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def test_on_linux_logind_is_asked_and_nothing_is_left_behind(tmp_path, monkeypatch):
    fake = tmp_path / "systemd-inhibit"  # As the real one: it starts the command after its options, and waits.
    fake.write_text(f'#!{sys.executable}\nimport subprocess, sys, time\nfrom pathlib import Path\n'
                    'child = subprocess.Popen(["sleep", "60"])\n'
                    'Path(__file__).with_name("said.txt").write_text(f"{child.pid}\\n" + "\\n".join(sys.argv[1:]))\ntime.sleep(60)\n')
    fake.chmod(0o755)
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setenv("PATH", f"{tmp_path}{os.pathsep}{os.environ['PATH']}")
    with execution.prevent_idle_sleep():
        deadline = time.monotonic() + 20
        while not (tmp_path / "said.txt").is_file() or not (tmp_path / "said.txt").read_text():
            assert time.monotonic() < deadline
            time.sleep(.02)
        child, *said = (tmp_path / "said.txt").read_text().splitlines()
        assert said[0] == "--what=idle:sleep" and said[-4:] == ["tail", f"--pid={os.getpid()}", "-f", "/dev/null"] and alive(int(child))
    deadline = time.monotonic() + 5
    while alive(int(child)) and time.monotonic() < deadline:
        time.sleep(.02)
    assert not alive(int(child))


def test_a_transcription_keeps_the_computer_awake(tmp_path, monkeypatch):
    seen = []
    workspace = Workspace.from_value(tmp_path / "corsi")
    workspace.initialize()
    monkeypatch.setattr(execution, "stay_awake", lambda why: seen.append("awake"))
    monkeypatch.setattr(execution, "may_sleep", lambda process: seen.append("sleep"))
    monkeypatch.setattr(transcription_queue, "_run_job", lambda *_, **__: seen.append("job"))
    transcription_queue.run_job(workspace, "one")
    assert seen == ["awake", "job", "sleep"]


def test_without_it_the_job_goes_on(monkeypatch):
    monkeypatch.setattr(sys, "platform", "linux")
    monkeypatch.setattr(execution.shutil, "which", lambda name: None)
    with execution.prevent_idle_sleep():
        pass
    monkeypatch.setattr(execution.shutil, "which", lambda name: "/nowhere/systemd-inhibit")
    with execution.prevent_idle_sleep():
        pass


@pytest.mark.skipif(sys.platform != "darwin", reason="caffeinate is on the Mac")
def test_on_a_mac_the_same_process_ends(monkeypatch):
    process = execution.stay_awake("Test")
    assert process.poll() is None
    execution.may_sleep(process)
    assert isinstance(process.returncode, int) and subprocess.run(["ps", "-p", str(process.pid)], capture_output=True).returncode
