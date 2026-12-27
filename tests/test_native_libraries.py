"""The programs of the Windows installer start on a computer that has nothing else: every library they ask for is there."""
import os
import re
import struct
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "windows/setup"))
import native_libraries as native  # noqa: E402


def program(path: Path, *now: str, later: tuple[str, ...] = ()) -> Path:
    """The smallest x64 file that asks Windows for these libraries: at the start, and when it first needs them."""
    virtual, raw = 0x1000, 0x400
    tables, names = bytearray(), bytearray()
    names_at = 20 * (len(now) + 1) + 32 * (len(later) + 1)
    for number, name in enumerate(now + later):
        address = virtual + names_at + len(names)
        names += name.encode() + b"\0"
        tables += struct.pack("<IIIII", 0, 0, 0, address, 0) if number < len(now) else struct.pack("<8I", 1, address, 0, 0, 0, 0, 0, 0)
        if number == len(now) - 1:
            tables += bytes(20)
    if not now:
        tables[:0] = bytes(20)
    section = bytes(tables + bytes(32) + names)
    directories = bytearray(16 * 8)
    struct.pack_into("<II", directories, 8, virtual, 20)
    if later:
        struct.pack_into("<II", directories, 13 * 8, virtual + 20 * (len(now) + 1), 32)
    optional = struct.pack("<H", 0x20B) + bytes(106) + struct.pack("<I", 16) + directories
    header = b"PE\0\0" + struct.pack("<HHIIIHH", 0x8664, 1, 0, 0, 0, len(optional), 0) + optional
    header += b".idata\0\0" + struct.pack("<IIII", len(section), virtual, len(section), raw) + bytes(16)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes((b"MZ" + bytes(58) + struct.pack("<I", 64) + header).ljust(raw, b"\0") + section)
    return path


def test_it_reads_what_a_program_asks_for(tmp_path):
    path = program(tmp_path / "one.exe", "KERNEL32.dll", "MSVCP140.dll", later=("WebView2.dll",))
    assert native.imports(path) == {"kernel32.dll", "msvcp140.dll", "webview2.dll"}
    assert native.machine(path) == 0x8664
    assert native.imports(program(tmp_path / "none.exe")) == set()
    (tmp_path / "text.dll").write_text("not a program")
    with pytest.raises(ValueError):
        native.imports(tmp_path / "text.dll")


def test_the_build_stops_when_a_new_windows_would_not_start_a_program(tmp_path):
    program(tmp_path / "speech/whisper/whisper-cli.exe", "KERNEL32.dll", "MSVCP140.dll", "api-ms-win-crt-heap-l1-1-0.dll")
    assert native.missing(tmp_path) == {"speech/whisper/whisper-cli.exe": ["msvcp140.dll"]}
    with pytest.raises(RuntimeError, match=r"whisper-cli\.exe: msvcp140\.dll"):
        native.refuse_missing(tmp_path)
    # Beside another program it does not help; beside this one it does.
    program(tmp_path / "desktop/msvcp140.dll", "KERNEL32.dll")
    assert native.missing(tmp_path)
    program(tmp_path / "speech/whisper/msvcp140.dll", "KERNEL32.dll")
    native.refuse_missing(tmp_path)


def test_a_library_of_python_finds_what_is_beside_python(tmp_path):
    program(tmp_path / "runtime/Lib/site-packages/one/_one.pyd", "python312.dll", "VCRUNTIME140.dll")
    assert native.missing(tmp_path)
    program(tmp_path / "runtime/python312.dll", "KERNEL32.dll")
    program(tmp_path / "runtime/vcruntime140.dll", "KERNEL32.dll")
    native.refuse_missing(tmp_path)


def test_the_cpp_runtime_never_counts_as_a_part_of_windows():
    assert "kernel32.dll" in native.WINDOWS
    assert not [name for name in native.WINDOWS if re.match(r"msvcp1|vcruntime|vcomp|concrt|vccorlib|mfc|libomp|libgcc", name)]


def test_the_notices_name_the_files_of_microsoft():
    notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    assert "Microsoft Visual C++ runtime, beside the programs" in notices
    assert all(f"`{name}`" in notices for name in native.RUNTIME)


@pytest.mark.skipif(sys.platform != "win32" or not os.environ.get("CI"), reason="needs the Visual Studio of the build")
def test_the_runtime_of_visual_studio_is_the_one_of_microsoft(tmp_path):
    native.carry_runtime(tmp_path)
    assert sorted(path.name for path in tmp_path.iterdir()) == sorted(native.RUNTIME)
