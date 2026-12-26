"""Per-platform defaults for private runtime data outside any workspace."""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path

from .workspace import windows_data_home


def is_linux() -> bool:
    return sys.platform.startswith("linux")


def linux_data_home() -> Path:
    # Same root as the default Linux workspace, as macOS shares one folder too.
    return Path.home() / ".local" / "share" / "mynotes"


def default_runtime_home() -> Path:
    """Where tools, model caches and checks live unless MYNOTES_HOME is set."""
    if os.name == "nt":
        return windows_data_home()
    if is_linux():
        return linux_data_home()
    return Path.home() / "Library/Application Support/MyNotes"


def documents_home() -> Path:
    """The Documents folder of the learner. On Windows, the one Explorer shows: OneDrive often moves it. Linux names it in
    the language of the computer. The Mac only shows it with another name."""
    if os.name == "nt":
        return _windows_documents() or Path.home() / "Documents"
    return is_linux() and _linux_documents() or Path.home() / "Documents"


def _linux_documents() -> Path | None:
    try:
        named = re.search(r'^XDG_DOCUMENTS_DIR="(\$HOME)?(/[^"]*)"', (linux_config_home() / "user-dirs.dirs").read_text(encoding="utf-8"), re.M)
    except (OSError, ValueError):
        return None
    found = Path((str(Path.home()) if named[1] else "") + named[2]) if named else None
    # One that is not there, or is the home itself, is how a computer without these folders says so.
    return found if found and found.is_dir() and found != Path.home() else None


def _windows_documents() -> Path | None:
    import ctypes
    import uuid
    documents = ctypes.create_string_buffer(uuid.UUID("fdd39ad0-238f-46af-adb4-6c85480369c7").bytes_le, 16)
    found = ctypes.c_wchar_p()
    failed = ctypes.windll.shell32.SHGetKnownFolderPath(documents, 0, None, ctypes.byref(found))
    path = "" if failed else found.value or ""
    ctypes.windll.ole32.CoTaskMemFree(found)
    # The app opens no file on a network folder (paths.rs).
    return Path(path) if path and not path.startswith("\\\\") else None


def linux_config_home() -> Path:
    configured = os.environ.get("XDG_CONFIG_HOME")
    # The XDG specification ignores relative values.
    if configured and Path(configured).is_absolute():
        return Path(configured)
    return Path.home() / ".config"
