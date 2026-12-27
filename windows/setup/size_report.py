"""Say what the Windows installer is made of: for each part, its files and what they take once compressed.

Each part is compressed alone by the compiler and with the setting of the installer. The installer compresses
them together, so it may be a little smaller than their sum.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
from collections import defaultdict
from pathlib import Path

PACKAGES = "runtime/Lib/site-packages/"
SMALL = 1024 * 1024  # Smaller packages are one line.


def part_of(relative: str) -> str:
    """The name a reader gives to this file of the installation."""
    if relative.startswith(PACKAGES):
        name = relative[len(PACKAGES):].split("/")[0]
        return "Python package " + re.sub(r"(\.libs|-[^-/]+\.(dist-info|data))$", "", name, flags=re.I)
    if relative.startswith("runtime/"):
        return "Python"
    if relative.startswith("speech/"):
        return "speech: " + relative.split("/")[1]
    first = relative.split("/")
    return {"desktop": "the app", "capture": "the recorder", "office": "LibreOffice"}.get(first[0], "licenses and notices") if len(first) > 1 else "licenses and notices"


def parts(folder: Path) -> dict[str, list[Path]]:
    found: dict[str, list[Path]] = defaultdict(list)
    for path in sorted(folder.rglob("*")):
        relative = path.relative_to(folder).as_posix()
        # The uninstaller is written by the installation, and Python writes __pycache__ when it runs.
        if path.is_file() and not re.match(r"unins\d+\.", relative) and "/__pycache__/" not in relative:
            found[part_of(relative)].append(path)
    small = [name for name, files in found.items() if name.startswith("Python package ") and size(files) < SMALL]
    for name in small:
        found["Python package, the small ones"] += found.pop(name)
    return dict(found)


def size(files: list[Path]) -> int:
    return sum(path.stat().st_size for path in files)


def compressed(iscc: Path, setting: str, files: list[Path], work: Path) -> int:
    script = work / "part.iss"
    lines = "\n".join(f'Source: "{path}"; DestDir: "{{app}}\\{number}"' for number, path in enumerate(files))
    script.write_text(f"[Setup]\nAppName=part\nAppVersion=1\nDefaultDirName={{tmp}}\nOutputDir={work}\nOutputBaseFilename=part\n"
                      f"Compression={setting}\nSolidCompression=yes\nArchitecturesAllowed=x64os\nSetupArchitecture=x64\n[Files]\n{lines}\n", encoding="utf-8-sig")
    subprocess.run([str(iscc), "/Q", str(script)], check=True, timeout=1800)
    return (work / "part.exe").stat().st_size


def report(folder: Path, iscc: Path, setting: str) -> list[dict]:
    with tempfile.TemporaryDirectory(prefix="mynotes-sizes-") as temporary:
        work = Path(temporary)
        nothing = compressed(iscc, setting, [], work)
        rows = [{"part": name, "files": len(files), "bytes": size(files), "compressed": compressed(iscc, setting, files, work) - nothing}
                for name, files in parts(folder).items()]
    return sorted(rows, key=lambda row: -row["compressed"])


def table(rows: list[dict], installer: int | None, setting: str) -> str:
    def megabytes(value: int) -> str:
        return f"{value / 1e6:.1f}"
    lines = [f"Compressed with `{setting}`, each part alone.", "", "| Part | Files | On the disk, MB | In the installer, MB |", "| --- | ---: | ---: | ---: |"]
    lines += [f"| {row['part']} | {row['files']} | {megabytes(row['bytes'])} | {megabytes(row['compressed'])} |" for row in rows]
    lines.append(f"| **All** | {sum(row['files'] for row in rows)} | {megabytes(sum(row['bytes'] for row in rows))} | {megabytes(sum(row['compressed'] for row in rows))} |")
    if installer:
        lines += ["", f"The installer: **{megabytes(installer)} MB**."]
    return "\n".join(lines) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path, help="the installed application, or the folder it is built from")
    parser.add_argument("--iscc", type=Path, required=True)
    parser.add_argument("--installer", type=Path)
    parser.add_argument("--compression", help="another setting than the one of MyNotes.iss")
    parser.add_argument("--json", type=Path)
    args = parser.parse_args()
    script = Path(__file__).with_name("MyNotes.iss").read_text(encoding="utf-8-sig")
    setting = args.compression or re.search(r"^Compression=(\S+)", script, re.M)[1]
    rows = report(args.folder.resolve(), args.iscc, setting)
    if args.json:
        args.json.write_text(json.dumps(rows, indent=2), encoding="utf-8")
    print(table(rows, args.installer.stat().st_size if args.installer else None, setting))


if __name__ == "__main__":
    main()
