"""Small helpers for files, hashes and times, shared by the whole engine."""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import tempfile
import time
from contextlib import suppress
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


def file_sha256(path: Path, chunk_size: int = 1024 * 1024) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(chunk_size):
            digest.update(chunk)
    return digest.hexdigest()


_digests: dict[str, tuple[tuple, str]] = {}


def file_stamp(state: os.stat_result) -> tuple[int, ...]:
    """Two equal ones are the same content: writing a file changes its times, and replacing it changes its identity."""
    return state.st_mtime_ns, state.st_ctime_ns, state.st_dev, state.st_ino, state.st_size


def settled(state: os.stat_result) -> bool:
    """False for a file written just now: another write in the same instant could leave it the same stamp."""
    return time.time_ns() - max(state.st_mtime_ns, state.st_ctime_ns) > 2_000_000_000


def known_sha256(path: Path) -> str:
    """`file_sha256`, read again only when the file changes. A plan compares the same sources once for each lesson."""
    state = path.stat()
    stamp, known = file_stamp(state), _digests.get(str(path))
    if known and known[0] == stamp:
        return known[1]
    digest = file_sha256(path)
    if settled(state) and file_stamp(path.stat()) == stamp:
        _digests[str(path)] = stamp, digest
    return digest


WINDOWS = os.name == "nt"
BUSY_SECONDS = 2.0


def replace_file(source: str | os.PathLike[str], target: str | os.PathLike[str]) -> None:
    """`os.replace`, also while something reads the target. Windows refuses that instant to another MyNotes process, an
    antivirus or OneDrive: a moment later it works. A Word that is open stays refused, and that is what is told."""
    until, real = time.monotonic() + BUSY_SECONDS, _real(Path(target))
    if real.parent == Path(source).resolve().parent:
        target = real
    while True:
        try:
            return os.replace(source, target)
        except PermissionError:
            if not WINDOWS or time.monotonic() >= until:
                raise
            time.sleep(0.05)


def atomic_bytes_write(path: Path, content: bytes) -> None:
    """Replace a file whole or not at all: a full disk or a stop never leaves half of it."""
    descriptor, temporary = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        replace_file(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def atomic_json_write(path: Path, payload: Any, *, sort_keys: bool = True) -> None:
    """Persist JSON atomically so an interrupted write cannot corrupt settings."""
    atomic_write(path, (json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=sort_keys) + "\n").encode())


def atomic_write(path: Path, content: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_bytes_write(path, content)


def read_bytes(path: Path) -> bytes | None:
    try:
        return path.read_bytes()
    except FileNotFoundError:
        return None


def give_name(temporary: Path, target: Path) -> None:
    """Give a finished temporary file its name, never over a file that is there. Some cloud and external disks have no hard links."""
    try:
        os.link(temporary, target)
    except FileExistsError:
        raise
    except OSError:
        os.close(os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY))  # Takes the name only if it is free, even this instant.
        try:
            replace_file(temporary, target)
        except BaseException:
            os.unlink(target)
            raise


def _real(target: Path) -> Path:
    """The file itself when `target` is a link to it: a Word kept elsewhere is updated where it is, and the link stays."""
    real = target.resolve() if target.is_symlink() else target
    return real if real.parent.is_dir() else target


def temporary_beside(target: Path) -> Path:
    """An empty hidden file next to `target`, for its next version, that the same people can read. Under the lock of `target`,
    see `forget_temporaries`."""
    target = _real(target)
    descriptor, name = tempfile.mkstemp(prefix=_own_prefix(target), suffix=target.suffix, dir=target.parent)
    os.close(descriptor)
    with suppress(OSError):
        os.chmod(name, target.stat().st_mode & 0o777 | 0o600)
    return Path(name)


FINDER = (b"com.apple.metadata:_kMDItemUserTags", b"com.apple.metadata:kMDItemFinderComment", b"com.apple.FinderInfo")


def _keep_labels(source: Path, copy: Path) -> None:
    """The tags, the colour and the comment that the student gave to a file in the Finder, or in the file manager of Linux.
    Python has no call for them on macOS."""
    if sys.platform.startswith("linux"):
        for name in os.listxattr(source):
            if name.startswith("user."):
                os.setxattr(copy, name, os.getxattr(source, name))
    if sys.platform != "darwin":
        return
    import ctypes
    library = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
    library.getxattr.restype = ctypes.c_ssize_t
    library.getxattr.argtypes = library.setxattr.argtypes = [
        ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32, ctypes.c_int]
    for name in FINDER:
        size = library.getxattr(os.fsencode(source), name, None, 0, 0, 0)
        if size > 0:
            value = ctypes.create_string_buffer(size)
            if library.getxattr(os.fsencode(source), name, value, size, 0, 0) == size:
                library.setxattr(os.fsencode(copy), name, value, size, 0, 0)


def replace_word(temporary: Path, target: Path) -> None:
    """`replace_file` for a Word of the student: only what is written in it changes, not who can write it nor its tags."""
    if not WINDOWS:
        with suppress(OSError):
            now = _real(target)
            mode = now.stat().st_mode & 0o777
            os.chmod(temporary, mode | 0o600)  # A copy of a read-only Word takes no labels.
            with suppress(OSError):  # Not every disk has them.
                _keep_labels(now, temporary)
            os.chmod(temporary, mode)
    replace_file(temporary, target)


def _own_prefix(target: Path) -> str:
    return f".mynotes-{hashlib.sha256(target.name.encode()).hexdigest()[:8]}-"


def forget_temporaries(target: Path) -> None:
    """Remove what a stopped process left while it wrote `target`. Whoever calls this holds the lock of `target`: nobody is writing it."""
    target = _real(target)
    try:
        for path in target.parent.glob(f"{_own_prefix(target)}????????{target.suffix}"):
            path.unlink(missing_ok=True)
    except OSError:
        pass  # Only untidy: never a reason to stop.


SHORT_HASH = 16  # Enough to name a file or a folder: what is inside says, or proves, the whole hash.


def checkpoint_folder(job: Path, fingerprint: str) -> Path:
    """Where a notes job keeps one request. Windows refuses a path over 260 characters, and a job holds hashes inside
    hashes: a new folder has a short name, one from an earlier version keeps its long one."""
    earlier = job / "generation-checkpoints" / fingerprint
    return earlier if earlier.is_dir() else earlier.with_name(fingerprint[:SHORT_HASH])


NOT_IN_A_NAME = r'[<>:"/\\|?*\x00-\x1f]'  # Windows and OneDrive refuse these; after a ":" Windows even hides what is written.
DEVICE = re.compile(r"(CON|PRN|AUX|NUL|(COM|LPT)[0-9])(\..*)?", re.IGNORECASE)  # For Windows no file or folder has these names.


def set_aside(path: Path) -> Path:
    """Keep a file that cannot be read any more under another name: what it held is worked out again, or asked again."""
    kept = path.with_name(f"{path.name}.damaged-{now_compact_utc()}")
    replace_file(path, kept)
    return kept


def read_state(path: Path) -> Any:
    """The JSON of a file MyNotes can do without; None when it is not there, or a broken copy or sync spoiled it."""
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except ValueError:
        set_aside(path)
        return None


def now_compact_utc() -> str:
    """Return a collision-resistant, filename-safe UTC timestamp."""
    return datetime.now(UTC).strftime("%Y%m%dT%H%M%S%fZ")


def iso_utc(compact: Any) -> str | None:
    """`20261224T101112345678Z`, as the records write it, in ISO 8601 for the apps."""
    found = re.fullmatch(r"(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)\d*Z", str(compact))
    return "{}-{}-{}T{}:{}:{}Z".format(*found.groups()) if found else None
