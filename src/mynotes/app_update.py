"""Whether a newer MyNotes has been published, and getting it when the student asks.

`check` reads the public list of releases on GitHub: nothing about the student or the computer goes with the request
beyond what any download shows (the IP address and the name "MyNotes"), and nothing is downloaded by it. `download`
brings the file for this computer and compares it with the checksum that GitHub publishes. `launch` opens that file
and no other: the window never names what gets opened.
"""
from __future__ import annotations

import http.client
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from . import __version__
from .downloads import Published, Tell, fetch, only_one, tell
from .refusals import Refusal
from .utils import file_sha256

REPOSITORY = "gabrizanni/mynotes"
RELEASES = f"https://api.github.com/repos/{REPOSITORY}/releases?per_page=10"
WEB = f"https://github.com/{REPOSITORY}/releases"
TIMEOUT_SECONDS = 10
MAX_BYTES = 2 * 1024 * 1024
# The file that the app downloads and opens by itself. Linux has two packages: there the student picks one on the page.
ENDINGS = {"darwin": ("macOS-arm64.dmg",), "win32": ("Windows-x64.exe", "Windows-x64-trial.exe")}
LINUX = ("Linux-amd64.deb", "Linux-amd64-trial.deb", "Linux-x86_64.AppImage", "Linux-x86_64-trial.AppImage")
TAG = re.compile(r"v(\d{1,4})\.(\d{1,4})\.(\d{1,4})")


def releases_url() -> str:
    """MYNOTES_UPDATE_URL is for the tests: over https, or on this computer."""
    address = os.environ.get("MYNOTES_UPDATE_URL") or RELEASES
    parts = urllib.parse.urlsplit(address)
    if parts.scheme != "https" and not _local(address):
        raise ValueError("MYNOTES_UPDATE_URL must be https")
    return address


def _local(address: str) -> bool:
    parts = urllib.parse.urlsplit(address)
    return parts.scheme == "http" and parts.hostname in {"127.0.0.1", "localhost"}


def _number(version: str) -> tuple[int, int, int]:
    found = re.match(r"(\d+)\.(\d+)\.(\d+)", version)
    return (int(found[1]), int(found[2]), int(found[3])) if found else (0, 0, 0)


def _published() -> list | None:
    """The releases, or None when GitHub does not answer as it should."""
    request = urllib.request.Request(releases_url(), headers={"User-Agent": "MyNotes", "Accept": "application/vnd.github+json"})
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            answer = json.loads(response.read(MAX_BYTES))
    except (OSError, http.client.HTTPException, ValueError, RecursionError) as error:
        print(f"update: {type(error).__name__}", file=sys.stderr)
        return None
    return answer if isinstance(answer, list) else None


def _file(release: dict, tag: str, version: str, system: str) -> dict | None:
    assets = {asset.get("name"): asset for asset in release.get("assets") or () if isinstance(asset, dict)}
    for ending in ENDINGS.get(system, LINUX):
        name = f"MyNotes-{version}-{ending}"
        asset = assets.get(name)
        if asset is None:
            continue
        # The address is made here, not taken from the answer: only the tests may name another one, on this computer.
        given = str(asset.get("browser_download_url") or "")
        url = given if _local(releases_url()) and _local(given) else f"{WEB}/download/{tag}/{name}"
        size, digest = asset.get("size"), str(asset.get("digest") or "")
        sha256 = digest.removeprefix("sha256:") if re.fullmatch(r"sha256:[0-9a-f]{64}", digest) else None
        return {"name": name, "url": url, "size": size if isinstance(size, int) and size > 0 else None, "sha256": sha256}
    return None


def newest(releases: list, system: str) -> dict | None:
    """The highest version that has a file for this system: a release for the Mac alone offers nothing to Windows."""
    best: dict | None = None
    for release in releases:
        if not isinstance(release, dict) or release.get("draft"):
            continue
        tag = str(release.get("tag_name") or "")
        found = TAG.fullmatch(tag)
        if not found:
            continue
        version = ".".join(found.groups())
        if best and _number(version) <= _number(best["version"]):
            continue
        file = _file(release, tag, version, system)
        if file:
            best = {"version": version, "tag": tag, **file}
    return best


def _folder() -> Path:
    from .onboarding import runtime_home
    return runtime_home() / "updates"


def _installable(found: dict, system: str) -> bool:
    return system in ENDINGS and bool(found["sha256"]) and bool(found["size"])


def _forget(keep: str) -> None:
    """Other installers take room for nothing. Only what MyNotes itself put here is removed."""
    for path in _folder().glob("MyNotes-*"):
        if path.name != keep:
            try:
                path.unlink()
            except OSError:
                pass  # Still in use: the next time.


def _clear_installed(current: str) -> None:
    """The installer of the version that runs now takes room for nothing. A newer file that is half here stays."""
    ready = _ready()
    if ready and _number(ready["version"]) <= _number(current):
        try:
            (_folder() / ready["name"]).unlink(missing_ok=True)
            (_folder() / "ready.json").unlink()
        except OSError:
            pass  # Still in use: the next time.


def check(current: str = __version__, system: str = sys.platform) -> dict[str, Any]:
    _clear_installed(current)
    releases = _published()
    if releases is None:
        return {"status": "UNKNOWN", "current": current}
    found = newest(releases, system)
    if not found or _number(found["version"]) <= _number(current):
        return {"status": "CURRENT", "current": current}
    notes = f"{WEB}/tag/{found['tag']}"
    return {"status": "NEWER", "current": current, "version": found["version"], "notes": notes,
            "url": found["url"] if system in ENDINGS else notes, "canInstall": _installable(found, system)}


def download(current: str = __version__, system: str = sys.platform, say: Tell = tell) -> dict[str, Any]:
    releases = _published()
    if releases is None:
        raise Refusal("UPDATE_UNREACHABLE", "GitHub non risponde: controlla la connessione o riprova più tardi, oppure scaricala con il browser.")
    found = newest(releases, system)
    if not found or _number(found["version"]) <= _number(current) or not _installable(found, system):
        raise Refusal("UPDATE_NOT_THERE", "Non c'è una versione nuova che MyNotes possa scaricare da sé.")
    folder = _folder()
    with only_one(folder / "download.lock", "MyNotes"):
        item = Published(f"MyNotes {found['version']}", (found["url"],), found["size"], found["sha256"])
        fetch(item, folder / found["name"], say=say)
        _forget(keep=found["name"])
        record = {key: found[key] for key in ("version", "name", "size", "sha256")}
        (folder / "ready.json").write_text(json.dumps(record), encoding="utf-8")
    return {"status": "DOWNLOADED", "version": found["version"]}


def _ready() -> dict | None:
    """What `download` left, if it still reads as it was written."""
    try:
        record = json.loads((_folder() / "ready.json").read_text(encoding="utf-8"))
        version, name = str(record["version"]), str(record["name"])
        size, sha256 = int(record["size"]), str(record["sha256"])
    except (OSError, ValueError, KeyError, TypeError, RecursionError):
        return None
    if not TAG.fullmatch(f"v{version}"):
        return None  # The version is part of the name of the file: nothing else than a number gets into a path.
    names = {f"MyNotes-{version}-{ending}" for endings in ENDINGS.values() for ending in endings}
    return {"version": version, "name": name, "size": size, "sha256": sha256} if name in names else None


def _open(path: Path, system: str) -> None:
    if system == "darwin":
        subprocess.run(["/usr/bin/open", str(path)], check=True, timeout=30)
        return
    from .provider_process import popen_breakaway
    # The installer closes MyNotes, and must not end with it.
    popen_breakaway([str(path)], getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0), close_fds=True)


def launch(current: str = __version__, system: str = sys.platform) -> dict[str, Any]:
    ready = _ready()
    path = _folder() / ready["name"] if ready else None
    if (not ready or system not in ENDINGS or _number(ready["version"]) <= _number(current)
            or not path.is_file() or path.stat().st_size != ready["size"] or file_sha256(path) != ready["sha256"]):
        raise Refusal("UPDATE_NOT_READY", "Il file della versione nuova non c'è più: scaricalo di nuovo.")
    try:
        _open(path, system)
    except (OSError, subprocess.SubprocessError) as error:
        raise Refusal("UPDATE_NOT_OPENED", "Il file è scaricato ma non si è aperto: scaricalo dal browser e aprilo da lì.") from error
    return {"status": "OPENED", "version": ready["version"]}
