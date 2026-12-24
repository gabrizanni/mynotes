#!/usr/bin/env python3
"""Keep recording/export leases exclusive with package install and rollback."""
from __future__ import annotations

import fcntl
import json
import os
import plistlib
import re
import signal
import subprocess
import sys
from pathlib import Path
from xml.parsers.expat import ExpatError


# Same rule as mynotes.capture and mynotes.capture_linux, copied because this script also runs before
# any MyNotes runtime exists: it cannot import the package.
def installed_option(service: Path, option: str) -> str | None:
    """What the installed LaunchAgent or systemd unit passes to the recorder; None when absent or unreadable."""
    try:
        if service.suffix == ".plist":
            arguments = plistlib.loads(service.read_bytes())["ProgramArguments"]
        else:
            line = next(line for line in service.read_text(encoding="utf-8").splitlines() if line.startswith("ExecStart="))
            arguments = [re.sub(r"\\(.)|%(%)|\$(\$)", lambda m: m[1] or m[2] or m[3], part)
                         for part in re.findall(r'"((?:[^"\\]|\\.)*)"', line)]
        value = arguments[arguments.index(option) + 1]
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, StopIteration, ExpatError):
        return None
    return value if isinstance(value, str) and value else None


def notice(code: str, message: str) -> None:
    """Say something the update survived. The setup app shows these lines, translated by their code."""
    print(f"MyNotes notice [{code}]: {message}", file=sys.stderr, flush=True)


def own_recorder(active: Path, service: Path) -> Path | None:
    """The workspace whose recorder this installation stops and restarts, if any.

    The recorder is one per user, whatever MYNOTES_CAPTURE_HOME says: active.json alone
    does not prove that the installed recorder is this home's.
    """
    if not (active.is_file() and service.is_file()):
        return None
    try:
        workspace = Path(json.loads(active.read_text())["workspace"])
    except (OSError, ValueError, KeyError, TypeError):
        workspace = None
    owner = installed_option(service, "--workspace")
    if owner is None or workspace is None:
        notice("recorder-unreadable", f"cannot read whose recorder is installed ({service if owner is None else active}), so this installation will not stop "
               "or restart it. Open MyNotes Capture afterwards and check its status.")
        return None
    try:
        same = os.path.samefile(owner, workspace)
    except OSError:
        same = Path(owner) == workspace
    if same:
        return workspace
    notice("recorder-elsewhere", f"the installed recorder belongs to another workspace: {owner}. "
           "This installation will not stop or restart it.")
    return None


LINUX = sys.platform.startswith("linux")
SYSTEMD_UNIT = "mynotes-capture.service"


def default_capture_home() -> Path:
    if LINUX:
        # Same default as mynotes.platform_paths; this script runs on a bare stdlib Python.
        return Path(os.environ.get("MYNOTES_HOME", str(Path.home() / ".local/share/mynotes"))) / "Capture"
    return Path.home() / "Library/Application Support/MyNotes/Capture"


def systemd_unit() -> Path:
    configured = os.environ.get("XDG_CONFIG_HOME")
    root = Path(configured) if configured and Path(configured).is_absolute() else Path.home() / ".config"
    return root / "systemd/user" / SYSTEMD_UNIT


# Not a failure: the recorder is working. setup_runtime.py tells the student to wait for the lesson to end.
BUSY = 75


def main() -> int:
    home = Path(os.environ.get("MYNOTES_CAPTURE_HOME", str(default_capture_home())))
    home.mkdir(parents=True, exist_ok=True)
    plist = Path.home() / "Library/LaunchAgents/com.gabrizanni.mynotes-capture.plist"
    systemd = LINUX and systemd_unit().is_file()
    service = systemd_unit() if systemd else plist
    workspace = own_recorder(home / "active.json", service)
    # The lease is where the recorder looks for it: the systemd unit names its Capture home, launchd starts
    # it without MYNOTES_CAPTURE_HOME. Take it only to stop that recorder: while it is held here, no lesson
    # can start recording.
    lease_home = home if workspace is None else Path(installed_option(service, "--capture-home") or default_capture_home())
    lease_home.mkdir(parents=True, exist_ok=True)
    with (lease_home / "update.lock").open("a+") as lease:
        try:
            fcntl.flock(lease.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Capture is recording or exporting. Retry the installation after audio is saved.", file=sys.stderr)
            return BUSY
        domain = f"gui/{os.getuid()}"
        if workspace is not None:
            runtime_path = workspace / "state/capture/runtime.json"
            try:
                runtime = json.loads(runtime_path.read_text())
            except (OSError, ValueError):  # No recorder yet, or a spoiled file: a recording holds the lease anyway.
                runtime = {}
            if not isinstance(runtime, dict):
                runtime = {}
            if runtime.get("pid") and (runtime.get("recording") or runtime.get("exporting")):
                try:
                    os.kill(runtime["pid"], 0)
                except PermissionError:
                    print("Capture recording state cannot be checked. Retry after confirming recording/export has stopped.", file=sys.stderr)
                    return BUSY
                except OSError:
                    pass
                else:
                    print("Capture is busy. Retry after the recording/export completes.", file=sys.stderr)
                    return BUSY
        environment = dict(os.environ, MYNOTES_INSTALL_CAPTURE_GUARD="1")
        child = None
        stop_attempted = False
        previous_handlers = {signum: signal.getsignal(signum) for signum in (signal.SIGINT, signal.SIGTERM)}

        def interrupted(signum, _frame):
            # Forward targeted termination too: cleanup must wait until the
            # installer stops writing before restarting the recorder.
            if child is not None and child.poll() is None:
                try:
                    os.killpg(child.pid, signum)
                except PermissionError:
                    child.send_signal(signum)
                except ProcessLookupError:
                    pass
            if signum == signal.SIGINT:
                raise KeyboardInterrupt
            raise SystemExit(128 + signum)

        for signum in previous_handlers:
            signal.signal(signum, interrupted)
        try:
            if workspace is not None:
                # Mark before launchctl so an interruption during bootout also
                # attempts recovery. An already-running service needs no restart.
                stop_attempted = True
                if systemd:
                    subprocess.run(["systemctl", "--user", "stop", SYSTEMD_UNIT], capture_output=True)
                else:
                    subprocess.run(["launchctl", "bootout", f"{domain}/com.gabrizanni.mynotes-capture"], capture_output=True)
            with subprocess.Popen(sys.argv[1:], env=environment, start_new_session=True) as process:
                child = process
                try:
                    return process.wait()
                except BaseException:
                    # The setup can spawn uv/zsh children. Terminate its isolated
                    # process group before recovery so no detached child keeps
                    # modifying the installation while Capture starts again.
                    for signum in previous_handlers:
                        signal.signal(signum, signal.SIG_IGN)
                    if process.poll() is None:
                        try:
                            os.killpg(process.pid, signal.SIGTERM)
                        except PermissionError:
                            process.terminate()
                        except ProcessLookupError:
                            pass
                        try:
                            process.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            pass
                    # Also when the setup has ended: a signal can miss a child that was just starting.
                    try:
                        os.killpg(process.pid, signal.SIGKILL)
                    except PermissionError:
                        process.kill()
                    except ProcessLookupError:
                        pass
                    process.wait(timeout=5)
                    raise
        finally:
            # A second Ctrl-C must not interrupt the short recovery operation.
            for signum in previous_handlers:
                signal.signal(signum, signal.SIG_IGN)
            try:
                fcntl.flock(lease.fileno(), fcntl.LOCK_UN)
                if stop_attempted:
                    try:
                        command = (["systemctl", "--user", "start", SYSTEMD_UNIT] if systemd
                                   else ["launchctl", "bootstrap", domain, str(plist)])
                        restarted = subprocess.run(command, capture_output=True, timeout=15)
                        if restarted.returncode:
                            notice("recorder-stopped", "Capture restart was not confirmed. Open MyNotes Capture and check its status.")
                    except (OSError, subprocess.TimeoutExpired):
                        notice("recorder-stopped", "Capture could not restart automatically. Open MyNotes Capture and check its status.")
            finally:
                for signum, previous in previous_handlers.items():
                    signal.signal(signum, previous)


if __name__ == "__main__":
    raise SystemExit(main())
