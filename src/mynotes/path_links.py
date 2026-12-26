"""Resolve a user-selected folder, symlink or Finder alias without UI or writes.

Uses public CoreFoundation bookmark APIs only on macOS. Ordinary files are
probed through URL metadata before reading any bookmark data.
"""
from __future__ import annotations

import ctypes
import os
import re
import stat
import sys
from functools import lru_cache
from pathlib import Path


BROKEN = "Questo percorso non è valido: scegli una cartella dal computer."
LOOP = "Questo collegamento gira in tondo e non arriva a una cartella: scegli direttamente la cartella."


class PathLinkError(ValueError):
    """A selected course link needs repair or a different local directory."""


_MAX_LINKS = 32
# CFURL.h public resolution flags. Never mount or implicitly grant access.
_WITHOUT_UI = 1 << 8
_WITHOUT_MOUNTING = 1 << 9
_WITHOUT_IMPLICIT_ACCESS = 1 << 15


class _CoreFoundation:
    def __init__(self) -> None:
        self.library = ctypes.CDLL(
            "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation"
        )
        pointer = ctypes.c_void_p
        pointer_out = ctypes.POINTER(pointer)
        byte = ctypes.c_ubyte  # CoreFoundation Boolean is an unsigned byte.
        index = ctypes.c_long
        signatures = {
            "CFRelease": ([pointer], None),
            "CFURLCreateFromFileSystemRepresentation": (
                [pointer, ctypes.c_char_p, index, byte], pointer
            ),
            "CFURLCopyResourcePropertyForKey": (
                [pointer, pointer, pointer_out, pointer_out], byte
            ),
            "CFBooleanGetValue": ([pointer], byte),
            "CFGetTypeID": ([pointer], ctypes.c_ulong),
            "CFBooleanGetTypeID": ([], ctypes.c_ulong),
            "CFURLCreateBookmarkDataFromFile": ([pointer, pointer, pointer_out], pointer),
            "CFURLCreateByResolvingBookmarkData": (
                [pointer, pointer, ctypes.c_ulong, pointer, pointer,
                 ctypes.POINTER(byte), pointer_out], pointer
            ),
            "CFURLGetFileSystemRepresentation": (
                [pointer, byte, pointer, index], byte
            ),
            "CFErrorGetCode": ([pointer], index),
        }
        for name, (arguments, result) in signatures.items():
            function = getattr(self.library, name)
            function.argtypes, function.restype = arguments, result
            setattr(self, name, function)
        self.told: set[Path] = set()
        # Exported resource key is borrowed, not a Create/Copy return value.
        self.alias_key = pointer.in_dll(self.library, "kCFURLIsAliasFileKey").value

    def file_url(self, path: Path, *, directory: bool = False) -> int:
        encoded = os.fsencode(path)
        if b"\0" in encoded:
            raise PathLinkError(BROKEN)
        result = self.CFURLCreateFromFileSystemRepresentation(
            None, encoded, len(encoded), directory
        )
        if not result:
            raise PathLinkError(BROKEN)
        return result

    def alias_target(self, path: Path) -> Path | None:
        owned: list[int] = []
        try:
            url = self.file_url(path)
            owned.append(url)
            value, error = ctypes.c_void_p(), ctypes.c_void_p()
            copied = self.CFURLCopyResourcePropertyForKey(
                url, self.alias_key, ctypes.byref(value), ctypes.byref(error)
            )
            owned.extend(reference for reference in (value.value, error.value) if reference)
            if not copied:
                raise self.failure("Cannot inspect course link", path, error.value)
            if not value.value:
                return None
            if self.CFGetTypeID(value.value) != self.CFBooleanGetTypeID():
                raise self.failure("Unrecognized course link metadata", path, None)
            if not self.CFBooleanGetValue(value.value):
                return None
            error = ctypes.c_void_p()
            bookmark = self.CFURLCreateBookmarkDataFromFile(None, url, ctypes.byref(error))
            owned.extend(reference for reference in (bookmark, error.value) if reference)
            if not bookmark:
                raise self.failure("Cannot read Finder alias", path, error.value)
            error, stale = ctypes.c_void_p(), ctypes.c_ubyte()
            resolved = self.CFURLCreateByResolvingBookmarkData(
                None, bookmark,
                _WITHOUT_UI | _WITHOUT_MOUNTING | _WITHOUT_IMPLICIT_ACCESS,
                None, None, ctypes.byref(stale), ctypes.byref(error),
            )
            owned.extend(reference for reference in (resolved, error.value) if reference)
            if not resolved:
                raise self.failure("Cannot resolve Finder alias", path, error.value)
            # Stale but successfully resolved bookmarks are usable; do not rewrite them.
            for capacity in (4096, 16384, 65536):
                buffer = ctypes.create_string_buffer(capacity)
                if self.CFURLGetFileSystemRepresentation(resolved, True, buffer, capacity):
                    return Path(os.fsdecode(buffer.value))
            raise self.failure("Finder alias target path is too long", path, None)
        finally:
            for reference in reversed(owned):
                self.CFRelease(reference)

    def failure(self, reason: str, path: Path, error: int | None) -> PathLinkError:
        if path not in self.told:  # Once each: the library looks at the same files again and again.
            self.told.add(path)
            print(f"mynotes: Finder alias: {reason} ({self.CFErrorGetCode(error) if error else 0}): {path}", file=sys.stderr)
        return PathLinkError(
            f"L’alias «{path.name}» non porta a una cartella che si apre: se è su un disco, collegalo; altrimenti scegli direttamente la cartella."
        )


@lru_cache(maxsize=1)
def _core_foundation() -> _CoreFoundation:
    try:
        return _CoreFoundation()
    except (OSError, AttributeError, ValueError) as error:
        raise PathLinkError(
            "Non riesco a seguire gli alias del Finder su questo computer: scegli direttamente la cartella."
        ) from error


def _finder_alias_target(path: Path) -> Path | None:
    if sys.platform != "darwin":
        raise PathLinkError(
            f"«{path.name}» è un file, non una cartella: scegli la cartella che lo contiene."
        )
    return _core_foundation().alias_target(path)


@lru_cache(maxsize=1)
def _getxattr():
    function = ctypes.CDLL(None).getxattr
    function.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_uint32, ctypes.c_int]
    function.restype = ctypes.c_ssize_t
    return function


def is_link(path: Path) -> bool:
    """True for a file that only leads to another: a symbolic link or, on a Mac, a Finder alias.

    Asked of every recording at every look, so the file is not opened: an alias has the Finder's own mark (kIsAlias).
    CoreFoundation says the same, but it ends a process that was forked.
    """
    if os.path.islink(path):
        return True
    if sys.platform != "darwin":
        return False
    info = ctypes.create_string_buffer(32)
    return _getxattr()(os.fsencode(path), b"com.apple.FinderInfo", info, 32, 0, 0) == 32 and bool(info.raw[8] & 0x80)


def link_target(path: Path) -> Path:
    """Where such a link leads. It may be gone: of an alias only its name is left then, "Lezione 3.m4a alias"."""
    target = path
    if not os.path.islink(path):
        try:
            target = _finder_alias_target(path)
        except PathLinkError:
            target = None
    return Path(os.path.realpath(target or path.with_name(re.sub(r"[ .]alias( \d+)?$", "", path.name, flags=re.IGNORECASE))))


def resolve_course_directory(path: Path) -> Path:
    """Resolve only the chosen link chain; require an existing directory target.

    Does not discover files, modify the link, request permissions or mount a disk.
    Mixed alias/symlink chains are bounded and tracked by path and inode.
    """
    try:
        current = Path(os.path.abspath(os.fspath(Path(path).expanduser())))
    except (OSError, TypeError, ValueError, RuntimeError) as error:
        raise PathLinkError(BROKEN) from error
    if "\0" in str(current):
        raise PathLinkError(BROKEN)
    seen_paths: set[Path] = set()
    seen_objects: set[tuple[int, int]] = set()
    try:
        for _ in range(_MAX_LINKS):
            info = current.lstat()
            identity = (info.st_dev, info.st_ino)
            if current in seen_paths or identity in seen_objects:
                raise PathLinkError(LOOP)
            seen_paths.add(current)
            seen_objects.add(identity)
            if stat.S_ISLNK(info.st_mode):
                target = current.readlink()
                current = Path(os.path.abspath(target if target.is_absolute() else current.parent / target))
                continue
            if stat.S_ISDIR(info.st_mode):
                return current.resolve(strict=True)
            if stat.S_ISREG(info.st_mode):
                target = _finder_alias_target(current)
                if target is not None:
                    current = Path(os.path.abspath(target))
                    continue
            raise PathLinkError(f"«{current.name}» è un file, non una cartella: scegli la cartella che lo contiene.")
    except (OSError, RuntimeError) as error:
        raise PathLinkError(
            f"Non trovo la cartella «{current}», oppure non posso aprirla. Se è su un disco, collegalo; altrimenti scegline un’altra."
        ) from error
    raise PathLinkError(LOOP)
