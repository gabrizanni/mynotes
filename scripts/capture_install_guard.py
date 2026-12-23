#!/usr/bin/env python3
"""Keep recording/export leases exclusive with package install and rollback."""
from __future__ import annotations

import fcntl
import json
import os
import plistlib
import signal
import subprocess
import sys
from pathlib import Path
from xml.parsers.expat import ExpatError


# Copied from mynotes.capture.installed_workspace, because this script also runs before any MyNotes
# runtime exists: it cannot import the package.
def installed_workspace(plist: Path) -> str | None:
    """The workspace an installed LaunchAgent records for; None when absent or unreadable."""
    try:
        arguments = plistlib.loads(plist.read_bytes())["ProgramArguments"]
        workspace = arguments[arguments.index("--workspace") + 1]
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, ExpatError):
        return None
    return workspace if isinstance(workspace, str) and workspace else None


def notice(code: str, message: str) -> None:
    """Say something the update survived. The setup app shows these lines, translated by their code."""
    print(f"MyNotes notice [{code}]: {message}", file=sys.stderr, flush=True)


def own_recorder(active: Path, plist: Path) -> Path | None:
    """The workspace whose recorder this installation stops and restarts, if any.

    The LaunchAgent label is one per user, whatever MYNOTES_CAPTURE_HOME says: active.json alone
    does not prove that the installed recorder is this home's.
    """
    if not (active.is_file() and plist.is_file()):
        return None
    workspace = Path(json.loads(active.read_text())["workspace"])
    owner = installed_workspace(plist)
    if owner is None:
        notice("recorder-unreadable", f"cannot read whose recorder is installed ({plist}), so this installation will not stop "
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


def main() -> int:
    service_home = Path.home() / "Library/Application Support/MyNotes/Capture"
    home = Path(os.environ.get("MYNOTES_CAPTURE_HOME", str(service_home)))
    home.mkdir(parents=True, exist_ok=True)
    plist = Path.home() / "Library/LaunchAgents/com.gabrizanni.mynotes-capture.plist"
    workspace = own_recorder(home / "active.json", plist)
    # launchd starts the recorder without MYNOTES_CAPTURE_HOME, so that is where its lease is. Take it only
    # to stop that recorder: while it is held here, no lesson can start recording.
    lease_home = home if workspace is None else service_home
    lease_home.mkdir(parents=True, exist_ok=True)
    with (lease_home / "update.lock").open("a+") as lease:
        try:
            fcntl.flock(lease.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print("Capture is recording or exporting. Retry the installation after audio is saved.", file=sys.stderr)
            return 2
        domain = f"gui/{os.getuid()}"
        if workspace is not None:
            runtime_path = workspace / "state/capture/runtime.json"
            runtime = json.loads(runtime_path.read_text()) if runtime_path.exists() else {}
            if runtime.get("pid") and (runtime.get("recording") or runtime.get("exporting")):
                try:
                    os.kill(runtime["pid"], 0)
                except PermissionError:
                    print("Capture recording state cannot be checked. Retry after confirming recording/export has stopped.", file=sys.stderr)
                    return 2
                except OSError:
                    pass
                else:
                    print("Capture is busy. Retry after the recording/export completes.", file=sys.stderr)
                    return 2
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
                        restarted = subprocess.run(["launchctl", "bootstrap", domain, str(plist)], capture_output=True, timeout=15)
                        if restarted.returncode:
                            notice("recorder-stopped", "Capture restart was not confirmed. Open MyNotes Capture and check its status.")
                    except (OSError, subprocess.TimeoutExpired):
                        notice("recorder-stopped", "Capture could not restart automatically. Open MyNotes Capture and check its status.")
            finally:
                for signum, previous in previous_handlers.items():
                    signal.signal(signum, previous)


if __name__ == "__main__":
    raise SystemExit(main())
