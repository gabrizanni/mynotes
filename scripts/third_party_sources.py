#!/usr/bin/env python3
"""Build the source archive that goes with the Windows installer.

The installer carries PyAV, and with it FFmpeg (LGPL), compiled by `windows/setup/build_pyav.py` from the sources that
`windows/setup/pyav.json` pins, and lxml, whose wheel has libiconv (LGPL) inside. Who distributes them gives their source in the same place: this file is attached to
every release that has the installer. Up to 0.5.5 the installer had PyAV's wheel from PyPI, with x264 and x265 (GPL):
`--up-to-0.5.5` makes the archive of those releases again, byte for byte.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import tarfile
import tomllib
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
RECIPE = ("windows/setup/build_pyav.py", "windows/setup/pyav.json", ".github/workflows/pyav-windows.yml")
README = """Source code of the copyleft libraries inside the MyNotes installer for Windows

The installer carries FFmpeg {ffmpeg} (LGPL-2.1-or-later) inside PyAV {pyav} (BSD-3-Clause), as shared libraries in
runtime/Lib/site-packages/av.libs. MyNotes does not change them. FFmpeg is configured without its GPL and
non-free parts and without any other library; build/ has the recipe that compiles both, with every option.
You can put your own build of FFmpeg {ffmpeg} in that folder, under the same file names.

It also carries lxml {lxml} (BSD-3-Clause) as published on PyPI, whose etree and objectify modules have GNU libiconv 1.17
(LGPL-2.1-or-later) linked inside. libxml2-win-binaries is the recipe that compiles it with libxml2, libxslt and zlib,
from the four winlibs archives here; lxml's own source has the rest.

The source of MyNotes itself (MIT) is in the same release, as GitHub's source archives.

The license texts are in licenses/.
"""

# lxml's wheel for Windows takes the latest release of libxml2-win-binaries: the one of 17 May 2026 when 6.1.3 was built,
# on 2 September. The commits are those of its submodules. For a new lxml, look at both again.
LXML = "6.1.3"
WINLIBS = (
    ("libiconv", "880a1fa8b5581e37e136a7b051947d3ea39097b6", "89dd45d7f074ddae04dcd25cc4ceace3432c04b72dc36a6508854aac713f3eb6"),
    ("libxml2", "bb84678855e3407fc88180295c992f9c984e28e0", "5182396205f97b183d34ab8dadd7693523c7d4e2137394aec02514a5a9a9dcf0"),
    ("libxslt", "c0076eaa6e0d1f99e01107e8db225a308eb1e543", "d687aaf48527e042d942dccbc74fbcd150588522305e63d3e91785d9b6590677"),
    ("zlib", "0089522e62e6b5d4950e62bd20f0cb06a9288413", "e2af9f28fcdf723e464b40af73fdeed07ce3e581a9ea110702c1ba733983f8a0"),
)
LXML_SOURCES = (
    (f"lxml-{LXML}.tar.gz", "https://files.pythonhosted.org/packages/23/ad/"
     f"28ecd7cb894d172f3c9c80a075eeeb2017ac62e3632cee05a5f9493547eb/lxml-{LXML}.tar.gz",
     "45222d94ddd511536f3b2f7d9deae3b2339b4ce0f075f1ca25703b07cad9dd21"),
    ("libxml2-win-binaries-2026.05.17.tar.gz", "https://github.com/lxml/libxml2-win-binaries/archive/refs/tags/2026.05.17.tar.gz",
     "ed1e59196361c8753e2c2d5ce4d2ad5f2c721a1876479f08e918e93c00750813"),
    *((f"winlibs-{name}-{commit}.tar.gz", f"https://github.com/winlibs/{name}/archive/{commit}.tar.gz", digest)
      for name, commit, digest in WINLIBS),
)

# What the installers up to 0.5.5 carried.
PYAV = "16.1.0"
PYAV_FFMPEG = "8.0.1-3"
X264 = "32c3b801191522961102d4bea292cdb61068d0dd"
# (file name, address, sha256).
OLD_SOURCES = (
    ("ffmpeg-8.0.1.tar.xz", "https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz",
     "05ee0b03119b45c0bdb4df654b96802e909e0a752f72e4fe3794f487229e5a41"),
    (f"x264-{X264}.tar.bz2", f"https://code.videolan.org/videolan/x264/-/archive/{X264}/x264-{X264}.tar.bz2",
     "d7748f350127cea138ad97479c385c9a35a6f8527bc6ef7a52236777cf30b839"),
    ("x265_4.1.tar.gz", "https://bitbucket.org/multicoreware/x265_git/downloads/x265_4.1.tar.gz",
     "a31699c6a89806b74b0151e5e6a7df65de4b49050482fe5ebf8a4379d7af8f29"),
    ("lame_3.100.tar.gz", "https://deb.debian.org/debian/pool/main/l/lame/lame_3.100.orig.tar.gz",
     "ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e"),
    ("libiconv-1.18.tar.gz", "https://ftp.gnu.org/pub/gnu/libiconv/libiconv-1.18.tar.gz",
     "3b08f5f4f9b4eb82f151a7040bfd6fe6c6fb922efe4b1659c66ea933276965e8"),
    (f"PyAV-{PYAV}.tar.gz", f"https://github.com/PyAV-Org/PyAV/archive/refs/tags/v{PYAV}.tar.gz",
     "9a73e1955c1d0e6d1228f3f566326f58be4303614b04e4549c2c1a93a0c9ee58"),
    # The build scripts and the patches applied to the sources above.
    (f"pyav-ffmpeg-{PYAV_FFMPEG}.tar.gz",
     f"https://github.com/PyAV-Org/pyav-ffmpeg/archive/refs/tags/{PYAV_FFMPEG}.tar.gz",
     "28472ec57ba6529e1edf65ceadcbed09169ece1542862bb351f4d9c99279a37c"),
)
OLD_README = f"""Source code of the copyleft libraries inside the MyNotes installer for Windows

The installer carries PyAV {PYAV} as published on PyPI, built by pyav-ffmpeg {PYAV_FFMPEG}:
FFmpeg 8.0.1 with x264 and x265 (GPL-2.0-or-later), LAME 3.100 and libiconv 1.18 (LGPL).
MyNotes does not change them. The build scripts and patches are in pyav-ffmpeg-{PYAV_FFMPEG}.tar.gz.
The source of MyNotes itself (MIT) is in the same release, as GitHub's source archives.

Because of x264 and x265, the Windows installer as a whole is distributed under GPL-3.0-or-later.
The license texts are in licenses/.
"""


def locked(name: str) -> str:
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    return next(row["version"] for row in lock["package"] if row["name"] == name)


def fetch(address: str, digest: str, target: Path) -> bytes:
    if not target.is_file():
        request = urllib.request.Request(address, headers={"User-Agent": "third-party-sources"})
        with urllib.request.urlopen(request, timeout=300) as response:
            data = response.read()
        partial = target.with_name(target.name + ".part")
        partial.write_bytes(data)
        partial.replace(target)
    data = target.read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"{target.name}: checksum mismatch")
    return data


def contents() -> tuple[str, list[tuple[str, bytes]], list[tuple[str, str, str]]]:
    """Name of the archive, files of this repository and files to download, for the installer of this checkout."""
    pins = json.loads((ROOT / "windows/setup/pyav.json").read_text(encoding="utf-8"))
    ffmpeg, pyav = pins["ffmpeg"], pins["pyav"]
    if locked("av") != pyav["version"]:
        raise SystemExit(f"uv.lock has PyAV {locked('av')}, windows/setup/pyav.json has {pyav['version']}: update it first.")
    if locked("lxml") != LXML:
        raise SystemExit(f"uv.lock has lxml {locked('lxml')}, this script has the sources of {LXML}: update them first.")
    readme = README.format(ffmpeg=ffmpeg["version"], pyav=pyav["version"], lxml=LXML)
    files = [("README.txt", readme.encode("utf-8"))]
    files.append(("licenses/LGPL-2.1.txt", (ROOT / "licenses/LGPL-2.1.txt").read_bytes()))
    files += [(f"build/{Path(name).name}", (ROOT / name).read_bytes()) for name in RECIPE]
    return (f"MyNotes-third-party-sources-ffmpeg-{ffmpeg['version']}.tar", files,
            [(f"{pin['folder']}.tar{Path(pin['url']).suffix}", pin["url"], pin["sha256"]) for pin in (ffmpeg, pyav)] + list(LXML_SOURCES))


def old_contents() -> tuple[str, list[tuple[str, bytes]], list[tuple[str, str, str]]]:
    files = [("README.txt", OLD_README.encode("utf-8"))]
    files += [(f"licenses/{name}", (ROOT / "licenses" / name).read_bytes())
              for name in ("GPL-2.0.txt", "GPL-3.0.txt", "LGPL-2.1.txt", "LGPL-3.0.txt")]
    return f"MyNotes-third-party-sources-av-{PYAV}.tar", files, list(OLD_SOURCES)


def build(output: Path, cache: Path, *, old: bool = False) -> Path:
    archive_name, files, sources = old_contents() if old else contents()
    cache.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    for name, address, digest in sources:
        print(f"{name}", flush=True)
        files.append((name, fetch(address, digest, cache / name)))
    result = output / archive_name
    with tarfile.open(result, "w") as archive:  # The sources are already compressed.
        for name, data in files:
            row = tarfile.TarInfo(f"MyNotes-third-party-sources/{name}")
            row.size = len(data)
            row.mode = 0o644
            archive.addfile(row, io.BytesIO(data))
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist")
    parser.add_argument("--cache", type=Path, default=ROOT / "dist/third-party-cache")
    parser.add_argument("--up-to-0.5.5", action="store_true", dest="old", help="the archive of the releases that had x264 and x265")
    args = parser.parse_args()
    print(build(args.output, args.cache, old=args.old))


if __name__ == "__main__":
    main()
