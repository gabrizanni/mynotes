"""Recording discovery and conservative filename normalization.

The module only trusts course codes and aliases stored in the private
workspace.  Unknown or ambiguous names are reported for review and are never
renamed automatically.
"""

from __future__ import annotations

import json
import os
import re
import time
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any

from .utils import atomic_json_write, file_sha256
from .workspace import Workspace


class IngestionError(RuntimeError):
    """Raised when configured recording inputs cannot be inspected safely."""


@dataclass(frozen=True)
class Recording:
    path: str
    status: str
    lecture_id: str | None = None
    course_code: str | None = None
    lesson_number: int | None = None
    canonical_name: str | None = None
    sha256: str | None = None
    reason: str | None = None
    partial: bool | None = None

    def payload(self) -> dict[str, Any]:
        return {key: value for key, value in asdict(self).items() if value is not None}


def _name_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", value.casefold())


def _alias_index(configuration: dict[str, Any]) -> dict[str, set[str]]:
    result: dict[str, set[str]] = {}
    for course in configuration["courses"]:
        for value in (course["code"], course["name"], *course["aliases"]):
            key = _name_key(value)
            if key:
                result.setdefault(key, set()).add(course["code"])
    return result


_LESSON = r'(?:lecture|lesson|lezione|lez|l)[\s_.-]*'


def recording_name_association(path: Path, configuration: dict[str, Any], *, use_folder: bool = False) -> tuple[str | None, int | None]:
    """Infer course and optional lesson without merging separate numeric tokens.

    With `use_folder`, a file that names no course is of the one its folder is named after: `Storia/lez 1.m4a`.
    """
    stem = path.stem.casefold().strip()
    # Finder's explicit copy suffix is not another lesson number.
    copy = re.search(r"\s+\(([0-9]+)\)$", stem)
    if copy and int(copy[1]) >= 2:
        stem = stem[:copy.start()]
    positions = [i for i, char in enumerate(stem) if re.fullmatch('[a-z0-9]', char)]
    compact = ''.join(stem[i] for i in positions)
    matches, aliases = [], _alias_index(configuration)
    for alias, codes in aliases.items():
        if not compact.startswith(alias):
            continue
        remainder = stem[positions[len(alias)-1]+1:]
        # A numeric course code must not consume part of a lesson's digit token.
        if alias[-1].isdigit() and remainder[:1].isdigit():
            continue
        # The name goes on: «Storia dell'arte» is another course than «Storia». After its code, or a dash, comes a title.
        more = re.match(r'(\s*)[^\W\d_]', remainder)
        if more and not re.match(rf'\s*{_LESSON}[0-9]', remainder) and not (more[1] and path.stem.strip().startswith(tuple(codes))):
            continue
        lesson = re.fullmatch(rf'[\s_.-]*(?:{_LESSON})?([0-9]{{1,3}})\s*', remainder)
        number = int(lesson[1]) if lesson and 1 <= int(lesson[1]) <= 999 else None
        matches.append((len(alias), codes, number))
    if not matches:
        named = aliases.get(_name_key(path.parent.name), set()) if use_folder else set()
        lesson = re.fullmatch(rf'(?:{_LESSON})?([0-9]{{1,3}})', stem)
        return (next(iter(named)), int(lesson[1]) or None if lesson else None) if len(named) == 1 else (None, None)
    longest = max(length for length, _, _ in matches)
    resolved = {(code, number) for length, codes, number in matches if length == longest for code in codes}
    return next(iter(resolved)) if len(resolved) == 1 else (None, None)


def parse_recording_name(path: Path, configuration: dict[str, Any], *, use_folder: bool = False) -> tuple[str, int] | None:
    """Compatibility API for operations that require an unambiguous lesson."""
    code, number = recording_name_association(path, configuration, use_folder=use_folder)
    return (code, number) if code is not None and number is not None else None


def recording_folders(base: Path, inside: bool) -> list[Path]:
    """A folder of recordings and, with `inside`, the ones just in it: `Audio/Storia`, `Audio/Economia`."""
    try:
        with os.scandir(base) as entries:
            return [base, *sorted(Path(entry.path) for entry in entries if inside and not entry.name.startswith('.') and entry.is_dir(follow_symlinks=False))]
    except OSError:
        return [base]


def recording_files(folder: Path) -> list[Path]:
    """What is in a folder; nothing when it cannot be opened, so that the others still can."""
    try:
        return sorted(folder.iterdir())
    except OSError:
        return []


def is_stable(path: Path, stable_seconds: int, *, now: float | None = None) -> bool:
    """Not written for a while. A date in the future is not a write either: the recorder, or this computer, had the wrong day."""
    stat = path.stat()
    age = (time.time() if now is None else now) - stat.st_mtime
    return stat.st_size > 0 and (age >= stable_seconds or age < -60)


SETTLE_SECONDS = 3.0  # Without a write, for a file the user picked.
SETTLE_LIMIT = 10.0


def file_state(path: Path) -> tuple[int, int, int, int]:
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns, stat.st_ino, stat.st_dev


def settle(paths: list[Path], stable_seconds: int) -> dict[Path, tuple[int, int, int, int]]:
    """Wait until nobody writes these files, picked by hand, and return what they were then.

    A lesson that was just downloaded is ready in a few seconds; one still being
    copied changes between two looks and is refused. All files wait together.
    Watched folders keep `stable_seconds`: nobody said that those files are ready.
    """
    seen = {path: (file_state(path), time.monotonic()) for path in paths}
    waiting = [path for path in seen if not is_stable(path, stable_seconds)]
    deadline = time.monotonic() + SETTLE_LIMIT
    while waiting:
        time.sleep(0.5)
        for path in list(waiting):
            before, since = seen[path]
            now = file_state(path)
            if now != before:
                seen[path] = now, time.monotonic()
            # A clock that is wrong in the file does not matter: this wait counts too.
            elif max(time.time() - now[1] / 1e9, time.monotonic() - since) >= SETTLE_SECONDS:
                if not now[0]:
                    old = time.time() - now[1] / 1e9 > 60
                    raise ValueError(f"Il file è vuoto: {path.name}. " + ("Aspettare non serve: copialo di nuovo dal registratore o dal telefono." if old else
                                     "Se lo stai ancora scaricando aspetta la fine, altrimenti copialo di nuovo dal registratore o dal telefono."))
                waiting.remove(path)
        if waiting and time.monotonic() >= deadline:
            raise ValueError(f"Il file è ancora in copia: {waiting[0].name} sta cambiando. Aspetta che finisca e riprova.")
    return {path: state for path, (state, _) in seen.items()}


def hydrate(path: Path) -> None:
    """Force cloud-backed content to be readable before accepting its hash."""
    try:
        with path.open("rb") as handle:
            while handle.read(1024 * 1024):
                pass
    except OSError as error:
        raise IngestionError(f"Non riesco ad aprire «{path.name}»: se è su un cloud scaricalo sul computer, poi riprova.") from error


def discover_recordings(
    workspace: Workspace,
    configuration: dict[str, Any],
    *,
    apply_renames: bool = False,
    now: float | None = None,
    lecture_id: str | None = None,
    persist: bool = True,
) -> list[dict[str, Any]]:
    """Inventory configured recording folders and optionally apply safe renames."""
    selected_lecture = lecture_id
    extensions = set(configuration["ingestion"]["audio_extensions"])
    stable_seconds = int(configuration["ingestion"]["stable_seconds"])
    results: list[Recording] = []
    claimed: dict[str, Path] = {}
    duplicates: set[str] = set()
    candidates: list[tuple[Path, str, int, Path]] = []

    from .capture_associations import registry, apply
    from .capture import CaptureStore
    from .recording_library import local_audio, our_folders, roots, students_own
    capture_store = CaptureStore(workspace)
    bases, ours, seen = roots(workspace), our_folders(workspace), set()
    linked = {base for base, inside in bases.items() if inside}
    links = registry(capture_store)["recordings"]
    directories = list(dict.fromkeys([*configuration["paths"]["recording_dirs"], capture_store.config()["outputDirectory"]]))
    for raw_directory in directories:
        directory = Path(raw_directory)
        if not directory.is_dir():
            if raw_directory in configuration["paths"]["recording_dirs"]:
                results.append(Recording(str(directory), "MISSING_DIRECTORY", reason="Non trovo la cartella delle registrazioni: ricollegala o scegline un’altra."))
            continue
        students = directory.resolve() in linked
        for path in [item for place in recording_folders(directory, students) for item in recording_files(place)]:
            if path in seen or not path.is_file() or path.name.startswith(".") or path.suffix.casefold() not in extensions:
                continue
            seen.add(path)
            resolved = parse_recording_name(path, configuration, use_folder=students)
            sidecar_path = Path(str(path) + ".capture.json")
            managed_recording = False
            if sidecar_path.is_file():
                try:
                    metadata = json.loads(sidecar_path.read_text())
                    event = apply(metadata.get("event", {}), links)
                    managed_recording = bool(event.get("recordingID"))
                    if managed_recording:
                        code, number = event.get("courseCode"), event.get("lessonNumber")
                        resolved = (code, number) if code and type(number) is int else None
                except (OSError, ValueError, KeyError, TypeError):
                    resolved = None
            if selected_lecture is not None and (resolved is None or f"{resolved[0]}-L{resolved[1]:02d}" != selected_lecture):
                continue
            if resolved is None:
                results.append(Recording(str(path), "NEEDS_REVIEW", reason="Dal nome non si capisce di quale corso e lezione sia: associala tu."))
                continue
            course_code, lesson_number = resolved
            lecture_id = f"{course_code}-L{lesson_number:02d}"
            target = path if managed_recording or students or students_own(path.resolve(), bases, ours) else path.with_name(f"{course_code}_L{lesson_number:02d}{path.suffix.casefold()}")
            if lecture_id in claimed:
                duplicates.add(lecture_id)
                results.append(Recording(str(path), "NEEDS_REVIEW", lecture_id, course_code, lesson_number, target.name, reason=f"C’è un’altra registrazione della stessa lezione, «{claimed[lecture_id].name}»: scegli quale usare."))
                continue
            claimed[lecture_id] = path
            candidates.append((path, course_code, lesson_number, target))

    for path, course_code, lesson_number, target in candidates:
        lecture_id = f"{course_code}-L{lesson_number:02d}"
        if lecture_id in duplicates:
            results.append(Recording(str(path), "NEEDS_REVIEW", lecture_id, course_code, lesson_number, target.name, reason="Questa lezione ha più di una registrazione: scegli quale usare."))
            continue
        if selected_lecture is None and not local_audio(path):  # Asked for by its lesson, it is downloaded: see `hydrate`.
            results.append(Recording(str(path), "WAITING_DOWNLOAD", lecture_id, course_code, lesson_number, target.name, reason="L’audio è ancora nel cloud: scaricalo sul computer, poi riprova."))
            continue
        if not is_stable(path, stable_seconds, now=now):
            results.append(Recording(str(path), "WAITING_DOWNLOAD", lecture_id, course_code, lesson_number, target.name, reason="Il file è ancora in copia: riprova tra qualche secondo."))
            continue
        if path != target and target.exists():
            results.append(Recording(str(path), "NEEDS_REVIEW", lecture_id, course_code, lesson_number, target.name, reason="C’è già un file con il nome che spetta a questa registrazione: scegli quale usare."))
            continue
        accepted = path
        status = "DISCOVERED"
        if path != target:
            status = "RENAME_AVAILABLE"
            if apply_renames:
                path.rename(target)
                accepted = target
                status = "RENAMED"
        hydrate(accepted)
        metadata_path = accepted.with_suffix(accepted.suffix + ".capture.json")
        metadata = {}
        if metadata_path.is_file():
            try:
                metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                metadata = {"partial": True, "reason": "ascoltala prima di usarla"}
        partial = metadata.get("partial") if metadata else None
        reason = ("La registrazione potrebbe essere incompleta: " + str(metadata.get("reason", "ascoltala prima di usarla"))) if partial else None
        results.append(Recording(str(accepted), status, lecture_id, course_code, lesson_number, target.name, file_sha256(accepted), reason=reason, partial=partial))

    payload = [item.payload() for item in sorted(results, key=lambda item: (item.lecture_id or "", item.path))]
    if persist:
        atomic_json_write(workspace.state_dir / "recordings.json", {"recordings": payload})
    return payload


def recording_for_lecture(inventory: list[dict[str, Any]], lecture_id: str) -> Path | None:
    accepted = [
        Path(item["path"])
        for item in inventory
        if item.get("lecture_id") == lecture_id and item.get("status") in {"DISCOVERED", "RENAMED", "RENAME_AVAILABLE"}
    ]
    if len(accepted) > 1:
        raise IngestionError("Questa lezione ha più di una registrazione: scegli quale usare.")
    return accepted[0] if accepted else None
