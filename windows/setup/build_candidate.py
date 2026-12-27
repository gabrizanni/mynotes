"""Build an internal Windows x64 installer using only pinned build inputs."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import tomllib
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).parent))
import native_libraries  # noqa: E402
PYTHON_VERSION = "3.12.14"
WHISPER_ARCHIVE_SHA256 = "6ba69e3482d7826214f90a6a9c84ca07782aec1e1d0c6a7c30c994fd5d816ccb"
WHISPER_LICENSE_SHA256 = "94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d"
SEGMENTATION_ARCHIVE_SHA256 = "24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488"
EMBEDDING_SHA256 = "f1ee61be04000b50392a63442e5dd9feaea7e81dddd494d3647cf1c3d88a1498"
EMBEDDING_LICENSE_SHA256 = "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"
# What nothing in MyNotes loads. The licenses in *.dist-info stay.
NOT_NEEDED = (
    "tcl", "DLLs/tcl86t.dll", "DLLs/tk86t.dll", "DLLs/_tkinter.pyd", "Lib/tkinter", "Lib/idlelib", "Lib/turtledemo",  # Windows of Python itself.
    "include", "libs", "Lib/ensurepip", "Lib/lib2to3", "DLLs/_test*.pyd", "DLLs/_ctypes_test.pyd",  # To build and test Python programs.
    "Lib/site-packages/pip", "Lib/site-packages/pip-*.dist-info", "Lib/site-packages/bin",
    "Lib/site-packages/Scripts",  # The libraries of sherpa_onnx a second time, byte for byte.
    "Lib/site-packages/sherpa_onnx/include", "Lib/site-packages/sherpa_onnx/lib/*.lib", "Lib/site-packages/sherpa_onnx/lib/sherpa-onnx-c*-api.dll",
    "Lib/site-packages/icalendar/tests", "Lib/site-packages/recurring_ical_events/test",
    "Lib/site-packages/PIL/_avif*.pyd",  # Pillow does without: MyNotes reads no picture of this format.
)


def run(*args: str | Path, env: dict[str, str] | None = None, timeout: int = 360, cwd: Path = ROOT) -> None:
    subprocess.run(list(map(str, args)), cwd=cwd, env=env, check=True, timeout=timeout)


def publish(project: Path, destination: Path, *properties: str) -> None:
    run("dotnet", "publish", project, "--configuration", "Release",
        "--runtime", "win-x64", "--self-contained", "true",
        "--output", destination, *properties)


def stage_app(stage: Path) -> None:
    """The app the student opens (desktop/), with the licenses its bundles carry on the Mac and on Linux."""
    source = ROOT / "desktop"
    npm = shutil.which("npm")
    if npm is None:
        raise FileNotFoundError("Install Node.js to build the MyNotes app")
    run(npm, "ci", cwd=source)
    run(npm, "run", "tauri", "build", "--", "--no-bundle", cwd=source, timeout=2700)
    shell = source / "src-tauri"
    app = stage / "desktop"
    app.mkdir()
    shutil.copyfile(Path(os.environ.get("CARGO_TARGET_DIR", shell / "target")) / "release/mynotes-desktop.exe",
                    app / "mynotes-desktop.exe")
    resources = json.loads((shell / "tauri.conf.json").read_text(encoding="utf-8"))["bundle"]["resources"]
    for original, name in resources.items():
        (app / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(shell / original, app / name)


def prune(runtime: Path) -> None:
    for pattern in NOT_NEEDED:
        found = list(runtime.glob(pattern))
        if not found:
            raise FileNotFoundError(f"Nothing to leave out at {pattern}: look at what replaced it")
        for path in found:
            shutil.rmtree(path) if path.is_dir() else path.unlink()


def stage_runtime(build: Path, stage: Path, version: str, pyav: Path) -> None:
    distributions = build / "python"
    env = dict(os.environ, UV_PYTHON_INSTALL_DIR=str(distributions))
    env.pop("VIRTUAL_ENV", None)
    run("uv", "python", "install", "--no-bin", PYTHON_VERSION, env=env)
    managed = Path(subprocess.check_output(
        ["uv", "python", "find", "--no-project", "--system", "--managed-python", PYTHON_VERSION],
        cwd=build, env=env, text=True,
    ).strip()).resolve()
    if not managed.is_relative_to(distributions.resolve()):
        raise RuntimeError("uv did not select the standalone managed Python distribution")
    runtime = stage / "runtime"
    shutil.copytree(managed.parent, runtime)
    python = runtime / "python.exe"
    run(python, "-I", "-c",
        "import struct, sys; assert sys.platform == 'win32' and struct.calcsize('P') == 8")
    requirements = build / "requirements.txt"
    # Not PyAV: the wheel on PyPI carries x264 and x265 (see stage_pyav).
    run("uv", "export", "--locked", "--no-dev", "--no-emit-project", "--no-emit-package", "av", "--output-file", requirements)
    run("uv", "build", "--wheel", "--out-dir", build / "wheel")
    wheel, = (build / "wheel").glob("mynotes-*.whl")
    lib = runtime / "Lib" / "site-packages"
    run("uv", "pip", "install", "--python", python, "--target", lib,
        "--require-hashes", "--no-deps", "-r", requirements)
    stage_pyav(python, lib, pyav)
    run("uv", "pip", "install", "--python", python, "--target", lib, "--no-deps", wheel)
    prune(runtime)
    publish(ROOT / "windows/launcher/MyNotes.Cli.csproj", build / "launcher", f"-p:Version={version}")
    shutil.copyfile(build / "launcher/mynotes.exe", runtime / "mynotes.exe")
    # Smoke test using the copied runtime, not the development venv.
    run(python, "-I", "-c", "import av, docx, icalendar, lxml.etree, openpyxl, PIL.Image, pptx, pypdfium2, recurring_ical_events, sherpa_onnx, sqlite3, ssl")
    run(runtime / "mynotes.exe", "--version")
    run(runtime / "mynotes.exe", "init", "--workspace", build / "workspace")


def verify_input(path: Path, digest: str) -> None:
    with path.open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
            raise ValueError(f"{path.name} checksum mismatch")


def stage_whisper(stage: Path, archive: Path, license_file: Path) -> None:
    verify_input(archive, WHISPER_ARCHIVE_SHA256)
    verify_input(license_file, WHISPER_LICENSE_SHA256)
    destination = stage / "speech" / "whisper"
    destination.mkdir(parents=True)
    with ZipFile(archive) as package:
        for member in package.namelist():
            name = Path(member).name
            if name in {"whisper-cli.exe", "whisper.dll", "ggml.dll", "ggml-base.dll"} or (
                    name.startswith("ggml-cpu-") and name.endswith(".dll")):
                with package.open(member) as source, (destination / name).open("xb") as target:
                    shutil.copyfileobj(source, target)
    shutil.copyfile(license_file, destination / "LICENSE.txt")
    # The C++ runtime of Microsoft: many computers have it from another program, a new one does not.
    native_libraries.carry_runtime(destination)
    run(destination / "whisper-cli.exe", "--help")


def stage_diarization(stage: Path, segmentation: Path, embedding: Path, embedding_license: Path) -> None:
    verify_input(segmentation, SEGMENTATION_ARCHIVE_SHA256)
    verify_input(embedding, EMBEDDING_SHA256)
    verify_input(embedding_license, EMBEDDING_LICENSE_SHA256)
    destination = stage / "speech" / "diarization"
    destination.mkdir(parents=True)
    with tarfile.open(segmentation, "r:bz2") as package:
        for source_name, target_name in (("model.onnx", "segmentation.onnx"), ("LICENSE", "SEGMENTATION-LICENSE.txt")):
            item = package.getmember(f"sherpa-onnx-pyannote-segmentation-3-0/{source_name}")
            if not item.isfile():
                raise ValueError(f"Missing regular file in segmentation archive: {source_name}")
            with package.extractfile(item) as source, (destination / target_name).open("xb") as target:
                shutil.copyfileobj(source, target)
    shutil.copyfile(embedding, destination / "embedding.onnx")
    shutil.copyfile(embedding_license, destination / "EMBEDDING-LICENSE.txt")


def stage_pyav(python: Path, lib: Path, wheel: Path) -> None:
    """The PyAV of build_pyav.py, of the version that uv.lock gives to the other systems."""
    verify_input(wheel, wheel.with_name(wheel.name + ".sha256").read_text(encoding="utf-8").split()[0])
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    locked = next(row["version"] for row in lock["package"] if row["name"] == "av")
    if wheel.name.split("-")[1] != locked:
        raise ValueError(f"{wheel.name} is not the PyAV {locked} of uv.lock: update windows/setup/pyav.json")
    run("uv", "pip", "install", "--python", python, "--target", lib, "--no-deps", wheel)


# The libraries that make FFmpeg GPL (EXTERNAL_LIBRARY_GPL_LIST in its configure, and its own postproc), espeak-ng, which
# sherpa-onnx had before 2.0, and Poppler.
GPL_LIBRARIES = re.compile(
    r"x26[45]|xvid|xavs|davs2|vidstab|rubberband|frei0r|avisynth|dvdread|dvdnav|libcdio|postproc|espeak|poppler|xpdf", re.IGNORECASE)


def refuse_gpl(stage: Path) -> None:
    """Nothing in the installer is linked with a GPL library: stop if one comes back, for example with a new PyAV."""
    found = [path.relative_to(stage).as_posix() for path in stage.rglob("*") if GPL_LIBRARIES.search(path.name)]
    if found:
        raise RuntimeError(f"GPL libraries in the installer: {', '.join(sorted(found))}")
    # A library can also be inside another one: FFmpeg says how it was built.
    run(stage / "runtime/python.exe", "-I", "-c",
        "from av._core import library_meta as built; "
        "assert {row['license'] for row in built.values()} == {'LGPL version 2.1 or later'}, built; "
        "assert not any(flag in row['configuration'] for row in built.values() for flag in ('--enable-gpl', '--enable-lib')), built")


def compile_installer(iscc: Path, stage: Path, pictures: Path, output: Path, version: str) -> None:
    import wizard  # It draws with Pillow, which only this step needs.
    wizard.make(pictures)
    size = sum(path.stat().st_size for path in stage.rglob("*") if path.is_file())
    run(iscc, "--quiet-progress", f"/DStageDir={stage}", f"/DWizardFolder={pictures}", f"/DInstalledMB={max(1, round(size / 50e6)) * 50}",
        f"/DOutputFolder={output}", f"/DMyNotesVersion={version}", ROOT / "windows/setup/MyNotes.iss", timeout=720)


def build_candidate(args: argparse.Namespace) -> Path:
    output = args.output.resolve()
    iscc = args.iscc.resolve()
    if platform.system() != "Windows" or platform.machine().upper() != "AMD64" or struct.calcsize("P") != 8:
        raise RuntimeError("The Windows installer must be built on an x64 Windows runner")
    if not iscc.is_file():
        raise FileNotFoundError("Pass the pinned Inno Setup compiler with --iscc")
    output.mkdir(parents=True, exist_ok=True)
    version = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]["version"]
    with tempfile.TemporaryDirectory(prefix="mynotes-windows-") as temporary:
        build = Path(temporary)
        stage = build / "stage"
        stage.mkdir()
        print("Building the MyNotes app and the Capture worker.", flush=True)
        stage_app(stage)
        publish(ROOT / "windows/capture/MyNotes.Capture.csproj", stage / "capture", f"-p:Version={version}")
        print("Staging standalone Python and locked dependencies.", flush=True)
        stage_runtime(build, stage, version, args.pyav_wheel)
        print("Checking the bundled speech applications.", flush=True)
        stage_whisper(stage, args.whisper_zip, args.whisper_license)
        stage_diarization(stage, args.segmentation_tar, args.embedding_model, args.embedding_license)
        for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
            shutil.copyfile(ROOT / name, stage / name)
        # GPL-2.0 is only for the source archive of the releases that had x264 and x265 (see third_party_sources.py).
        shutil.copytree(ROOT / "licenses", stage / "licenses", ignore=shutil.ignore_patterns("GPL-2.0.txt"), dirs_exist_ok=True)
        refuse_gpl(stage)
        native_libraries.refuse_missing(stage)
        compile_installer(iscc, stage, build / "wizard", output, version)
    installer = output / "MyNotes-Setup-x64-internal.exe"
    with installer.open("rb") as source:
        digest = hashlib.file_digest(source, "sha256").hexdigest()
    installer.with_suffix(".exe.sha256").write_text(f"{digest}  {installer.name}\n", encoding="utf-8")
    return installer


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iscc", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--whisper-zip", type=Path, required=True)
    parser.add_argument("--whisper-license", type=Path, required=True)
    parser.add_argument("--segmentation-tar", type=Path, required=True)
    parser.add_argument("--embedding-model", type=Path, required=True)
    parser.add_argument("--embedding-license", type=Path, required=True)
    parser.add_argument("--pyav-wheel", type=Path, required=True)
    args = parser.parse_args()
    print(build_candidate(args))


if __name__ == "__main__":
    main()
