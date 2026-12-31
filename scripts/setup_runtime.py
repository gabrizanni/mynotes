#!/usr/bin/env python3
"""Resumable, verified setup, runnable with only a private stdlib Python."""
from __future__ import annotations

import argparse
import errno
import fcntl
import hashlib
import http.client
import io
import json
import os
import re
import shutil
import signal
import ssl
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path


# Pauses between the tries of one download: a Wi-Fi that drops or a Mac that wakes up must not stop the whole setup.
RETRY_PAUSES = (2, 5, 15, 30)
NETWORK_ERRNOS = frozenset({errno.ENETDOWN, errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ECONNRESET, errno.ECONNABORTED, errno.ETIMEDOUT})
# Under this speed, after 15 seconds, the next server of the list is asked for the rest of the file.
SLOW_BYTES_PER_SECOND = 256 * 1024


class SetupError(RuntimeError):
    pass


class IncompleteDownload(SetupError):
    """The server closed before the end of the file."""


class SlowMirrorError(SetupError):
    pass


class LauncherError(SetupError):
    """The `mynotes` command cannot be put where it goes."""


class WordRendererError(SetupError):
    """Linux where neither the system's LibreOffice nor the one of MyNotes can start."""


def atomic_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w") as output:
            json.dump(data, output, indent=2)
            output.write("\n")
        os.replace(temporary, path)
    finally:
        Path(temporary).unlink(missing_ok=True)


def digest(path: Path) -> str:
    result = hashlib.sha256()
    with path.open("rb") as source:
        while block := source.read(1024 * 1024):
            result.update(block)
    return result.hexdigest()


def safe_relative(root: Path, value: str) -> Path:
    relative = Path(value)
    path = (root / relative).resolve()
    if relative.is_absolute() or not path.is_relative_to(root.resolve()) or relative == Path("."):
        raise SetupError(f"Unsafe component path: {value}")
    return path


def validate_file_spec(spec: dict) -> None:
    if not isinstance(spec.get("url"), str) or not spec["url"].startswith("https://"):
        raise SetupError("Components require HTTPS URLs")
    if not re.fullmatch(r"[0-9a-f]{64}", spec.get("sha256", "")):
        raise SetupError("Components require a pinned SHA-256 checksum")
    mirrors = spec.get("mirrors", [])
    if not isinstance(mirrors, list) or len(mirrors) > 3 or any(not isinstance(url, str) or not url.startswith("https://") for url in mirrors):
        raise SetupError("Component mirrors require at most three HTTPS URLs")
    if type(spec.get("size_bytes")) is not int or spec["size_bytes"] <= 0:
        raise SetupError("Components require a positive download size")


def is_network_error(error: BaseException) -> bool:
    """Worth another try: the connection, not the file, the disk or a server that says there is nothing there."""
    if isinstance(error, urllib.error.HTTPError):
        return error.code >= 500 or error.code in (408, 429)
    return (isinstance(error, (urllib.error.URLError, http.client.HTTPException, TimeoutError, ConnectionError, ssl.SSLError, IncompleteDownload))
            or getattr(error, "errno", None) in NETWORK_ERRNOS)


def fetch_from(urls: list, spec: dict, partial: Path, progress=None) -> None:
    """The rest of the file, from the first server of the list that gives it."""
    for index, url in enumerate(urls):
        offset = partial.stat().st_size if partial.exists() else 0
        headers = {"User-Agent": "MyNotes-Setup/1"}
        if offset:
            headers["Range"] = f"bytes={offset}-"
        request = urllib.request.Request(url, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                if not response.geturl().startswith("https://"):
                    raise SetupError("Component download redirected outside HTTPS")
                status = response.status
                if offset and status == 206:
                    content_range = response.headers.get("Content-Range", "")
                    if not content_range.startswith(f"bytes {offset}-") or not content_range.endswith(f"/{spec['size_bytes']}"):
                        raise SetupError("Download resume returned an unexpected byte range")
                elif status == 200:
                    offset = 0
                else:
                    raise SetupError(f"Unexpected download response: {status}")
                available = shutil.disk_usage(partial.parent).free
                if available < spec["size_bytes"] - offset + 256 * 1024 * 1024:
                    raise SetupError("Not enough free space; free disk space and retry setup")
                began, received = time.monotonic(), 0
                read = getattr(response, "read1", response.read)
                with partial.open("ab" if offset else "wb") as output:
                    while block := read(64 * 1024):
                        if output.tell() + len(block) > spec["size_bytes"]:
                            raise SetupError("Download is larger than the pinned artifact")
                        output.write(block)
                        received += len(block)
                        if progress:
                            progress(output.tell(), spec["size_bytes"])
                        elapsed = time.monotonic() - began
                        if index + 1 < len(urls) and output.tell() < spec["size_bytes"] and elapsed >= 15 and received / elapsed < SLOW_BYTES_PER_SECOND:
                            raise SlowMirrorError("Download server is slow; resume from the next pinned server")
            if partial.stat().st_size < spec["size_bytes"]:
                raise IncompleteDownload("Download interrupted; retry to resume")
            return
        except (OSError, urllib.error.URLError, http.client.HTTPException, SlowMirrorError, IncompleteDownload):
            if index + 1 == len(urls):
                raise
            # A different server must prove its exact Range; final SHA is mandatory.
            continue


def download(spec: dict, destination: Path, progress=None, retrying=None) -> Path:
    """Resume bytes only when the server proves the requested range is exact."""
    validate_file_spec(spec)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_file() and destination.stat().st_size == spec["size_bytes"] and digest(destination) == spec["sha256"]:
        return destination
    partial = destination.with_name(destination.name + ".part")
    identity = partial.with_name(partial.name + ".json")
    expected = {key: spec[key] for key in ("url", "sha256", "size_bytes")}
    try:
        same = json.loads(identity.read_text()) == expected
    except (OSError, ValueError):
        same = False
    if not same or (partial.exists() and partial.stat().st_size > spec["size_bytes"]):
        partial.unlink(missing_ok=True)
    atomic_json(identity, expected)
    offset = partial.stat().st_size if partial.exists() else 0
    if offset == spec["size_bytes"]:
        if digest(partial) == spec["sha256"]:
            os.replace(partial, destination)
            identity.unlink(missing_ok=True)
            return destination
        partial.unlink()
        offset = 0
    # The official address first: it sends each student to a server near them. The others are there in case it fails.
    urls = list(dict.fromkeys([spec["url"], *spec.get("mirrors", [])]))
    for pause in (*RETRY_PAUSES, None):
        try:
            fetch_from(urls, spec, partial, progress)
            break
        except (OSError, http.client.HTTPException, IncompleteDownload) as error:
            if pause is None or not is_network_error(error):
                raise
            print(f"Download stopped, another try in {pause} s: {error}", file=sys.stderr, flush=True)
            if retrying:
                retrying(partial.stat().st_size if partial.exists() else 0)
            time.sleep(pause)
    if digest(partial) != spec["sha256"]:
        partial.unlink(missing_ok=True)
        raise SetupError("Component checksum failed; retry to download a clean copy")
    os.replace(partial, destination)
    identity.unlink(missing_ok=True)
    return destination


class Downloads:
    """How far all the downloads of this setup are together: the app shows one total, not one for each file."""
    def __init__(self, emit, total: int):
        self.emit, self.total, self.done = emit, total, 0

    def __call__(self, stage: str, message: str, completed: int = 0, total: int = 1, **extra):
        current = extra.get("downloaded_bytes", 0) if extra.get("phase") in ("download", "retry") else 0
        self.emit(stage, message, completed, total, **extra, overall_done=min(self.done + current, self.total), overall_total=self.total)


def component_size(component: dict) -> int:
    return component.get("size_bytes") or sum(spec.get("size_bytes", 0) for spec in component.get("files", []))


def component_download(spec: dict, destination: Path, emit, component: str, label: str) -> Path:
    started_at = time.time()
    last_emit = float("-inf")
    last_data_at = started_at
    cached = destination.is_file() and destination.stat().st_size == spec["size_bytes"]
    partial = destination.with_name(destination.name + ".part")
    have = partial.stat().st_size if not cached and partial.is_file() else 0  # A resumed file: the total does not go back.
    emit("components", f"Checking {label}" if cached else f"Connecting to download {label}", 0, spec["size_bytes"],
         component=component, phase="verify" if cached else "download", downloaded_bytes=have,
         total_bytes=spec["size_bytes"], started_at=started_at, last_data_at=None)
    def update(complete: int, total: int):
        nonlocal last_emit, last_data_at
        now = time.monotonic()
        if now - last_emit < 0.5 and complete != total:
            return
        last_emit, last_data_at = now, time.time()
        emit("components", f"Downloading {label}: {complete // 1048576}/{total // 1048576} MiB", complete, total,
             component=component, phase="download", downloaded_bytes=complete, total_bytes=total,
             started_at=started_at, last_data_at=last_data_at)
    def retrying(have: int):
        # `last_data_at` stays the old one: the app says that it waits for the network only when it does.
        emit("components", f"Retrying the download of {label}", have, spec["size_bytes"], component=component,
             phase="retry", downloaded_bytes=have, total_bytes=spec["size_bytes"], started_at=started_at, last_data_at=last_data_at)
    result = download(spec, destination, update, retrying)
    if isinstance(emit, Downloads):
        emit.done += spec["size_bytes"]
    emit("components", f"Verified {label}", spec["size_bytes"], spec["size_bytes"], component=component, phase="verify")
    return result


def install_dmg(archive: Path, target: Path, app_name: str) -> Path:
    """Install a verified application privately, always unmounting its image."""
    if Path(app_name).name != app_name or not app_name.endswith(".app"):
        raise SetupError("Invalid component application name")
    target.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="mynotes-mount-") as mount:
        mounted = False
        try:
            subprocess.run(["hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, str(archive)], check=True, capture_output=True, text=True)
            mounted = True
            app = Path(mount) / app_name
            if not app.is_dir():
                raise SetupError(f"Download does not contain {app_name}")
            subprocess.run(["ditto", str(app), str(target / app_name)], check=True)
        finally:
            if mounted:
                subprocess.run(["hdiutil", "detach", mount], check=False, capture_output=True)
    return target / app_name


def ensure_shell_path(home: Path, prefix: Path) -> None:
    """Replace exactly one marked block and preserve all unrelated shell text."""
    path = home / ".zshrc"
    # Preserve a user-managed symlink (for example dotfiles) and edit its target.
    if path.is_symlink():
        path = path.resolve()
    # Bytes that are not UTF-8 are the student's too: they come back as they were.
    text = {"encoding": "utf-8", "errors": "surrogateescape"}
    previous = path.read_text(**text) if path.exists() else ""
    begin, end = "# >>> MyNotes managed PATH >>>", "# <<< MyNotes managed PATH <<<"
    if previous.count(begin) != previous.count(end) or previous.count(begin) > 1 or (begin in previous and previous.index(end) < previous.index(begin)):
        raise SetupError("Ambiguous MyNotes PATH block; preserve .zshrc and repair it before retry")
    escaped = str(prefix / "bin").replace("'", "'\"'\"'")
    block = f"{begin}\nexport PATH='{escaped}':\"$PATH\"\n{end}"
    if begin in previous:
        start, stop = previous.index(begin), previous.index(end) + len(end)
        content = previous[:start] + block + previous[stop:]
    else:
        content = previous.rstrip("\n") + ("\n\n" if previous else "") + block + "\n"
    if content != previous:
        fd, name = tempfile.mkstemp(dir=path.parent, prefix=".mynotes-zshrc-")
        try:
            with os.fdopen(fd, "w", **text) as output:
                output.write(content)
            if path.exists():
                os.chmod(name, path.stat().st_mode & 0o777)
            os.replace(name, path)
        finally:
            Path(name).unlink(missing_ok=True)


def release_from_quarantine(folder: Path) -> None:
    """Mac: a copy keeps the mark "downloaded from the internet", and macOS then stops the program although the student
    opened MyNotes. Only for copies of files of the package, which passed its integrity check."""
    if sys.platform == "darwin":
        subprocess.run(["/usr/bin/xattr", "-dr", "com.apple.quarantine", str(folder)], check=False, capture_output=True)


def check_engine(executable: Path) -> None:
    """A moment now instead of a failure at the end: does macOS let the speech engine run?"""
    if sys.platform != "darwin":
        return
    try:
        stopped = subprocess.run([str(executable), "--version"], capture_output=True, stdin=subprocess.DEVNULL, timeout=120).returncode < 0
    except (OSError, subprocess.TimeoutExpired) as error:
        raise SetupError(f"macOS stopped the speech engine: {error}") from error
    if stopped:
        raise SetupError("macOS stopped the speech engine")


def install_engine(root: Path, manifest: dict, home: Path) -> str:
    source = root / "bin"
    if not (source / "argmax-cli").is_file():
        raise SetupError("Release is missing its precompiled speech engine")
    engine_version = manifest.get("argmax_version", "bundled")
    if not re.fullmatch(r"[a-zA-Z0-9._-]+", engine_version):
        raise SetupError("Unsafe speech engine version")
    # Different release builds of an upstream tag remain immutable for rollback.
    signature = hashlib.sha256()
    for item in sorted(source.rglob("*")):
        if item.is_file():
            signature.update(str(item.relative_to(source)).encode())
            signature.update(digest(item).encode())
    binary_root = home / "tools" / "argmax" / f"{engine_version}-{signature.hexdigest()[:16]}"
    shutil.copytree(source, binary_root, dirs_exist_ok=True)
    (binary_root / "argmax-cli").chmod(0o755)
    release_from_quarantine(binary_root)
    check_engine(binary_root / "argmax-cli")
    return str(binary_root / "argmax-cli")


def install_components(root: Path, manifest: dict, home: Path, emit) -> dict:
    tools = {"schema_version": 1, "argmax": install_engine(root, manifest, home)}
    emit = Downloads(emit, sum(component_size(component) for component in manifest["components"]))
    for number, component in enumerate(manifest["components"], start=1):
        component_id, version = component["id"], component["version"]
        if not re.fullmatch(r"[a-z0-9-]+", component_id) or not re.fullmatch(r"[a-zA-Z0-9._-]+", version):
            raise SetupError("Unsafe component identifier or version")
        destination = home / "tools" / component_id / version
        emit("components", f"Preparing {component_id} {version}", number, len(manifest["components"]), component=component_id, phase="prepare")
        if component.get("format") == "dmg":
            archive = component_download(component, home / "downloads" / f"{component_id}-{version}.dmg", emit, component_id, "LibreOffice")
            receipt = destination / ".component.json"
            app = destination / component["app_name"]
            executable = safe_relative(app, component["executable"])
            try:
                installed_digest = json.loads(receipt.read_text()).get("sha256")
                if installed_digest and installed_digest != component["sha256"]:
                    raise SetupError("A completed component already exists with a different artifact for this version; preserve it and use a newer component version.")
                complete = installed_digest == component["sha256"] and executable.is_file()
            except (OSError, ValueError):
                complete = False
            if not complete:
                emit("components", "Preparing the Word renderer", component=component_id, phase="prepare")
                install_dmg(archive, destination, component["app_name"])
                if not executable.is_file():
                    raise SetupError("Component application has no expected executable")
                atomic_json(receipt, {"sha256": component["sha256"]})
            tools["soffice"] = str(executable)
        elif "files" in component:
            destination.mkdir(parents=True, exist_ok=True)
            with (destination / '.asr-model-preparation.lock').open('a+') as model_lease:
                fcntl.flock(model_lease, fcntl.LOCK_EX)
                for file_number, spec in enumerate(component["files"], start=1):
                    emit("components", f"Checking model file {file_number}/{len(component["files"])}: {spec["path"]}", file_number, len(component["files"]), component=component_id, phase="verify")
                    component_download(spec, safe_relative(destination, spec["path"]), emit, component_id, f"speech model file {file_number}/{len(component["files"])}")
            tools["model_cache"] = str(destination)
        else:
            raise SetupError("Unknown component format")
    return tools


LINUX_PLATFORM = "linux-x86_64"
LAUNCHER_MARKER = "# MyNotes managed launcher"


def default_home() -> Path:
    if sys.platform.startswith("linux"):
        # Same default as mynotes.platform_paths; this script runs before MyNotes is installed.
        return Path.home() / ".local/share/mynotes"
    return Path.home() / "Library/Application Support/MyNotes"


def system_word_renderer() -> str | None:
    """The LibreOffice that this computer has, as mynotes.office.find_soffice looks for it."""
    places = (os.environ.get("MYNOTES_SOFFICE"), shutil.which("soffice"), shutil.which("libreoffice"))
    return next((place for place in places if place and Path(place).is_file()), None)


def deb_files(package: bytes):
    """The files of a Debian package under /opt, with their mode. An `ar` archive: 60 bytes of header for each member."""
    if not package.startswith(b"!<arch>\n"):
        raise SetupError("A package of LibreOffice is not readable")
    at = 8
    while at + 60 <= len(package):
        name, size = package[at:at + 16].decode("ascii", "replace").strip(), int(package[at + 48:at + 58])
        if name.startswith("data.tar"):
            with tarfile.open(fileobj=io.BytesIO(package[at + 60:at + 60 + size])) as files:
                for member in files:
                    path = member.name.removeprefix("./")
                    if member.isfile() and path.startswith("opt/"):
                        yield path, member.mode, files.extractfile(member)
        at += 60 + size + size % 2


def install_linux_office(component: dict, home: Path, emit) -> str:
    """LibreOffice for a computer without one, as on the Mac: its official packages, unpacked in the folder of MyNotes.
    The system stays as it is, so nobody asks for a password."""
    component_id, version = component["id"], component["version"]
    destination = home / "tools" / component_id / version
    executable, receipt = safe_relative(destination, component["executable"]), destination / ".component.json"
    try:
        complete = json.loads(receipt.read_text()).get("sha256") == component["sha256"] and executable.is_file()
    except (OSError, ValueError, AttributeError):
        complete = False
    if complete and isinstance(emit, Downloads):
        emit.done += component["size_bytes"]  # Already here: it counts as done.
    if not complete:
        archive = component_download(component, home / "downloads" / f"{component_id}-{version}.tar.gz", emit, component_id, "LibreOffice")
        emit("components", "Preparing the Word renderer", component=component_id, phase="prepare")
        shutil.rmtree(destination, ignore_errors=True)  # Half made by an interruption: the receipt comes last.
        destination.mkdir(parents=True)
        if shutil.disk_usage(destination).free < component["unpacked_bytes"]:
            raise SetupError("Not enough free space; free disk space and retry setup")
        with tarfile.open(archive) as packages:
            for package in packages:
                if package.isfile() and package.name.endswith(".deb"):
                    for name, mode, content in deb_files(packages.extractfile(package).read()):
                        target = safe_relative(destination, name)
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with target.open("wb") as output:
                            shutil.copyfileobj(content, output)
                        target.chmod(0o755 if mode & 0o100 else 0o644)
        if not executable.is_file():
            raise SetupError("Component application has no expected executable")
        atomic_json(receipt, {"sha256": component["sha256"]})
        archive.unlink(missing_ok=True)
    try:
        started = subprocess.run([str(executable), "--version"], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=120)
        why = (started.stderr or "").strip() if started.returncode else None
    except (OSError, subprocess.TimeoutExpired) as error:
        why = str(error)
    if why is not None:  # A library that every desktop has, and this computer does not: its own LibreOffice brings it.
        print(f"LibreOffice does not start: {why}", file=sys.stderr, flush=True)
        raise WordRendererError(component["install_hint"])
    return str(executable)


def install_linux_components(root: Path, manifest: dict, home: Path, emit) -> dict:
    """Linux payloads use the LibreOffice of the system, or else their own, and a pinned, prebuilt whisper-cli."""
    tools = {"schema_version": 1}
    system_office = system_word_renderer()
    emit = Downloads(emit, sum(component_size(component) for component in manifest["components"]
                               if not (component.get("format") == "debs" and system_office)))
    for number, component in enumerate(manifest["components"], start=1):
        component_id = component["id"]
        if not re.fullmatch(r"[a-z0-9-]+", component_id):
            raise SetupError("Unsafe component identifier or version")
        emit("components", f"Preparing {component_id}", number, len(manifest["components"]), component=component_id, phase="prepare")
        if component.get("format") == "debs":
            if not system_office:
                tools["soffice"] = install_linux_office(component, home, emit)
            continue  # The system's is resolved with mynotes.office.find_soffice once the runtime exists.
        if component.get("format") != "speech-models" or "files" not in component:
            raise SetupError("Unknown component format")
        # The same folder that `mynotes install-speech-model` and doctor use.
        destination = home / "speech-models"
        destination.mkdir(parents=True, exist_ok=True)
        with (destination / ".asr-model-preparation.lock").open("a+") as model_lease:
            fcntl.flock(model_lease, fcntl.LOCK_EX)
            for file_number, spec in enumerate(component["files"], start=1):
                component_download(spec, safe_relative(destination, spec["path"]), emit, component_id,
                                   f"speech model file {file_number}/{len(component['files'])}")
    source = root / "bin" / "whisper-cli"
    if not source.is_file():
        raise SetupError("Release is missing its precompiled speech engine")
    engine_version = manifest.get("whispercpp_version", "bundled")
    if not re.fullmatch(r"[a-zA-Z0-9._-]+", engine_version):
        raise SetupError("Unsafe speech engine version")
    # Different release builds of an upstream tag remain immutable for rollback.
    binary_root = home / "tools" / "whispercpp" / f"{engine_version}-{digest(source)[:16]}"
    binary_root.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, binary_root / "whisper-cli")
    (binary_root / "whisper-cli").chmod(0o755)
    tools["whispercpp"] = str(binary_root / "whisper-cli")
    return tools


def write_posix_launcher(launcher: Path, app_home: Path, home: Path, *, check: bool = False) -> None:
    """A POSIX sh launcher with the same contract as the macOS zsh one."""
    import shlex
    if launcher.exists() or launcher.is_symlink():
        try:
            managed = LAUNCHER_MARKER in launcher.read_text()
        except (OSError, UnicodeError):
            managed = False
        if not managed:
            raise LauncherError(f"Refusing to overwrite a launcher not created by MyNotes: {launcher}")
    if check:
        folder = next(folder for folder in launcher.parents if folder.exists())
        if not folder.is_dir() or not os.access(folder, os.W_OK):
            raise LauncherError(f"The folder of the mynotes command cannot be written: {folder}")
        return
    python = shlex.quote(str(app_home / "current/venv/bin/python"))
    command = shlex.quote(str(app_home / "current/venv/bin/mynotes"))
    read_workspace = shlex.quote('import json,os;print(json.load(open(os.path.join(os.environ["MYNOTES_HOME"],"setup.json")))["workspace"])')
    content = ("#!/bin/sh\n" + LAUNCHER_MARKER + "\n"
               + 'if [ -z "${MYNOTES_HOME:-}" ]; then MYNOTES_HOME=' + shlex.quote(str(home)) + "; export MYNOTES_HOME; fi\n"
               + 'if [ -z "${MYNOTES_WORKSPACE:-}" ] && [ -f "$MYNOTES_HOME/setup.json" ]; then\n'
               + "  MYNOTES_WORKSPACE=\"$(" + python + " -c " + read_workspace + ")\"; export MYNOTES_WORKSPACE\nfi\n"
               + "exec " + command + ' "$@"\n')
    launcher.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(dir=launcher.parent, prefix=".mynotes-launcher-")
    try:
        with os.fdopen(fd, "w") as output:
            output.write(content)
        os.chmod(temporary, 0o755)
        os.replace(temporary, launcher)
    finally:
        Path(temporary).unlink(missing_ok=True)


def select_version(app_home: Path, version_dir: Path) -> None:
    """Point app/current at a version with one atomic rename."""
    pointer = app_home / f".current-{os.getpid()}"
    pointer.unlink(missing_ok=True)
    pointer.symlink_to(version_dir)
    os.replace(pointer, app_home / "current")


def install_linux_application(root: Path, version_dir: Path, wheel: Path, environment: dict) -> None:
    """uv venv plus hash-checked locked wheels; no zsh or shell profile edits."""
    uv = root / "bin/uv" if (root / "bin/uv").is_file() else shutil.which("uv")
    if not uv:
        raise SetupError("uv is required. Use the Linux release payload, which bundles a pinned uv.")
    cache = Path(os.environ.get("UV_CACHE_DIR", str(Path.home() / ".cache/mynotes/uv")))
    uv_env = dict(environment, UV_CACHE_DIR=str(cache))
    if version_dir.exists():
        raise SetupError(f"Version directory already exists; preserving it: {version_dir}")
    requirements = version_dir / "requirements-runtime.txt"
    python = version_dir / "venv/bin/python"
    version_dir.mkdir(parents=True)
    try:
        for command in (
            [str(uv), "export", "--project", str(root), "--quiet", "--locked", "--no-dev", "--no-emit-project", "--output-file", str(requirements)],
            [str(uv), "venv", "--quiet", "--python", environment.get("MYNOTES_PYTHON", sys.executable), str(version_dir / "venv")],
            [str(uv), "pip", "install", "--quiet", "--python", str(python), "--require-hashes", "--no-deps", "-r", str(requirements)],
            [str(uv), "pip", "install", "--quiet", "--python", str(python), "--no-deps", str(wheel)],
        ):
            subprocess.run(command, env=uv_env, check=True)
        # The receipt comes last: only a complete version is reused on retry.
        atomic_json(version_dir / "installation.json", {"schema_version": 1, "wheel_sha256": digest(wheel)})
    except BaseException:
        shutil.rmtree(version_dir, ignore_errors=True)
        raise


def linux_word_renderer(executable: Path, manifest: dict, environment: dict) -> str:
    probe = subprocess.run([str(executable), "-c", "from mynotes.office import find_soffice; print(find_soffice() or '')"],
                           env=environment, check=True, capture_output=True, text=True)
    soffice = (probe.stdout or "").strip()
    if not soffice:
        hint = next((c.get("install_hint") for c in manifest["components"] if c["id"] == "libreoffice"), None)
        raise WordRendererError(hint or "Install LibreOffice Writer, then retry setup.")
    return soffice


# What capture_install_guard.py answers when a recording must not be stopped.
RECORDER_BUSY = 75
PROVIDERS = ("codex", "agy", "claude")


# What uv writes when it cannot go on: its exit code says nothing.
NO_SPACE = ("free disk space", "No space left on device", "Disk quota exceeded")
NO_NETWORK = ("Download interrupted", "error sending request", "Failed to fetch", "Failed to download", "dns error")
NO_ACCESS = ("Permission denied", "Read-only file system")


def failure_code(error: BaseException) -> str:
    """Why setup stopped, for the app to say in the student's language. The text is for the log."""
    text = str(error)
    if isinstance(error, LauncherError):
        return "COMMAND_TAKEN"
    if isinstance(error, WordRendererError):
        return "LIBREOFFICE_MISSING"
    if "macOS stopped the speech engine" in text:
        return "ENGINE_BLOCKED"
    if getattr(error, "errno", None) in (errno.ENOSPC, errno.EDQUOT) or any(words in text for words in NO_SPACE):
        return "DISK_FULL"
    if isinstance(error, PermissionError) or getattr(error, "errno", None) == errno.EROFS:
        return "NO_PERMISSION"
    if (isinstance(error, (urllib.error.URLError, http.client.HTTPException, TimeoutError, ConnectionError, ssl.SSLError))
            or getattr(error, "errno", None) in NETWORK_ERRNOS) or any(words in text for words in NO_NETWORK):
        return "OFFLINE"
    if any(words in text for words in NO_ACCESS):
        return "NO_PERMISSION"
    if "integrity check failed" in text or "checksum failed" in text:
        return "DAMAGED"
    if isinstance(error, KeyboardInterrupt) or "Setup interrupted" in text:
        return "INTERRUPTED"
    return "OTHER"


def saved_setup(home: Path) -> dict:
    """The folder and the agent of before. The last progress repeats them: it answers for a setup.json that is spoiled."""
    for name in ("setup.json", "setup-progress.json"):
        try:
            saved = json.loads((home / name).read_text())
        except (OSError, ValueError):
            continue
        if isinstance(saved, dict) and isinstance(saved.get("workspace"), str) and saved["workspace"]:
            return {"workspace": saved["workspace"], "provider": saved.get("provider") if saved.get("provider") in PROVIDERS else None}
    return {}


def setup_lease(home: Path):
    """The one setup that may write here, or None while another one runs."""
    home.mkdir(parents=True, exist_ok=True)
    lease = (home / "setup.lock").open("a+")
    try:
        fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lease.close()
        return None
    return lease


def keep_awake() -> None:
    """A Mac that goes to sleep in the middle of a gigabyte stops it: it stays awake until this setup ends."""
    if sys.platform == "darwin":
        try:
            subprocess.Popen(["/usr/bin/caffeinate", "-i", "-w", str(os.getpid())], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            pass  # The setup does not need it.


def install_mac_application(arguments: list[str], environment: dict) -> None:
    """The release installer; what it writes goes to the log, and says why it stopped."""
    done = subprocess.run(["/bin/zsh", *arguments], env=environment, stderr=subprocess.PIPE, text=True, errors="replace")
    if done.stderr:
        print(done.stderr, end="", file=sys.stderr, flush=True)
    if done.returncode:
        raise SetupError((done.stderr or "").strip() or f"The installer stopped with exit code {done.returncode}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release-root", type=Path, required=True)
    parser.add_argument("--provider", choices=PROVIDERS, help="omit it to update: the saved choices and the workspace stay as they are")
    parser.add_argument("--workspace", type=Path)
    parser.add_argument("--progress-file", type=Path)
    options = parser.parse_args(argv)
    root = options.release_root.resolve()
    home = Path(os.environ.get("MYNOTES_HOME", str(default_home()))).expanduser()
    saved = saved_setup(home)
    # Without a new choice the student's own folder stays: the default would leave the courses behind.
    # On Linux the engine of the app looks in the home itself (`default_workspace_path`): the command must find the same courses.
    default_workspace = home if sys.platform.startswith("linux") else home / "workspace"
    workspace = Path(options.workspace or saved.get("workspace") or default_workspace).expanduser().resolve()
    provider = options.provider or saved.get("provider")
    progress = options.progress_file or home / "setup-progress.json"
    app_home = Path(os.environ.get("MYNOTES_APP_HOME", str(home / "app")))
    previous_current = os.readlink(app_home / "current") if (app_home / "current").is_symlink() else None
    registry_backups = {name: (home / name).read_bytes() if (home / name).is_file() else None for name in ("tools.json", "setup.json")}
    selection_changed = False
    previous_handlers = {}
    preferences_receipt = None
    preferences_recovery = None
    launcher = Path(os.environ.get("MYNOTES_PREFIX", str(Path.home() / ".local"))) / "bin/mynotes"
    previous_launcher = launcher.read_bytes() if launcher.is_file() else None
    def emit(stage: str, message: str, completed: int = 0, total: int = 1, **extra):
        payload = {"stage": stage, "message": message, "completed": completed, "total": total, "provider": provider, "workspace": str(workspace), **extra}
        try:
            atomic_json(progress, payload)
        except OSError:  # Without space or permissions the app must still hear why.
            pass
        print(json.dumps(payload), flush=True)
    def already_running() -> int:
        # Not in the progress file, which is the other setup's.
        print(json.dumps({"stage": "failed", "message": "Setup paused; retry after resolving the problem.", "error": "Another setup is running.", "code": "ALREADY_RUNNING"}), flush=True)
        return 2
    lease = None
    try:
        # Lease wraps components and configuration, not just the wheel switch.
        if os.environ.get("MYNOTES_INSTALL_CAPTURE_GUARD") != "1":
            guarded = subprocess.run([sys.executable, str(root / "scripts/capture_install_guard.py"), sys.executable, str(Path(__file__).resolve()), *(sys.argv[1:] if argv is None else argv)]).returncode
            if guarded == RECORDER_BUSY:
                if (lease := setup_lease(home)) is None:
                    return already_running()
                lease.close()
                emit("failed", "Setup paused; retry after resolving the problem.", error="A lesson is being recorded or saved.", code="RECORDING")
                return 2
            return guarded
        if (lease := setup_lease(home)) is None:
            return already_running()
        keep_awake()
        previous_handlers = {signum: signal.getsignal(signum) for signum in (signal.SIGINT, signal.SIGTERM)}
        def interrupted(_signum, _frame):
            raise SetupError("Setup interrupted; retry to resume downloads and configuration.")
        signal.signal(signal.SIGTERM, interrupted)
        manifest = json.loads((root / "setup-components.json").read_text())
        if manifest.get("schema_version") != 1:
            raise SetupError("Unsupported setup component manifest")
        linux = manifest.get("platform") == LINUX_PLATFORM
        if linux and not sys.platform.startswith("linux"):
            raise SetupError("This release payload is for Linux x86-64")
        # Check all packaged payloads before executing bundled code or copying engines.
        release = json.loads((root / "release-manifest.json").read_text())
        for relative, expected in release["files"].items():
            path = safe_relative(root, relative)
            if not path.is_file() or digest(path) != expected:
                raise SetupError(f"Release integrity check failed: {relative}")
        import tomllib
        version = tomllib.loads((root / "pyproject.toml").read_text())["project"]["version"]
        app_home = Path(os.environ.get("MYNOTES_APP_HOME", str(home / "app")))
        executable = app_home / "current/venv/bin/python"
        version_dir = app_home / "versions" / version
        emit("installation", "Checking MyNotes installation")
        environment = dict(os.environ, MYNOTES_PYTHON=sys.executable, MYNOTES_APP_HOME=str(app_home), PATH=str(root / "bin") + os.pathsep + os.environ.get("PATH", ""))
        # Retry a successful wheel installation without overwriting its version.
        wheels = list((root / "dist").glob("mynotes-*.whl"))
        if len(wheels) != 1:
            raise SetupError("Release must contain exactly one MyNotes wheel")
        if version_dir.exists():
            try:
                receipt = json.loads((version_dir / "installation.json").read_text())
            except (OSError, ValueError):
                receipt = {}
            # The receipt is written last, before the version is selected: without it the folder is half made, and nobody uses it.
            if not receipt:
                emit("installation", "Removing an installation that was interrupted")
                shutil.rmtree(version_dir)
            elif receipt.get("wheel_sha256") != digest(wheels[0]):
                raise SetupError("An existing installation uses a different artifact with this version. Use a newer release; keep the installed version.")
        write_posix_launcher(launcher, app_home, home, check=True)  # Before gigabytes of downloads.
        tools = (install_linux_components if linux else install_components)(root, manifest, home, emit)
        try:
            prior_tools = json.loads(registry_backups["tools.json"] or b"{}")
        except ValueError:
            prior_tools = {}
        if not isinstance(prior_tools, dict):
            prior_tools = {}
        # Optional local engines are user-installed, not part of the bundle.
        # A core runtime update must preserve their verified existing location.
        fluid = prior_tools.get('fluidaudio')
        if isinstance(fluid, str) and Path(fluid).is_file():
            tools['fluidaudio'] = fluid
        emit("installation", "Installing MyNotes and Capture")
        if not linux:
            # Before the new version is selected: the app opens what is selected, also after a power cut.
            selection_changed = True
            atomic_json(home / "tools.json", tools)
        if linux:
            if not (version_dir / "venv/bin/mynotes").is_file():
                install_linux_application(root, version_dir, wheels[0], environment)
            if not executable.is_file() or (app_home / "current").resolve() != version_dir.resolve():
                select_version(app_home, version_dir)
            write_posix_launcher(launcher, app_home, home)
            tools["soffice"] = tools.get("soffice") or linux_word_renderer(executable, manifest, environment)
        elif not (version_dir / "venv/bin/mynotes").is_file():
            install_mac_application([str(root / "scripts/install-mynotes.sh")], environment)
        elif not executable.is_file() or (app_home / "current").resolve() != version_dir.resolve():
            install_mac_application([str(root / "scripts/install-mynotes.sh"), "--rollback", version], environment)
        selection_changed = True
        if all(prior_tools.get(key) == tools.get(key) for key in ("argmax", "soffice", "model_cache")):
            tools["execution_proof"] = prior_tools.get("execution_proof", {})
        atomic_json(home / "tools.json", tools)
        if options.provider or options.workspace or registry_backups["setup.json"] is None:  # An update has nothing to prepare in the student's folder.
            emit("workspace", "Preparing your private workspace")
            prepared = subprocess.run([str(executable), "-c", "from mynotes.onboarding import prepare_setup_preferences; from mynotes.workspace import Workspace; import json,sys; print(json.dumps(prepare_setup_preferences(Workspace.from_value(sys.argv[1]), sys.argv[2])))", str(workspace), options.provider or ""], env=environment, check=True, capture_output=True, text=True)
            if isinstance(prepared.stdout, str) and prepared.stdout.strip():
                preferences_receipt = json.loads(prepared.stdout)
        emit("verification", "Testing local transcription and Word rendering. No AI provider call.")
        if linux:
            sample = safe_relative(root, manifest.get("speech_sample", "samples/jfk.wav"))
            subprocess.run([str(executable), "-c", "from mynotes.onboarding import verify_local_components; from mynotes.workspace import Workspace; from pathlib import Path; import sys; verify_local_components(Workspace.from_value(sys.argv[1]), Path(sys.argv[2]))", str(workspace), str(sample)], env=environment, check=True)
        else:
            subprocess.run([str(executable), "-c", "from mynotes.onboarding import verify_local_components; from mynotes.workspace import Workspace; import sys; verify_local_components(Workspace.from_value(sys.argv[1]))", str(workspace)], env=environment, check=True)
        verified_tools = json.loads((home / "tools.json").read_text())
        atomic_json(version_dir / "managed-tools.json", verified_tools)
        user_home = Path(os.environ.get("MYNOTES_USER_HOME", str(Path.home()))).expanduser()
        user_home.mkdir(parents=True, exist_ok=True)
        if not linux:
            try:
                ensure_shell_path(user_home, Path(os.environ.get("MYNOTES_PREFIX", str(Path.home() / ".local"))))
            except (OSError, SetupError) as error:  # Only for the Terminal: the app does not need it.
                print(f"The mynotes command was not added to the PATH: {error}", file=sys.stderr, flush=True)
        atomic_json(home / "setup.json", {"schema_version": 1, "workspace": str(workspace), "provider": provider, "version": version})
        emit("ready", "Components installed. Recheck your agent and open the chat.", 1, 1)
        return 0
    except (OSError, ValueError, KeyError, SetupError, subprocess.CalledProcessError, urllib.error.URLError, http.client.HTTPException, KeyboardInterrupt) as error:
        # Do not let a second interruption split rollback halfway through.
        for signum in previous_handlers:
            signal.signal(signum, signal.SIG_IGN)
        pointer_changed = (app_home / "current").is_symlink() and os.readlink(app_home / "current") != previous_current
        if selection_changed or pointer_changed:
            if preferences_receipt:
                try:
                    undone = subprocess.run([str(version_dir / "venv/bin/python"), "-c", "from mynotes.onboarding import restore_setup_preferences; from mynotes.workspace import Workspace; import json,sys; print(restore_setup_preferences(Workspace.from_value(sys.argv[1]), json.load(sys.stdin)))", str(workspace)], input=json.dumps(preferences_receipt), env=environment, capture_output=True, text=True, check=True, timeout=30)
                    preferences_recovery = "restored" if undone.stdout.strip() == "True" else "user_edits_preserved"
                except (OSError, subprocess.CalledProcessError, subprocess.TimeoutExpired):
                    preferences_recovery = "preserved_restore_unavailable"
            def restore(path: Path, original: bytes | None) -> None:
                if original is None:
                    path.unlink(missing_ok=True)
                elif path.read_bytes() != original:
                    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.restore-")
                    try:
                        with os.fdopen(descriptor, "wb") as handle:
                            handle.write(original)
                        os.replace(temporary, path)
                    finally:
                        Path(temporary).unlink(missing_ok=True)
            def restore_selection() -> None:
                if previous_current:
                    select_version(app_home, Path(previous_current))
                    return
                (app_home / "current").unlink(missing_ok=True)
                if previous_launcher is None:
                    launcher.unlink(missing_ok=True)
                else:
                    launcher.write_bytes(previous_launcher)
            # Each one by itself, the version first: on a full disk one that cannot be put back must not keep the others.
            for step in (restore_selection, *(lambda name=name, original=original: restore(home / name, original) for name, original in registry_backups.items())):
                try:
                    step()
                except OSError as undo_error:
                    print(f"MyNotes could not undo everything: {undo_error}", file=sys.stderr, flush=True)
        emit("failed", "Setup paused; retry after resolving the problem.", error=str(error) or "Setup interrupted; retry to resume.", code=failure_code(error), preferences_recovery=preferences_recovery)
        return 2
    finally:
        for signum, handler in previous_handlers.items():
            signal.signal(signum, handler)
        if lease is not None:
            lease.close()


if __name__ == "__main__":
    raise SystemExit(main())
