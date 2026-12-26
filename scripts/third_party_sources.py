#!/usr/bin/env python3
"""Build the source archive that goes with the Windows installer.

The installer carries PyAV's Windows wheel, and with it FFmpeg built with x264 and x265 (GPL), LAME and
libiconv (LGPL). Who distributes them gives their source in the same place: this file is attached to every
release that has the installer. The versions are the ones `pyav-ffmpeg` pins for that wheel.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import tarfile
import tomllib
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
PYAV = "16.1.0"
PYAV_FFMPEG = "8.0.1-3"
X264 = "32c3b801191522961102d4bea292cdb61068d0dd"
# (file name, address, sha256). A sha256 of None is a tag archive made by GitHub, whose bytes may change.
SOURCES = (
    ("ffmpeg-8.0.1.tar.xz", "https://ffmpeg.org/releases/ffmpeg-8.0.1.tar.xz",
     "05ee0b03119b45c0bdb4df654b96802e909e0a752f72e4fe3794f487229e5a41"),
    (f"x264-{X264}.tar.bz2", f"https://code.videolan.org/videolan/x264/-/archive/{X264}/x264-{X264}.tar.bz2",
     "d7748f350127cea138ad97479c385c9a35a6f8527bc6ef7a52236777cf30b839"),
    ("x265_4.1.tar.gz", "https://bitbucket.org/multicoreware/x265_git/downloads/x265_4.1.tar.gz",
     "a31699c6a89806b74b0151e5e6a7df65de4b49050482fe5ebf8a4379d7af8f29"),
    ("lame_3.100.tar.gz", "https://deb.debian.org/debian/pool/main/l/lame/lame_3.100.orig.tar.gz",
     "ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e"),
    ("libiconv-1.18.tar.gz", "https://ftp.gnu.org/pub/gnu/libiconv/libiconv-1.18.tar.gz", None),
    (f"PyAV-{PYAV}.tar.gz", f"https://github.com/PyAV-Org/PyAV/archive/refs/tags/v{PYAV}.tar.gz", None),
    # The build scripts and the patches applied to the sources above.
    (f"pyav-ffmpeg-{PYAV_FFMPEG}.tar.gz",
     f"https://github.com/PyAV-Org/pyav-ffmpeg/archive/refs/tags/{PYAV_FFMPEG}.tar.gz", None),
)
README = f"""Source code of the copyleft libraries inside the MyNotes installer for Windows

The installer carries PyAV {PYAV} as published on PyPI, built by pyav-ffmpeg {PYAV_FFMPEG}:
FFmpeg 8.0.1 with x264 and x265 (GPL-2.0-or-later), LAME 3.100 and libiconv 1.18 (LGPL).
MyNotes does not change them. The build scripts and patches are in pyav-ffmpeg-{PYAV_FFMPEG}.tar.gz.
The source of MyNotes itself (MIT) is in the same release, as GitHub's source archives.

Because of x264 and x265, the Windows installer as a whole is distributed under GPL-3.0-or-later.
The license texts are in licenses/.
"""


def locked_pyav() -> str:
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    return next(row["version"] for row in lock["package"] if row["name"] == "av")


def fetch(address: str, digest: str | None, target: Path) -> bytes:
    if not target.is_file():
        request = urllib.request.Request(address, headers={"User-Agent": "third-party-sources"})
        with urllib.request.urlopen(request, timeout=300) as response:
            data = response.read()
        partial = target.with_name(target.name + ".part")
        partial.write_bytes(data)
        partial.replace(target)
    data = target.read_bytes()
    if digest and hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"{target.name}: checksum mismatch")
    return data


def build(output: Path, cache: Path) -> Path:
    if locked_pyav() != PYAV:
        raise SystemExit(f"uv.lock has PyAV {locked_pyav()}, this script has the sources of {PYAV}: update it first.")
    cache.mkdir(parents=True, exist_ok=True)
    output.mkdir(parents=True, exist_ok=True)
    files = [("README.txt", README.encode("utf-8"))]
    files += [(f"licenses/{path.name}", path.read_bytes()) for path in sorted((ROOT / "licenses").glob("*.txt"))]
    for name, address, digest in SOURCES:
        print(f"{name}", flush=True)
        files.append((name, fetch(address, digest, cache / name)))
    result = output / f"MyNotes-third-party-sources-av-{PYAV}.tar"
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
    args = parser.parse_args()
    print(build(args.output, args.cache))


if __name__ == "__main__":
    main()
