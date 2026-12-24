"""Private workspace layout and safe initialization for MyNotes."""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

from . import file_lock
from .refusals import Refusal
from .resources import default_configuration
from .utils import atomic_json_write, atomic_write, read_bytes, set_aside

WORKSPACE_SCHEMA_VERSION = 2
WORKSPACE_ENVIRONMENT_VARIABLE = "MYNOTES_WORKSPACE"
_seen: set[Path] = set()  # The workspaces this process has used.
# What the student chose: titles, numbers, folders, calendars. Nothing else can tell it again.
CHOICES = ("config/capture.json", *(f"state/capture/{name}.json" for name in ("schedule", "source-events", "associations", "overrides", "sync")),
           *(f"state/recording-library/{name}.json" for name in ("lessons", "audio-sources", "transcripts", "settings", "verified-audio")))


class WorkspaceError(RuntimeError):
    """Raised when a requested workspace is invalid."""


def _is_record(content: bytes | None) -> bool:
    try:
        return isinstance(json.loads(content or b""), dict)
    except ValueError:
        return False


@dataclass(frozen=True)
class Workspace:
    """Locations belonging to one user-private MyNotes workspace."""

    root: Path

    @property
    def config_dir(self) -> Path:
        return self.root / "config"

    @property
    def state_dir(self) -> Path:
        return self.root / "state"

    @property
    def runs_dir(self) -> Path:
        return self.root / "runs"

    @property
    def archives_dir(self) -> Path:
        return self.root / "archives"

    @property
    def migrations_dir(self) -> Path:
        return self.root / "migrations"

    @property
    def configuration_path(self) -> Path:
        return self.config_dir / "settings.json"

    @property
    def configuration_history_dir(self) -> Path:
        return self.config_dir / "history"

    @property
    def database_path(self) -> Path:
        return self.state_dir / "mynotes.sqlite3"

    @property
    def status_path(self) -> Path:
        return self.root / "STATUS.md"

    @classmethod
    def from_value(cls, value: str | os.PathLike[str] | None = None) -> "Workspace":
        if value is None:
            value = os.environ.get(WORKSPACE_ENVIRONMENT_VARIABLE)
        if value is None:
            value = default_workspace_path()
        return cls(Path(value).expanduser().resolve())

    def required_directories(self) -> Iterable[Path]:
        return (
            self.config_dir,
            self.state_dir,
            self.runs_dir,
            self.archives_dir,
            self.migrations_dir,
        )

    def is_initialized(self) -> bool:
        return self.configuration_path.is_file() and self.database_path.is_file()

    def check(self) -> None:
        """Raise when this workspace was here and is not any more: an empty one in its place would hide that."""
        if self.configuration_path.is_file() or self.database_path.is_file() or self.configuration_store().history():
            return
        from .note_files import missing_disk
        if absent := missing_disk(self.root):
            raise Refusal("WORKSPACE_UNREACHABLE", f"{absent} La cartella di lavoro di MyNotes è lì, con impostazioni e lezioni: quando torna, "
                          "riprova. Non è andato perso nulla.")
        if self.root in _seen or self._was_set_up():
            raise Refusal("WORKSPACE_GONE", f"Non trovo più la cartella di lavoro di MyNotes, con impostazioni e lezioni: era «{self.root}». "
                          "Se l’hai spostata o è nel cestino, rimettila lì e riprova: ritrovi tutto. Altrimenti puoi ricominciare con una "
                          "cartella nuova. Non ho cancellato nulla.")

    def mend(self) -> None:
        """Keep a copy of the student's choices, and bring it back when a broken copy or sync spoiled or lost the file."""
        for name in CHOICES:
            path, copy = self.root / name, self.state_dir / "last-good" / name
            with suppress(OSError):  # Without space or permissions nothing is worse than before.
                content, kept = read_bytes(path), read_bytes(copy)
                if content == kept:
                    continue
                if _is_record(content):
                    atomic_write(copy, content)
                else:
                    self._bring_back(path, kept)
        from .workflow import settle_database
        for database in (self.database_path, self.state_dir / "transcription-queue/queue.sqlite3"):
            settle_database(database)  # What these two know is worked out again from the files.
        from .lesson_registry import settle_older_reviews
        with suppress(OSError, ValueError, KeyError, TypeError):  # Whoever needs these files says what is wrong with them.
            settle_older_reviews(self)

    def _bring_back(self, path: Path, kept: bytes | None) -> None:
        with (self.state_dir / "last-good.lock").open("a+") as lock:
            file_lock.flock(lock.fileno(), file_lock.LOCK_EX)
            content = read_bytes(path)
            if _is_record(content):  # Another window did it.
                return
            if content is not None:
                set_aside(path)
            if kept is not None:
                atomic_write(path, kept)

    def _was_set_up(self) -> bool:
        """Setup records, outside the workspace, the one it prepared."""
        from .onboarding import runtime_home
        try:
            record = json.loads((runtime_home() / "setup.json").read_text(encoding="utf-8"))
            return Workspace.from_value(record["workspace"]) == self
        except (OSError, ValueError, KeyError, TypeError):
            return False

    def require(self) -> "Workspace":
        """This workspace, prepared if it is new; a Refusal if it is gone."""
        self.check()
        self.initialize()
        self.mend()
        return self

    def initialize(self) -> None:
        """Create what is missing of a private workspace, without reading any legacy data."""
        if self.is_initialized() and all(directory.is_dir() for directory in self.required_directories()):
            _seen.add(self.root)
            return
        # Newly created technical state must not expose notes/attempts to other
        # local accounts. Preserve permissions on any existing user directory.
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        for directory in self.required_directories():
            directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        with self.configuration_path.with_suffix(".lock").open("a+", encoding="utf-8") as lock:
            file_lock.flock(lock.fileno(), file_lock.LOCK_EX)  # Two windows, or two requests, can be the first together.
            self._create_files()
        _seen.add(self.root)

    def _create_files(self) -> None:
        # Settings that are gone are not replaced by empty ones: loading them says so, and how to get them back.
        if not (self.configuration_path.exists() or self.database_path.exists() or self.configuration_store().history()):
            atomic_json_write(self.configuration_path, default_configuration())
        if not self.database_path.exists():
            with sqlite3.connect(self.database_path) as connection:
                connection.execute(
                    "CREATE TABLE workspace_metadata "
                    "(key TEXT PRIMARY KEY, value TEXT NOT NULL)"
                )
                connection.execute(
                    "INSERT INTO workspace_metadata(key, value) VALUES (?, ?)",
                    ("schema_version", str(WORKSPACE_SCHEMA_VERSION)),
                )
        if not self.status_path.exists():
            self.status_path.write_text(
                "# MyNotes private workspace\n\nStatus: initialized; onboarding pending.\n",
                encoding="utf-8",
            )

    def configuration_store(self):
        """Return the versioned private configuration store without writing."""
        from .configuration import ConfigurationStore

        return ConfigurationStore(self.configuration_path, self.configuration_history_dir)

    def diagnostics(self) -> list[str]:
        """Return human-readable checks without writing to the workspace."""
        results = [f"workspace: {self.root}"]
        results.append("configuration: present" if self.configuration_path.is_file() else "configuration: missing")
        results.append("state database: present" if self.database_path.is_file() else "state database: missing")
        if self.configuration_path.is_file():
            try:
                configuration = self.configuration_store().load()
                results.append(f"onboarding: {configuration['onboarding']['status']}")
                results.append(f"courses: {len(configuration['courses'])}")
                for provider in sorted(configuration["providers"]["configured"]):
                    results.append(f"provider {provider}: {shutil.which(provider) or 'NOT FOUND'}")
                for directory in configured_directories(configuration):
                    results.append(f"path {'ok' if directory.exists() else 'MISSING'}: {directory}")
            except Exception as error:
                results.append(f"configuration validation: FAILED ({error})")
        soffice = shutil.which("soffice")
        bundled = list((Path.home() / ".cache" / "codex-runtimes").glob("*/dependencies/bin/override/soffice"))
        results.append(f"word renderer: {soffice or (str(bundled[0]) if bundled else 'NOT FOUND')}")
        transactions = self.state_dir / "publication-transactions"
        incomplete = 0
        if transactions.is_dir():
            for path in transactions.glob("*.json"):
                try:
                    if json.loads(path.read_text(encoding="utf-8")).get("status") not in {"COMPLETED", "ABORTED", "NEEDS_REVIEW"}:
                        incomplete += 1
                except Exception:
                    incomplete += 1
        results.append(f"incomplete publication transactions: {incomplete}")
        return results


def windows_data_home() -> Path:
    return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local") / "MyNotes"


def default_workspace_path() -> Path:
    """Use platform-local application data rather than a source checkout."""
    if os.name == "nt":
        return windows_data_home() / "workspace"
    if os.name == "posix" and Path("/System/Library/CoreServices").exists():
        return Path.home() / "Library" / "Application Support" / "MyNotes"
    return Path.home() / ".local" / "share" / "mynotes"


def configured_directories(configuration):
    """Local import wrapper avoids a configuration/workspace import cycle."""
    from .configuration import configured_directories as values
    return values(configuration)
