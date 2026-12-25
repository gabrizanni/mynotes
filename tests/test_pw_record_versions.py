"""Each PipeWire is asked to record in the words it knows: a wrong one ends pw-record at once, and with it the lesson.

The first lines are from `pw-record --help` of the version named."""
import os
import subprocess
import sys

import pytest

from mynotes import capture, capture_linux

UBUNTU_22_04 = "pw-record [options] <file>\n  -h, --help                            Show this help\n"  # 0.3.48
UBUNTU_24_04 = "pw-record [options] [<file>|-]\n  -h, --help                            Show this help\n"  # 1.0.5
SINCE_1_4 = UBUNTU_24_04 + "  -a, --raw                             RAW mode\n"
TOOLS = {"pw-record": "/usr/bin/pw-record", "ffmpeg": "/usr/bin/ffmpeg"}


@pytest.fixture(autouse=True)
def no_choice(monkeypatch):
    monkeypatch.delenv(capture_linux.RECORDER_ENV, raising=False)
    monkeypatch.delenv(capture_linux.SOURCE_ENV, raising=False)


@pytest.mark.parametrize("offered,start", [
    (SINCE_1_4, ["/usr/bin/pw-record", "--raw", "--rate"]),
    (UBUNTU_24_04, ["/usr/bin/pw-record", "--rate"]),
    (UBUNTU_22_04, ["/usr/bin/ffmpeg"]),
    ("", ["/usr/bin/ffmpeg"]),
], ids=["1.4", "Ubuntu 24.04", "Ubuntu 22.04", "broken"])
def test_the_recorder_is_started_as_its_version_wants(offered, start):
    command = capture_linux.recorder_command(which=TOOLS.get, help_of=lambda _: offered)
    assert command[:len(start)] == start and command[-1] == "-"


def test_a_pw_record_that_only_writes_files_is_no_recorder():
    with pytest.raises(capture.CaptureError, match="FFmpeg"):
        capture_linux.recorder_command(which={"pw-record": "/usr/bin/pw-record"}.get, help_of=lambda _: UBUNTU_22_04)


@pytest.mark.skipif(sys.platform == "win32", reason="A script stands for pw-record")
def test_pw_record_is_asked_once_and_again_after_an_update(tmp_path):
    tool, asked = tmp_path / "pw-record", tmp_path / "asked"

    def install(said: str, when: int) -> None:
        tool.write_text(f"#!/bin/sh\necho \"$1 $LC_ALL\" >> '{asked}'\ncat <<'END'\n{said}END\n")
        tool.chmod(0o755)
        os.utime(tool, (when, when))

    install(UBUNTU_24_04, 1)
    assert capture_linux.pw_record_help(str(tool)) == capture_linux.pw_record_help(str(tool)) == UBUNTU_24_04
    assert asked.read_text() == "--help C\n"
    install(SINCE_1_4, 2)
    assert "--raw" in capture_linux.pw_record_help(str(tool))
    assert capture_linux.pw_record_help(str(tmp_path / "missing")) == ""


@pytest.mark.skipif(sys.platform == "win32", reason="A script stands for pw-record")
def test_a_pw_record_that_did_not_answer_is_asked_again(tmp_path, monkeypatch):
    tool = tmp_path / "pw-record"
    tool.write_text(f"#!/bin/sh\ncat <<'END'\n{UBUNTU_24_04}END\n")
    tool.chmod(0o755)

    def slow(*_args, **_options):
        raise subprocess.TimeoutExpired("pw-record", 10)

    with monkeypatch.context() as patched:
        patched.setattr(capture_linux.subprocess, "run", slow)
        assert capture_linux.pw_record_help(str(tool)) == ""
    assert capture_linux.pw_record_help(str(tool)) == UBUNTU_24_04
