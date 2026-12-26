"""Build the PyAV wheel that the Windows installer carries, with an FFmpeg that has no GPL part.

The wheel on PyPI brings x264, x265 and other video libraries. MyNotes only reads and writes audio, and FFmpeg does
that by itself: here it is compiled from its own source and no other library, so all of it is LGPL-2.1-or-later. Of its
filters it keeps the two that convert a sound: two others are under the GPL, and `configure` does not say it.
`pyav.json` pins every input; it needs Visual Studio's compiler, and `make` and `nasm` in MSYS2.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import tarfile
import urllib.request
from pathlib import Path
from zipfile import ZipFile

PINS = json.loads((Path(__file__).with_name("pyav.json")).read_text(encoding="utf-8"))
PYTHON_VERSION = "3.12.14"
LIBRARIES = ("avcodec", "avdevice", "avfilter", "avformat", "avutil", "swresample", "swscale")


def run(*args: str | Path, cwd: Path, env: dict[str, str], timeout: int = 600) -> None:
    subprocess.run(list(map(str, args)), cwd=cwd, env=env, check=True, timeout=timeout)


def source(name: str, work: Path) -> Path:
    """The folder of a pinned source, once its archive is the one we know."""
    pin = PINS[name]
    with urllib.request.urlopen(pin["url"], timeout=300) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != pin["sha256"]:
        raise ValueError(f"{pin['url']}: checksum mismatch")
    with tarfile.open(fileobj=io.BytesIO(data)) as package:
        package.extractall(work, filter="data")
    return work / pin["folder"]


def compiler() -> dict[str, str]:
    """The environment of the 64-bit compiler, with the tools of MSYS2 after its own `link`."""
    finder = Path(os.environ["ProgramFiles(x86)"]) / "Microsoft Visual Studio/Installer/vswhere.exe"
    studio = subprocess.check_output([str(finder), "-latest", "-products", "*", "-property", "installationPath",
                                      "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64"], text=True).strip()
    listed = subprocess.check_output(f'cmd /s /c ""{studio}\\VC\\Auxiliary\\Build\\vcvars64.bat" >nul && set"', text=True)
    env = dict(line.split("=", 1) for line in listed.splitlines() if "=" in line and not line.startswith("="))
    env = {name.upper(): value for name, value in env.items()}
    tools = Path(shutil.which("cl", path=env["PATH"])).parent
    msys = Path(os.environ.get("MSYS2_ROOT", "C:/msys64")) / "usr/bin"
    # DISTUTILS_USE_SDK: PyAV is compiled in this same environment. SOURCE_DATE_EPOCH: no time of the build in the wheel.
    return {**env, "PATH": os.pathsep.join([str(tools), str(msys), env["PATH"]]), "MSYS2_ROOT": str(msys.parents[1]),
            "DISTUTILS_USE_SDK": "1", "MSSDK": "1", "SOURCE_DATE_EPOCH": "1767225600"}


def gpl_sources(folder: Path) -> list[str]:
    """The compiled files, with what they include, whose own header says GPL: `configure` can leave some in."""
    used = {path.with_suffix(suffix) for path in folder.rglob("*.o") for suffix in (".c", ".asm")}
    for listed in folder.rglob("*.d"):  # What `make` found that each object depends on.
        used |= {folder / name for name in listed.read_text(encoding="utf-8").split() if not name.endswith((":", "\\"))}
    header = re.compile(r"GNU[\s*;%#]+General[\s*;%#]+Public")
    return sorted(str(path) for path in used if path.is_file() and header.search(path.read_text(encoding="utf-8", errors="replace")))


def build_ffmpeg(work: Path, env: dict[str, str]) -> Path:
    folder = source("ffmpeg", work)
    options = " ".join(f"'{option}'" for option in PINS["ffmpeg"]["configure"])
    bash, built = Path(env["MSYS2_ROOT"]) / "usr/bin/bash.exe", work / "built"
    script = (f"set -e; ./configure --prefix=/ffmpeg {options} || {{ tail -n 60 ffbuild/config.log; exit 1; }}; "
              f"make -j{os.cpu_count()}; make install DESTDIR=\"$(cygpath -u '{built}')\"")
    run(bash, "--noprofile", "--norc", "-c", script, cwd=folder, env=env, timeout=5400)
    config = (folder / "config.h").read_text(encoding="utf-8")
    if (f'#define FFMPEG_LICENSE "{PINS["ffmpeg"]["license"]}"' not in config
            or re.search(r"#define CONFIG_(GPL|NONFREE|VERSION3) 1", config)):
        raise RuntimeError("FFmpeg was not configured as LGPL-2.1-or-later")
    if found := gpl_sources(folder):
        raise RuntimeError(f"FFmpeg has files under the GPL: {', '.join(found)}")
    return built / "ffmpeg"


def build_wheel(work: Path, output: Path, ffmpeg: Path, env: dict[str, str]) -> Path:
    folder = source("pyav", work)
    # setuptools puts every COPYING* of the source in the licenses of the wheel.
    shutil.copyfile(work / PINS["ffmpeg"]["folder"] / "COPYING.LGPLv2.1", folder / "COPYING.FFmpeg.LGPLv2.1")
    requirements = work / "tools.txt"
    requirements.write_text("\n".join(PINS["tools"]) + "\n", encoding="utf-8")
    run("uv", "venv", "--python", PYTHON_VERSION, work / "tools", cwd=work, env=env)
    python = work / "tools/Scripts/python.exe"
    run("uv", "pip", "install", "--python", python, "--require-hashes", "--only-binary", ":all:", "-r", requirements,
        cwd=work, env=env)
    libraries = [ffmpeg / "bin", ffmpeg / "lib"]  # FFmpeg puts the .lib files of this compiler beside the DLLs.
    run(python, "setup.py", "bdist_wheel", "--build-number", PINS["pyav"]["build"], "--dist-dir", work / "plain",
        cwd=folder, timeout=3600, env={
            **env, "CL": "/Brepro", "LINK": "/Brepro",
            "INCLUDE": f"{ffmpeg / 'include'};{env['INCLUDE']}", "LIB": ";".join([*map(str, libraries), env["LIB"]])})
    plain, = (work / "plain").glob("av-*.whl")
    # The DLLs keep their names, so that who has another build of this FFmpeg can put it in their place.
    run(python, "-m", "delvewheel", "repair", "--no-mangle-all", "--add-path", ffmpeg / "bin", "--wheel-dir", output, plain,
        cwd=work, env=env)
    wheel, = output.glob("av-*.whl")
    return wheel


def check(wheel: Path, work: Path, env: dict[str, str]) -> None:
    """The seven libraries of FFmpeg and nothing else, all under the license that they say to PyAV."""
    with ZipFile(wheel) as package:
        carried = {Path(name).name: package.getinfo(name).file_size for name in package.namelist() if name.lower().endswith(".dll")}
    print(json.dumps(carried, indent=2), flush=True)
    if sorted(re.sub(r"-\d+\.dll$", "", name) for name in carried) != sorted(LIBRARIES):
        raise RuntimeError(f"Unexpected libraries in {wheel.name}: {sorted(carried)}")
    run("uv", "venv", "--python", PYTHON_VERSION, work / "clean", cwd=work, env=env)
    python = work / "clean/Scripts/python.exe"
    run("uv", "pip", "install", "--python", python, "--no-deps", wheel, cwd=work, env=env)
    licenses = json.loads(subprocess.check_output([str(python), "-I", "-c",
        "import av, json; print(json.dumps({'version': av.ffmpeg_version_info, **av._core.library_meta}))"],
        cwd=work, text=True, timeout=120))
    print(json.dumps(licenses, indent=2), flush=True)
    version = licenses.pop("version")
    if version != PINS["ffmpeg"]["version"] or {row["license"] for row in licenses.values()} != {PINS["ffmpeg"]["license"]}:
        raise RuntimeError("The wheel does not carry the FFmpeg that was built for it")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True, help="an empty folder whose path has no spaces")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    work, output = args.work.resolve(), args.output.resolve()
    work.mkdir(parents=True)
    output.mkdir(parents=True, exist_ok=True)
    env = compiler()
    wheel = build_wheel(work, output, build_ffmpeg(work, env), env)
    check(wheel, work, env)
    digest = hashlib.sha256(wheel.read_bytes()).hexdigest()
    wheel.with_name(wheel.name + ".sha256").write_text(f"{digest}  {wheel.name}\n", encoding="utf-8")
    print(wheel, digest)


if __name__ == "__main__":
    main()
