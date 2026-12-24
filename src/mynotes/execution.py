"""Local execution clocks and idle-sleep protection; no network changes."""
from __future__ import annotations

from contextlib import contextmanager
import ctypes
from datetime import datetime, timezone
import os
import shutil
import signal
import subprocess
import sys
import time


class AttemptStart(float):
    def __new__(cls):
        value = super().__new__(cls, time.monotonic())
        value.wall = time.time()
        return value


def timestamp(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")


def continuous_seconds() -> float:
    if sys.platform != "darwin":
        return time.monotonic()
    library = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
    class Timebase(ctypes.Structure):
        _fields_ = [("numer", ctypes.c_uint32), ("denom", ctypes.c_uint32)]
    base = Timebase()
    library.mach_timebase_info(ctypes.byref(base))
    library.mach_continuous_time.restype = ctypes.c_uint64
    return library.mach_continuous_time() * base.numer / base.denom / 1e9


class SleepMonitor:
    def __init__(self):
        self.active = time.monotonic()
        self.continuous = continuous_seconds()

    def poll(self) -> float:
        active, continuous = time.monotonic(), continuous_seconds()
        slept = max(0., continuous - self.continuous - (active - self.active))
        self.active, self.continuous = active, continuous
        return slept if slept > 5 else 0.


WINDOWS = os.name == "nt"


def _windows_awake(state: int) -> None:
    """SetThreadExecutionState (winbase.h): it lasts until the same thread says otherwise, or ends."""
    call = ctypes.WinDLL("kernel32").SetThreadExecutionState
    call.argtypes, call.restype = [ctypes.c_uint32], ctypes.c_uint32
    call(state)


def stay_awake(why: str) -> subprocess.Popen | None:
    """Mac and Linux do not fall asleep by themselves until `may_sleep`, or the end of this process. The lid still works."""
    me = str(os.getpid())
    if sys.platform == "darwin" and os.path.isfile("/usr/bin/caffeinate"):
        command = ["/usr/bin/caffeinate", "-i", "-w", me]
    elif sys.platform.startswith("linux") and (inhibit := shutil.which("systemd-inhibit")):
        # GNOME asks logind to suspend and does not look at "idle" alone.
        command = [inhibit, "--what=idle:sleep", "--mode=block", "--who=MyNotes", "--why=" + why, "tail", "--pid=" + me, "-f", "/dev/null"]
    else:
        return None
    try:
        return subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    except OSError:
        return None


def may_sleep(process: subprocess.Popen | None) -> None:
    if process is None:
        return
    for number in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(process.pid, number)  # What it started too: on Linux that is what waits.
        except (ProcessLookupError, PermissionError):
            pass
        try:
            process.wait(timeout=2)
            return
        except subprocess.TimeoutExpired:
            continue


@contextmanager
def prevent_idle_sleep():
    """Only this job's assertion; does not override lid/manual sleep."""
    if WINDOWS:
        _windows_awake(0x80000001)  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED: the screen may still go off.
        try:
            yield
        finally:
            _windows_awake(0x80000000)
        return
    process = stay_awake("Appunti in corso")
    try:
        yield
    finally:
        may_sleep(process)
