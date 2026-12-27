"""Every library that the programs of the installer ask for: in the installer, or a part of every Windows 11.

A program that misses one does not start (0xC0000135), and the computers that build MyNotes never show it, because
Visual Studio put the C++ runtime in their Windows. The runtime is copied from there, beside the programs that need it:
Microsoft lets a program carry any file of VC/Redist, unmodified (https://aka.ms/vs/18/redistribution).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import struct
import subprocess
from pathlib import Path

RUNTIME = ("msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcomp140.dll")
OLDEST_RUNTIME = (14, 40)  # It runs what an older compiler made, not what a newer one did.
# What the programs of today ask Windows for: a new name stops the build until somebody looks at where it comes from.
WINDOWS = frozenset("""
    advapi32.dll avicap32.dll bcrypt.dll bcryptprimitives.dll cabinet.dll combase.dll comctl32.dll
    comdlg32.dll crypt32.dll dbghelp.dll dwmapi.dll dxgi.dll gdi32.dll imm32.dll iphlpapi.dll kernel32.dll
    mpr.dll mscoree.dll msi.dll msimg32.dll msvcrt.dll ncrypt.dll ntdll.dll ole32.dll oleaut32.dll propsys.dll
    psapi.dll rpcrt4.dll secur32.dll setupapi.dll shcore.dll shell32.dll shlwapi.dll sspicli.dll user32.dll
    uxtheme.dll version.dll windowscodecs.dll winhttp.dll winmm.dll winspool.drv ws2_32.dll wtsapi32.dll
""".split())


def _text(data: bytes, start: int) -> str:
    return data[start:data.index(b"\0", start)].decode("ascii").lower()


def imports(path: Path) -> set[str]:
    """The libraries that Windows loads with this file, and the ones that the file loads when it first needs them."""
    data = path.read_bytes()
    if data[:2] != b"MZ":
        raise ValueError(f"{path.name} is not a program of Windows")
    header = struct.unpack_from("<I", data, 0x3C)[0]
    if data[header:header + 4] != b"PE\0\0":
        raise ValueError(f"{path.name} is not a program of Windows")
    sections, optional_size = struct.unpack_from("<H", data, header + 6)[0], struct.unpack_from("<H", data, header + 20)[0]
    optional = header + 24
    magic = struct.unpack_from("<H", data, optional)[0]
    directories = optional + (112 if magic == 0x20B else 96)
    count = struct.unpack_from("<I", data, directories - 4)[0]
    table = [struct.unpack_from("<IIII", data, optional + optional_size + 40 * number + 8) for number in range(sections)]

    def place(address: int) -> int:
        for _, virtual, size, raw in table:
            if virtual <= address < virtual + size:
                return address - virtual + raw
        raise ValueError(f"{path.name} has an address outside its sections")

    found = set()
    for directory, entry, name in ((1, 20, 12), (13, 32, 4)):  # The import table, and the delayed one.
        address = struct.unpack_from("<I", data, directories + 8 * directory)[0] if directory < count else 0
        at = place(address) if address else 0
        while at and (target := struct.unpack_from("<I", data, at + name)[0]):
            found.add(_text(data, place(target)))
            at += entry
    return found


def machine(path: Path) -> int:
    data = path.read_bytes()
    return struct.unpack_from("<H", data, struct.unpack_from("<I", data, 0x3C)[0] + 4)[0]


def beside(stage: Path, path: Path) -> list[Path]:
    """The folders of the installer where Windows looks for what this file asks: its own, and the one of its program."""
    folders = [path.parent]
    runtime = stage / "runtime"
    if path.is_relative_to(runtime):  # Loaded by python.exe; PyAV also adds the folder of its FFmpeg.
        folders += [runtime, runtime / "Lib/site-packages/av.libs"]
    return folders


def missing(stage: Path) -> dict[str, list[str]]:
    """For each program or library of the installer, what it asks for that a new Windows 11 does not have."""
    lost = {}
    for path in sorted(stage.rglob("*")):
        if path.suffix.lower() not in {".exe", ".dll", ".pyd"} or not path.is_file():
            continue
        carried = {item.name.lower() for folder in beside(stage, path) if folder.is_dir() for item in folder.iterdir()}
        names = sorted(name for name in imports(path) if name not in carried and name not in WINDOWS
                       and not name.startswith(("api-ms-win-", "ext-ms-win-")))
        if names:
            lost[path.relative_to(stage).as_posix()] = names
    return lost


def refuse_missing(stage: Path) -> None:
    if lost := missing(stage):
        lines = "\n".join(f"  {name}: {', '.join(names)}" for name, names in lost.items())
        raise RuntimeError(f"These would not start on a new Windows 11, which does not have what they ask for:\n{lines}")


def redistributable() -> dict[str, Path]:
    """The C++ runtime in the folder of Visual Studio that Microsoft lets programs carry, once Windows trusts its signature."""
    finder = Path(os.environ["ProgramFiles(x86)"]) / "Microsoft Visual Studio/Installer/vswhere.exe"
    studio = Path(subprocess.check_output([str(finder), "-latest", "-products", "*", "-property", "installationPath"], text=True).strip())
    version = (studio / "VC/Auxiliary/Build/Microsoft.VCRedistVersion.default.txt").read_text(encoding="ascii").strip()
    folder = studio / "VC/Redist/MSVC" / version / "x64"
    print(f"The C++ runtime is in {folder}", flush=True)
    files = {}
    for name in RUNTIME:
        files[name], = (path for path in folder.glob(f"Microsoft.VC*.*/{name}") if ".Debug" not in path.parent.name)
    script = "; ".join(
        f"$f = Get-Item -LiteralPath '{path}'; $s = Get-AuthenticodeSignature -LiteralPath $f.FullName; "
        "\"$($s.Status)|$($s.SignerCertificate.Subject)|$($f.VersionInfo.FileVersionRaw)\"" for path in files.values())
    told = subprocess.check_output(["pwsh", "-NoProfile", "-Command", script], text=True, timeout=120).split("\n")
    for (name, path), line in zip(files.items(), told):
        status, signer, number = line.strip().split("|")
        if status != "Valid" or "O=Microsoft Corporation" not in signer:
            raise RuntimeError(f"{name} is not signed by Microsoft: {line}")
        if tuple(map(int, number.split(".")[:2])) < OLDEST_RUNTIME or machine(path) != 0x8664:
            raise RuntimeError(f"{name} {number} is not the C++ runtime that MyNotes needs")
        print(f"{name} {number} {hashlib.sha256(path.read_bytes()).hexdigest()}", flush=True)
    return files


def carry_runtime(destination: Path, names: tuple[str, ...] = RUNTIME) -> None:
    files = redistributable()
    for name in names:
        shutil.copyfile(files[name], destination / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="an installed MyNotes, or the folder that the installer is made from")
    print(json.dumps(missing(parser.parse_args().folder.resolve()), indent=2))
