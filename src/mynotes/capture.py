"""Private calendar ingestion and control for the native menu-bar recorder.

No provider calls, transcription, or document publication occur here. The native
app owns runtime state; this module owns versioned configuration and schedules.
"""
from __future__ import annotations

import copy
from . import file_lock
import hashlib
import json
import os
import re
import shlex
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections import Counter
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from .utils import atomic_json_write, now_compact_utc
from .onboarding import runtime_home as mynotes_runtime_home
from .platform_paths import is_linux
from .process_status import probe_process
from .workspace import Workspace
from . import capture_links

LABEL = "com.gabrizanni.mynotes-capture"
RECORDER_BUSY = ("The recorder on this Mac is recording, saving audio or being updated. Nothing was changed. "
                 "Retry when it has finished; to end a recording now, use «Ferma e salva» in the menu of the microphone, at the top of the screen")
MAX_FEED_BYTES = 10 * 1024 * 1024
# How a calendar is read. `courses` and `all_timed` take every event with a time, and differ in what is recorded of it:
# the lessons of the courses, or everything. `mapped` takes only the titles of its rules, each with its first number.
COMPLETE_MODES = ("courses", "all_timed")
IMPORT_MODES = ("mapped", *COMPLETE_MODES)


class CaptureError(ValueError):
    """A capture operation could not be safely completed."""

    in_plain_words = "Questa modifica alle registrazioni o al calendario non è riuscita, e non ho cambiato nulla. Aggiorna la pagina e riprova."


def read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return copy.deepcopy(default)
    return json.loads(path.read_text(encoding="utf-8"))


def timestamp(value: str | datetime, timezone: str | None = None) -> datetime:
    if not isinstance(value, (str, datetime)):
        raise CaptureError("Event times must be date-time strings")
    result = datetime.fromisoformat(value.replace("Z", "+00:00")) if isinstance(value, str) else value
    if result.tzinfo is None:
        if not timezone:
            raise CaptureError("An explicit event timezone is required")
        zone = ZoneInfo(timezone)
        first, second = result.replace(tzinfo=zone, fold=0), result.replace(tzinfo=zone, fold=1)
        if first.utcoffset() != second.utcoffset():
            raise CaptureError("Questo orario non esiste, o esiste due volte, per il cambio dell’ora: spostalo di un’ora.")
        result = first
    return result.astimezone(UTC)


def iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def runtime_home() -> Path:
    if os.name == "nt" or is_linux():
        return Path(os.environ.get("MYNOTES_CAPTURE_HOME", str(mynotes_runtime_home() / "Capture"))).expanduser()
    return Path(os.environ.get("MYNOTES_CAPTURE_HOME", str(service_home()))).expanduser()


def service_home() -> Path:
    """Where the macOS login recorder keeps its locks: launchd starts it without MYNOTES_CAPTURE_HOME."""
    return Path.home() / "Library/Application Support/MyNotes/Capture"


def stable_python(python: Path) -> Path:
    """`<app>/current/…/python` for an installed `<app>/versions/<v>/…/python` that `current` selects.

    setup_runtime.py installs each version under `versions/<v>` and switches
    the `current` symlink atomically, so a unit that names `current` runs the
    new version after an update without being rewritten. A source checkout or
    a version that `current` does not select keeps its own path.
    """
    for version in python.parents:
        if version.parent.name != "versions":
            continue
        current = version.parent.parent / "current"
        candidate = current / python.relative_to(version)
        try:
            if current.is_symlink() and current.resolve() == version.resolve() and candidate.is_file():
                return candidate
        except OSError:
            pass
        break
    return python


class CaptureStore:
    def __init__(self, workspace: Workspace):
        self.workspace = workspace.require()
        self.config_path = workspace.config_dir / "capture.json"
        self.directory = workspace.state_dir / "capture"
        self.schedule_path = self.directory / "schedule.json"
        self.runtime_path = self.directory / "runtime.json"

    @contextmanager
    def lock(self):
        self.directory.mkdir(parents=True, exist_ok=True)
        with (self.directory / "control.lock").open("a+") as handle:
            file_lock.flock(handle.fileno(), file_lock.LOCK_EX)
            yield

    def config(self) -> dict:
        key = hashlib.sha256(str(self.workspace.root).encode()).hexdigest()[:24]
        return read_json(self.config_path, {
            "schemaVersion": 1, "revision": 0, "enabled": False, "paused": False,
            "refreshHours": 6, "recordBeforeSeconds": 0, "recordAfterSeconds": 120,
            "outputDirectory": str(self.workspace.root / "recordings/capture"),
            "stageDirectory": str(runtime_home() / "workspaces" / key / "staging"),
            "pythonExecutable": sys.executable, "courseCodes": [], "sources": [],
        })

    def schedule(self) -> dict:
        return read_json(self.schedule_path, {"schemaVersion": 1, "revision": 0, "events": []})

    def source_events(self) -> list[dict]:
        return read_json(self.directory / "source-events.json", self.schedule())["events"]

    def save(self, path: Path, payload: dict) -> None:
        old = read_json(path)
        if old is not None:
            atomic_json_write(self.directory / "history" / f"{now_compact_utc()}-{path.name}", old)
        payload["revision"] = (old or {}).get("revision", 0) + 1
        atomic_json_write(path, payload)

    def save_config(self, config: dict) -> None:
        config["courseCodes"] = sorted(c["code"] for c in self.workspace.configuration_store().load()["courses"])
        config["pythonExecutable"] = str(stable_python(Path(sys.executable)))  # The recorder goes on with the new version after an update.
        self.save(self.config_path, config)

    def prepare(self) -> None:
        """The two files a recorder reads: who has no calendar tries the microphone and records too."""
        with self.lock():
            if not self.config_path.exists():
                self.save_config(self.config())
            if not self.schedule_path.exists():
                self.save_schedule(self.source_events(), self.config())

    def effective(self, events: list[dict], changes: dict, config: dict) -> list[dict]:
        """Calendar events with their lesson's course and number, then the local changes: what recorder and pages show."""
        from .capture_associations import project_events
        from .capture_calendar import leave_out_what_is_no_lesson
        from .capture_dashboard import apply_local_changes
        from .lesson_registry import project_events as lesson_events
        config["courseCodes"] = sorted(c["code"] for c in self.workspace.configuration_store().load()["courses"])
        projected = lesson_events(self.workspace, project_events(self, events))
        by_hand = [lesson_number(event) != lesson_number(source) for event, source in zip(projected, events)]
        taken = {lesson_number(event) for event, chosen in zip(projected, by_hand) if chosen and event["eligibility"] != "CANCELLED"}
        for event, chosen in zip(projected, by_hand):
            if not chosen and event.get("recordingID") and lesson_number(event) in taken:
                event["lessonNumber"] = None
        numbers = {event["id"]: lesson_number(event) for event in self.schedule().get("events") or [] if event["eligibility"] != "CANCELLED"}
        # 0.5.0 left one number to two lessons, in conflict: it is of the one that has the audio.
        recorded = self.recorded()
        with_audio = {numbers.get(identity) for identity in recorded}
        numbers = {identity: number for identity, number in numbers.items() if identity in recorded or number not in with_audio}
        now = iso(datetime.now(UTC))
        by_choice = {identity for identity, change in changes.get("events", {}).items() if change.get("recordingEnabled") is True}
        # What was recorded stays as it was: it may still be given a course.
        over = {event["id"] for event in projected if event["id"] in recorded and event["endsAt"] <= now}
        leave_out_what_is_no_lesson(projected, config, by_choice | over)
        return apply_local_changes(projected, changes, config, numbers)

    def recorded(self) -> set[str]:
        """The events that have an audio of their own."""
        return {session["event"]["id"] for session in read_json(self.runtime_path, {}).get("sessions") or [] if session.get("outputPath")}

    def save_schedule(self, events: list[dict], config: dict, *, overrides: dict | None = None) -> None:
        from .capture_dashboard import local_changes
        effective = self.effective(events, local_changes(self) if overrides is None else overrides, config)
        self.save(self.directory / "source-events.json", {"schemaVersion": 1, "events": events})
        self.save(self.schedule_path, {"schemaVersion": 1, "events": effective})


def normalize_event(raw: dict, courses: set[str], source_id: str = "static") -> dict:
    if not isinstance(raw, dict) or not {"startsAt", "endsAt"} <= raw.keys():
        raise CaptureError("Each event needs courseCode, lessonNumber, startsAt and endsAt")
    standalone = raw.get("recordingID") is not None
    if standalone:
        if not re.fullmatch(r"[a-f0-9]{32}", str(raw["recordingID"])):
            raise CaptureError("An independent recording needs a valid recordingID")
        course, number = raw.get("courseCode"), raw.get("lessonNumber")
        if course is not None and (course not in courses or not re.fullmatch(r"[A-Z0-9]+", str(course))):
            raise CaptureError("Questo corso non c’è più: aggiorna la pagina e scegline un altro.")
        if number is not None and (type(number) is not int or not 1 <= number <= 999):
            raise CaptureError("Il numero della lezione deve essere da 1 a 999.")
        title = raw.get("title")
        if not isinstance(title, str) or not title.strip() or len(title) > 8192 or any(ord(c) < 32 for c in title):
            raise CaptureError("Dai un titolo alla registrazione, su una riga.")
    else:
        course, number = str(raw.get("courseCode", "")).upper(), raw.get("lessonNumber")
        if course not in courses or not re.fullmatch(r"[A-Z0-9]+", course):
            raise CaptureError("Event must identify one configured course")
        if type(number) is not int or not 1 <= number <= 999:
            raise CaptureError("Il numero della lezione deve essere da 1 a 999.")
    timezone = raw.get("timezone")
    if timezone:
        try:
            ZoneInfo(timezone)
        except KeyError as error:
            raise CaptureError("Questo fuso orario non è riconosciuto: sceglilo dall’elenco.") from error
    start, end = timestamp(raw["startsAt"], timezone), timestamp(raw["endsAt"], timezone)
    if end <= start or end - start > timedelta(hours=12):
        raise CaptureError("Una registrazione può durare dodici ore al massimo, e deve finire dopo l’inizio.")
    identity = raw.get("id") or (f"recording:{raw['recordingID']}" if standalone else f"{source_id}:{course}-L{number:02d}")
    if not isinstance(identity, str) or not identity or len(identity) > 2048:
        raise CaptureError("Invalid event identifier")
    eligibility = raw.get("eligibility", "SCHEDULED")
    if eligibility not in {"SCHEDULED", "CANCELLED", "NEEDS_REVIEW"}:
        raise CaptureError("Invalid event eligibility")
    result = {"id": identity, "sourceID": source_id, "courseCode": course, "lessonNumber": number,
            "startsAt": iso(start), "endsAt": iso(end), "timezone": timezone or "UTC",
            "title": str(raw.get("title", course)), "eligibility": eligibility,
            "reason": str(raw.get("reason", ""))}
    if standalone:
        result["recordingID"] = raw["recordingID"]
        result["title"] = raw["title"].strip()
    for key in ("associationState", "candidateCourses", "calendarUID", "originalOccurrence", "reasonCode"):
        if key in raw:
            result[key] = copy.deepcopy(raw[key])
    if raw.get("transcriptionLanguage") is not None:
        language = raw["transcriptionLanguage"]
        if not isinstance(language, str) or not re.fullmatch(r"auto|[a-z]{2,3}(?:-[A-Za-z]{2,4})?", language):
            raise CaptureError("Invalid transcription language")
        result["transcriptionLanguage"] = language
    return result


# The recorders name the audio after a short title: "STAT 12" becomes STAT_L12.
SHORT_TITLE = re.compile(r"([A-Z][A-Z0-9]{1,15})[ _-]+(?:L[ _-]*)?([0-9]{1,3})")


def mark_repeated_titles(events: list[dict], config: dict) -> list[dict]:
    """In a weekly "FISICA 2" the number belongs to the course, not to the lesson. Every
    occurrence would take the same audio name and the recorders would refuse them all:
    `uniqueName` asks for the name with date and identity instead.
    """
    def stem(event: dict) -> str | None:
        match, number = SHORT_TITLE.fullmatch(event["title"].strip()), lesson_number(event)
        if match and event["lessonNumber"] in (None, int(match[2])):
            return f"{match[1]}_L{int(match[2]):02d}".casefold()
        return f"{number[0]}_L{number[1]:02d}".casefold() if number else None

    counts = Counter(stem(event) for event in events if event["eligibility"] == "SCHEDULED")
    try:
        recorded = {path.stem.casefold() for path in Path(config["outputDirectory"]).iterdir() if path.suffix.casefold() in {".m4a", ".wav"}}
    except (KeyError, OSError):
        recorded = set()
    for event in events:
        event.pop("uniqueName", None)
        name = stem(event)
        if name and event.get("recordingID") and event["lessonNumber"] is None and (counts[name] > 1 or name in recorded):
            event["uniqueName"] = True
    return events


def lesson_number(event: dict) -> tuple[str, int] | None:
    return (event["courseCode"], event["lessonNumber"]) if event["courseCode"] is not None and event["lessonNumber"] is not None else None


# Why an event gives way to another one at the same time. {0} is the title of the one that is recorded.
GIVES_WAY = {
    "SAME_LESSON": "È la stessa lezione di «{0}»: si registra una volta sola.",
    "OTHER_LESSON": "Alla stessa ora si registra «{0}».",
}


def share_time(events: list[dict], config: dict) -> list[tuple[dict, dict]]:
    """One recording for the events at the same time, unless they are of two known courses: which one to attend is not ours to say."""
    calendars = [source["sourceID"] for source in config.get("sources", [])]

    def first_choice(event):
        source = event.get("sourceID")
        return (event["courseCode"] is None, source != "special", bool(event.get("recordingID")), event["startsAt"],
                calendars.index(source) if source in calendars else -1, event["id"])

    recorded, gave_way = [], []
    for event in sorted(events, key=first_choice):
        hours = event["startsAt"], event["endsAt"]
        for other in recorded:
            if other["startsAt"] >= event["endsAt"] or event["startsAt"] >= other["endsAt"]:
                continue
            same_hours, same_course = (other["startsAt"], other["endsAt"]) == hours, other["courseCode"] == event["courseCode"]
            # Two lessons that have only their number to tell them apart are two lessons.
            if event["courseCode"] is None or same_course and (same_hours or event.get("recordingID")):
                give_way(event, other, same_hours, same_course)
                gave_way.append((event, other))
                break
        else:
            recorded.append(event)
    return gave_way


def give_way(event: dict, other: dict, same_hours: bool, same_course: bool) -> None:
    from .capture_calendar import title_key
    same = same_hours and same_course and (event["courseCode"] is not None or title_key(event["title"]) == title_key(other["title"]))
    code = "SAME_LESSON" if same else "OTHER_LESSON"
    event.update(eligibility="CANCELLED", reasonCode=code, reason=GIVES_WAY[code].format(other["title"]))
    if same and other["lessonNumber"] is None:
        other["lessonNumber"] = event["lessonNumber"]
    if event.get("recordingID"):
        event["lessonNumber"] = None
    if same_course and timestamp(max(other["stopAt"], event["stopAt"])) - timestamp(min(other["recordAt"], event["recordAt"])) <= timedelta(hours=14):
        other["recordAt"], other["stopAt"] = min(other["recordAt"], event["recordAt"]), max(other["stopAt"], event["stopAt"])
        other["lastEnd"] = max(other.get("lastEnd", other["endsAt"]), event["endsAt"])


def validate_windows(events: list[dict], config: dict, numbers: dict | None = None) -> list[dict]:
    """`numbers` are the ones that the lessons had until now, by event."""
    result = copy.deepcopy(events)
    seen = set()
    for event in result:
        if event["id"] in seen:
            raise CaptureError("Duplicate event identity")
        seen.add(event["id"])
        if event["eligibility"] == "CONFLICT" or event.get("reasonCode") in GIVES_WAY:
            event["eligibility"], event["reason"] = "SCHEDULED", ""
            event.pop("reasonCode", None)
        event["recordAt"] = iso(timestamp(event["startsAt"]) - timedelta(seconds=config["recordBeforeSeconds"]))
        event["stopAt"] = iso(timestamp(event["endsAt"]) + timedelta(seconds=config["recordAfterSeconds"]))
    ordered = sorted(result, key=lambda e: (e["startsAt"], e["id"]))
    gave_way = share_time([e for e in ordered if e["eligibility"] == "SCHEDULED"], config)
    eligible = [e for e in ordered if e["eligibility"] == "SCHEDULED"]
    conflicts, numbered = set(), {}
    for i, first in enumerate(eligible):
        for second in eligible[i + 1:]:
            if second["startsAt"] >= first["endsAt"]:
                break
            conflicts.update((first["id"], second["id"]))
    calendars = [source["sourceID"] for source in config.get("sources", [])]
    now, numbers = iso(datetime.now(UTC)), numbers or {}

    def last_to_lose_it(event):
        """A lesson already begun has its recording and its notes under the number it had; then the calendar connected first."""
        begun = event["recordAt"] <= now and numbers.get(event["id"]) == lesson_number(event)
        return not begun, calendars.index(event["sourceID"]) if event.get("sourceID") in calendars else -1

    for event in sorted(eligible, key=last_to_lose_it):
        number = lesson_number(event)
        first = numbered.setdefault(number, event)
        if number is None or first is event:
            continue
        if event.get("recordingID"):
            event["lessonNumber"] = None
        elif first.get("recordingID"):  # A recorder needs the number of an event that has none.
            first["lessonNumber"], numbered[number] = None, event
        else:
            conflicts.update((first["id"], event["id"]))
    # Nothing is recorded in its place.
    conflicts.update(event["id"] for event, other in gave_way if other["id"] in conflicts and event["courseCode"] == other["courseCode"])
    for event in ordered:
        if event["id"] in conflicts:
            event["eligibility"], event["reason"] = "CONFLICT", "Overlapping lectures or duplicate course/lesson"
            event["reasonCode"] = "SCHEDULE_CONFLICT"
    playable = [e for e in eligible if e["eligibility"] == "SCHEDULED"]
    for first, second in zip(playable, playable[1:]):
        # Keep real lesson time intact. Margins alone must not create a conflict.
        if first["stopAt"] > second["startsAt"]:
            first["stopAt"] = second["startsAt"]
        if second["recordAt"] < first["endsAt"]:
            second["recordAt"] = first["endsAt"]
        if first["stopAt"] > second["recordAt"]:
            first["stopAt"] = second["recordAt"]
    for event in ordered:
        # A recorder that is opened, or loses its microphone, after the first part still has the others to record.
        last = min(event.pop("lastEnd", event["endsAt"]), event["stopAt"], iso(timestamp(event["startsAt"]) + timedelta(hours=12)))
        if event["eligibility"] == "SCHEDULED":
            event["endsAt"] = max(event["endsAt"], last)
    return mark_repeated_titles(ordered, config)


def configure(store: CaptureStore, patch: dict) -> dict:
    allowed = {"refreshHours", "recordBeforeSeconds", "recordAfterSeconds", "outputDirectory"}
    if not isinstance(patch, dict) or set(patch) - allowed:
        raise CaptureError("Supported configuration fields: " + ", ".join(sorted(allowed)))
    with store.lock():
        config = store.config()
        state = capture_status(store)
        active = state["running"] is not False and (state["runtime"].get("recording", False) or state["runtime"].get("exporting", False))
        if active and "outputDirectory" in patch:
            raise CaptureError("Ferma la registrazione prima di cambiare la cartella in cui viene salvata.")
        for key in ("recordBeforeSeconds", "recordAfterSeconds"):
            if key in patch and (type(patch[key]) is not int or not 0 <= patch[key] <= 1800):
                raise CaptureError("L’anticipo e il ritardo della registrazione possono essere da 0 a 30 minuti.")
        if "refreshHours" in patch and (type(patch["refreshHours"]) not in {int, float} or not 0.25 <= patch["refreshHours"] <= 168):
            raise CaptureError("refreshHours must be between 0.25 and 168")
        if "outputDirectory" in patch:
            patch = {**patch, "outputDirectory": str(Path(patch["outputDirectory"]).expanduser().resolve())}
        config.update(patch)
        if "refreshHours" in patch:
            sync_path = store.directory / "sync.json"
            sync_state = read_json(sync_path, {"sources": {}})
            for meta in sync_state["sources"].values():
                if meta.get("lastSuccess") and not meta.get("error"):
                    meta["nextAttempt"] = iso(timestamp(meta["lastSuccess"]) + timedelta(hours=config["refreshHours"]))
            if sync_path.exists():
                atomic_json_write(sync_path, sync_state)
        # Staging is intentionally not configurable into a synced materials folder.
        Path(config["outputDirectory"]).mkdir(parents=True, exist_ok=True)
        Path(config["stageDirectory"]).mkdir(parents=True, exist_ok=True)
        settings = store.workspace.configuration_store().load()
        if config["outputDirectory"] not in settings["paths"]["recording_dirs"]:
            settings["paths"]["recording_dirs"].append(config["outputDirectory"])
            store.workspace.configuration_store().save(settings)
        config["courseCodes"] = sorted(c["code"] for c in settings["courses"])
        store.save_schedule(store.source_events(), config)
        store.save_config(config)
        return {"status": "CONFIGURED", "revision": config["revision"], "outputDirectory": config["outputDirectory"]}


def import_schedule(store: CaptureStore, payload: Any) -> dict:
    raw_events = payload.get("events") if isinstance(payload, dict) else payload
    if not isinstance(raw_events, list):
        raise CaptureError("Supply a JSON list or an object containing events")
    from .lesson_registry import release_overrides
    release_overrides(store.workspace)
    with store.lock():
        config = store.config()
        courses = {c["code"] for c in store.workspace.configuration_store().load()["courses"]}
        incoming = [normalize_event(e, courses) for e in raw_events]
        ids = {e["id"] for e in incoming}
        old = store.source_events()
        prior = {e["id"]: e for e in old}
        for event in incoming:
            previous = prior.get(event["id"])
            if previous and (event["courseCode"], event["lessonNumber"]) != (previous["courseCode"], previous["lessonNumber"]):
                raise CaptureError("An existing event cannot be renumbered")
        retained = [e for e in old if e["sourceID"] != "static"]
        retained += [{**e, "eligibility": "CANCELLED", "reason": "Removed from static timetable"}
                     for e in old if e["sourceID"] == "static" and e["id"] not in ids]
        store.save_schedule(retained + incoming, config)
        store.save_config(config)
        return {"status": "IMPORTED", "events": len(incoming), "revision": store.schedule()["revision"]}


def prepare_source(store: CaptureStore, source: dict) -> dict:
    if not isinstance(source, dict) or not {"url", "timezone", "periodStart", "periodEnd"} <= source.keys():
        raise CaptureError("Subscription needs url, timezone, periodStart and periodEnd")
    source = copy.deepcopy(source)
    source_id = source.get("sourceID") or uuid.uuid4().hex
    url = capture_links.resolve(source.get("url", ""))
    # A calendar address is the one way out to any site. A source must not choose it through the assistant
    # panel, where nobody approves commands; a calendar the student already connected stays editable.
    if os.environ.get("MYNOTES_ASSISTANT_PANEL") == "1" and url not in {item["url"] for item in store.config()["sources"]}:
        raise capture_links.CalendarLinkError("APP_ONLY")
    parsed = urllib.parse.urlsplit(url)
    timezone = source.get("timezone")
    if not timezone:
        raise CaptureError("Provide the calendar timezone")
    try:
        ZoneInfo(timezone)
    except KeyError as error:
        raise CaptureError("Il fuso orario di questo calendario non è riconosciuto: sceglilo dall’elenco.") from error
    start, end = timestamp(source["periodStart"], timezone), timestamp(source["periodEnd"], timezone)
    if not start < end or end - start > timedelta(days=550):
        raise CaptureError("Scegli un periodo di lezioni di 18 mesi al massimo, con la fine dopo l’inizio.")
    # Without a word on it: the older way for a calendar that comes with its rules, otherwise the lessons of the courses.
    mode = source.get("importMode") or ("mapped" if source.get("mappings") else "courses")
    if mode not in IMPORT_MODES:
        raise CaptureError("Unknown calendar import mode")
    if mode in COMPLETE_MODES:
        try:
            require_calendar_recordings(store)
        except CaptureError as error:
            raise capture_links.CalendarLinkError("RECORDER_INCOMPATIBLE") from error
    mappings = source.get("mappings", [])
    courses = {c["code"] for c in store.workspace.configuration_store().load()["courses"]}
    if not isinstance(mappings, list) or (mode == "mapped" and not mappings):
        raise CaptureError("Provide title-to-course mappings")
    for mapping in mappings:
        no_lesson = isinstance(mapping, dict) and mapping.get("exact") is True and mapping.get("courseCode", "") is None
        if not isinstance(mapping, dict) or not isinstance(mapping.get("match"), str) or not mapping["match"] or not no_lesson and mapping.get("courseCode") not in courses:
            raise CaptureError("Every mapping needs a title match and a configured courseCode")
        if (mode == "mapped" or "firstLesson" in mapping) and (type(mapping.get("firstLesson")) is not int or not 1 <= mapping["firstLesson"] <= 999):
            raise CaptureError("Every mapping needs an explicit firstLesson number")
    label = source.get("label", parsed.hostname)
    if not isinstance(label, str) or not label.strip() or len(label) > 200:
        raise CaptureError("Dai al calendario un nome di 200 caratteri al massimo.")
    source = {"sourceID": str(source_id), "label": label.strip(), "url": url, "timezone": timezone,
              "periodStart": iso(start), "periodEnd": iso(end), "mappings": mappings, "importMode": mode}
    return source


def check_source_replacement(store: CaptureStore, current: dict | None, source: dict, metadata: dict) -> None:
    if not current or current["url"] == source["url"]:
        return
    try:
        same_url = capture_links.resolve(current["url"]) == source["url"]
    except capture_links.CalendarLinkError:
        same_url = False
    same_google = capture_links.google_identity(current["url"])
    if same_url or (same_google and same_google == capture_links.google_identity(source["url"])):
        return
    populated = any(e["sourceID"] == source["sourceID"] for e in store.source_events())
    if not populated and not metadata.get("lastSuccess"):
        return
    raise capture_links.CalendarLinkError("SOURCE_CHANGED")


def with_source(sources: list[dict], source: dict) -> list[dict]:
    """A calendar that is connected again keeps its place: of a lesson that two have, the first one's is recorded."""
    if source["sourceID"] not in {item["sourceID"] for item in sources}:
        return [*sources, source]
    return [source if item["sourceID"] == source["sourceID"] else item for item in sources]


def subscribe(store: CaptureStore, source: dict) -> dict:
    try:
        source = prepare_source(store, source)
    except capture_links.CalendarLinkError as error:
        raise CaptureError(str(error)) from error
    source_id = source["sourceID"]
    with store.lock():
        config = store.config()
        current = next((s for s in config["sources"] if s["sourceID"] == source_id), None)
        path = store.directory / "sync.json"
        metadata = read_json(path, {"sources": {}})
        check_source_replacement(store, current, source, metadata["sources"].get(source_id, {}))
        sources = with_source(config["sources"], source)
        if len(sources) > 10:
            raise CaptureError("Puoi collegare dieci calendari al massimo: scollegane uno, poi riprova.")
        if current and current != source:
            metadata["sources"].pop(source_id, None)
            atomic_json_write(path, metadata)
        config["sources"] = sources
        store.save_config(config)
        return {"status": "SUBSCRIBED", "sourceID": source_id}


def set_import_mode(store: CaptureStore, source_id: str, mode: str) -> dict:
    """What is recorded of a calendar changes at once, also without a network: a complete one is read the same way.

    `refresh` is true when it has to be read again, to or from the older `mapped`: the next refresh does it by itself.
    """
    if mode not in IMPORT_MODES:
        raise CaptureError("Unknown calendar import mode")
    with store.lock():
        config = store.config()
        source = next((s for s in config["sources"] if s["sourceID"] == source_id), None)
        if source is None:
            raise CaptureError("Questo calendario non è più collegato: aggiorna la pagina.")
        before = source.get("importMode", "mapped")
        if mode == "mapped":
            prepare_source(store, {**source, "importMode": mode})  # It needs a course and a first number for every rule.
        elif before == "mapped":
            require_calendar_recordings(store)
        # The student has been asked: an `all_timed` calendar that they want is not asked about again.
        source.update(importMode=mode, modeChosen=True)
        store.save_schedule(store.source_events(), config)
        store.save_config(config)
    return {"status": "UPDATED", "sourceID": source_id, "importMode": mode, "refresh": mode != before and "mapped" in {mode, before}}


def recognition_key(details: list[dict]) -> str:
    return hashlib.sha256(json.dumps([
        {key: c.get(key) for key in ("code", "name", "aliases")}
        for c in details], sort_keys=True).encode()).hexdigest()


def projection_key(source: dict, details: list[dict]) -> str:
    """HTTP freshness does not imply that local interpretation is unchanged: a new version reads every calendar again."""
    policy = {key: source.get(key) for key in ("mappings", "importMode", "timezone", "periodStart", "periodEnd")}
    if policy["importMode"] in COMPLETE_MODES:
        policy["importMode"] = "all_timed"  # Read the same way: only what is recorded of it differs.
    return hashlib.sha256(json.dumps({"version": 3, "recognition": recognition_key(details), "policy": policy}, sort_keys=True).encode()).hexdigest()


def project_calendar(data: bytes, source: dict, old: list[dict], details: list[dict], now: datetime | None = None) -> tuple[list[dict], dict]:
    capture_links.validate_body(data, source["url"])
    summary = {}
    try:
        events = calendar_events(data, source, old, {c["code"] for c in details}, course_details=details, report=summary, now=now)
    except (ValueError, KeyError, TypeError) as error:
        raise capture_links.CalendarLinkError("INVALID_CALENDAR") from error
    if not summary:
        summary = {"imported": len(events), "recognizedCourses": len({e["courseCode"] for e in events if e.get("courseCode")}),
                   "pending": 0, "excluded": 0, "issues": []}
    return events, summary


def connect(store: CaptureStore, raw: dict) -> dict:
    """Verify once before publishing; reproject against current state under lock."""
    source = None
    try:
        try:
            source = prepare_source(store, raw)
        except CaptureError as error:
            raise capture_links.CalendarLinkError("INVALID_SOURCE") from error
        # No subscription/schedule writes and no calendar lock during network I/O.
        data, headers = download(source, {})
        if data is None:
            raise capture_links.CalendarLinkError("INVALID_CALENDAR")
        project_calendar(data, source, [], store.workspace.configuration_store().load()["courses"])
        from .lesson_registry import release_overrides
        release_overrides(store.workspace)
        with store.lock():
            config = store.config()
            current = next((s for s in config["sources"] if s["sourceID"] == source["sourceID"]), None)
            metadata = read_json(store.directory / "sync.json", {"sources": {}})
            check_source_replacement(store, current, source, metadata["sources"].get(source["sourceID"], {}))
            sources = with_source(config["sources"], source)
            if len(sources) > 10:
                raise capture_links.CalendarLinkError("INVALID_SOURCE")
            if source["importMode"] in COMPLETE_MODES:
                try:
                    require_calendar_recordings(store)
                except CaptureError as error:
                    raise capture_links.CalendarLinkError("RECORDER_INCOMPATIBLE") from error
            details = store.workspace.configuration_store().load()["courses"]
            old = store.source_events()
            from .capture_associations import project_events
            imported, summary = project_calendar(data, source, project_events(store, old), details)
            events = [e for e in old if e["sourceID"] != source["sourceID"]] + imported
            now = datetime.now(UTC)
            metadata["sources"][source["sourceID"]] = success_metadata(source, headers, details, summary, now, config)
            config["sources"] = sources
            config["courseCodes"] = sorted(c["code"] for c in details)
            store.save_schedule(events, config)
            atomic_json_write(store.directory / "sync.json", metadata)
            store.save_config(config)  # Notify only after the effective schedule is ready.
        count = summary.get("imported", len(imported))
        message = f"Calendario collegato: {count} {'evento' if count == 1 else 'eventi'} nel periodo selezionato."
        left_out = [issue["reason"] for issue in summary.get("issues", []) if issue["code"] != "ALL_DAY_EVENT"]
        if left_out:
            message += f" Eventi che non si possono registrare: {len(left_out)}. {Counter(left_out).most_common(1)[0][0]}"
        elif count == 0:
            message += " Il calendario è valido, ma non contiene lezioni nel periodo scelto."
        if count and source["importMode"] == "courses":
            lessons = count - summary["pending"]
            message += (" Nessuno ha il nome di un tuo corso: per ora non se ne registra nessuno." if lessons == 0
                        else f" Si registrano solo le lezioni dei tuoi corsi: {lessons}.")
        return {"status": "CONNECTED", "sourceID": source["sourceID"], "summary": summary, "message": message}
    except Exception as error:
        return {"status": "FAILED", **capture_links.diagnostic(error, source["url"] if source else "")}


def success_metadata(source, headers, details, summary, now, config):
    return {**{k: headers[k] for k in ("etag", "lastModified") if k in headers}, "feedURLHash": hashlib.sha256(source["url"].encode()).hexdigest(),
            "recognitionKey": recognition_key(details), "projectionKey": projection_key(source, details), "summary": summary,
            "lastSuccess": iso(now), "lastAttempt": iso(now), "error": None,
            "nextAttempt": iso(now + timedelta(hours=config["refreshHours"]))}


def download(source: dict, metadata: dict) -> tuple[bytes | None, dict]:
    headers = {"User-Agent": "MyNotes-Capture/1", "Accept": "text/calendar"}
    for key, header in (("etag", "If-None-Match"), ("lastModified", "If-Modified-Since")):
        if metadata.get(key):
            headers[header] = metadata[key]
    class CalendarRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, redirect_headers, newurl):
            if urllib.parse.urlsplit(newurl).scheme != "https":
                raise capture_links.CalendarLinkError("INSECURE_REDIRECT")
            return super().redirect_request(req, fp, code, msg, redirect_headers, newurl)
    opener = urllib.request.build_opener(CalendarRedirect())
    try:
        with opener.open(urllib.request.Request(source["url"], headers=headers), timeout=20) as response:
            if urllib.parse.urlsplit(response.url).scheme != "https":
                raise capture_links.CalendarLinkError("INSECURE_REDIRECT")
            data = response.read(MAX_FEED_BYTES + 1)
            if len(data) > MAX_FEED_BYTES:
                raise capture_links.CalendarLinkError("FEED_TOO_LARGE")
            return data, {"etag": response.headers.get("ETag"), "lastModified": response.headers.get("Last-Modified")}
    except urllib.error.HTTPError as error:
        if error.code == 304:
            return None, metadata
        raise


def teaching_period(source: dict) -> tuple[datetime, datetime]:
    """The instants between which a calendar is read. An end at midnight is a day that the student chose, and counts whole."""
    start, end = timestamp(source["periodStart"]), timestamp(source["periodEnd"])
    last = end.astimezone(ZoneInfo(source["timezone"]))
    if (last.hour, last.minute, last.second) == (0, 0, 0):
        end = (last + timedelta(days=1)).astimezone(UTC)
    return start, end


def calendar_events(data: bytes, source: dict, old: list[dict], courses: set[str], *, course_details=None, report=None, now=None) -> list[dict]:
    if source.get("importMode", "mapped") in COMPLETE_MODES:
        from .capture_calendar import all_timed_events
        return all_timed_events(data, source, old, courses, course_details=course_details, report=report, now=now)
    import icalendar
    import recurring_ical_events

    calendar = icalendar.Calendar.from_ical(data)
    if calendar.name != "VCALENDAR":
        raise CaptureError("A questo indirizzo non c’è un calendario: copia il link di sottoscrizione iCal.")
    # Reject malformed components instead of silently removing scheduled lectures.
    if any(component.errors for component in calendar.walk()):
        raise CaptureError("Questo calendario ha dati che non si leggono: scaricalo di nuovo, oppure copia il link di sottoscrizione iCal.")
    start, end = teaching_period(source)
    from .capture_calendar import include_last_day, prepare_event_timezones
    for component in calendar.walk("VEVENT"):
        if any(m["match"].casefold() in str(component.get("SUMMARY", "")).casefold() for m in source["mappings"]):
            include_last_day(component, prepare_event_timezones(component, source["timezone"]))
    expanded = recurring_ical_events.of(calendar).between(start, end)
    recurring_uids = {str(e.get("UID", "")) for e in calendar.walk("VEVENT") if "RRULE" in e or "RDATE" in e}
    previous = {e["id"]: e for e in old}
    max_numbers = {course: max((e["lessonNumber"] for e in old if e["courseCode"] == course and type(e["lessonNumber"]) is int), default=0) for course in courses}
    events = []
    cancelled_uids = {str(e.get("UID", "")) for e in calendar.walk("VEVENT")
                      if str(e.get("STATUS", "")).upper() == "CANCELLED" and "RECURRENCE-ID" not in e}
    cancelled_instances = {(str(e.get("UID", "")), iso(timestamp(e["RECURRENCE-ID"].dt, source["timezone"])))
                           for e in calendar.walk("VEVENT") if str(e.get("STATUS", "")).upper() == "CANCELLED" and "RECURRENCE-ID" in e}
    for component in sorted(expanded, key=lambda c: timestamp(c.decoded("DTSTART"), source["timezone"]) if isinstance(c.decoded("DTSTART"), datetime) else datetime.min.replace(tzinfo=UTC)):
        title = str(component.get("SUMMARY", ""))
        matched = [m for m in source["mappings"] if m["match"].casefold() in title.casefold()]
        if not matched:
            continue
        dtstart = component.decoded("DTSTART")
        dtend = component.decoded("DTEND", None)
        if not isinstance(dtstart, datetime) or not isinstance(dtend, datetime):
            raise CaptureError("Gli eventi che durano tutto il giorno non si possono registrare: scegli lezioni con un’ora di inizio e di fine.")
        uid = str(component.get("UID", ""))
        if not uid:
            raise CaptureError("Gli eventi di questo calendario non si distinguono l’uno dall’altro: usa il link di sottoscrizione iCal.")
        original = component.decoded("RECURRENCE-ID", dtstart)
        occurrence = iso(timestamp(original, source["timezone"])) if str(component.get("UID", "")) in recurring_uids else "single"
        identity = source["sourceID"] + ":" + uid + ":" + occurrence
        prior = previous.get(identity)
        mapping = matched[0]
        course = prior["courseCode"] if prior else mapping["courseCode"]
        official = re.search(r"\b(?:L|Lesson\s*|Lecture\s*|Lezione\s*)(\d{1,3})\b", title, re.I)
        number = prior["lessonNumber"] if prior else (int(official[1]) if official else max(max_numbers[course] + 1, mapping["firstLesson"]))
        max_numbers[course] = max(max_numbers[course], number)
        eligibility, reason = "SCHEDULED", ""
        if len(matched) != 1:
            eligibility, reason = "NEEDS_REVIEW", "Title matches multiple mappings"
        if str(component.get("STATUS", "")).upper() == "CANCELLED" or uid in cancelled_uids or (uid, iso(timestamp(original, source["timezone"]))) in cancelled_instances:
            eligibility, reason = "CANCELLED", "Calendar cancellation"
        raw = {"id": identity, "courseCode": course, "lessonNumber": number, "startsAt": dtstart,
               "endsAt": dtend, "timezone": prepare_event_timezones(component, source["timezone"]), "title": title, "eligibility": eligibility, "reason": reason}
        event = normalize_event(raw, courses, source["sourceID"])
        events.append(event)
    ids = {e["id"] for e in events}
    for event in old:
        if event["sourceID"] != source["sourceID"] or event["id"] in ids:
            continue
        source_uid = event.get("calendarUID")
        is_cancelled = source_uid in cancelled_uids or (source_uid, event.get("originalOccurrence")) in cancelled_instances
        retained = {**event, "eligibility": "CANCELLED" if is_cancelled else "NEEDS_REVIEW",
                    "reason": "Calendar cancellation" if is_cancelled else "Event disappeared from calendar; verify before recording",
                    "reasonCode": "CALENDAR_CANCELLED" if is_cancelled else "EVENT_DISAPPEARED"}
        events.append(retained)
    # Store source identity separately, so UID values containing colons stay valid.
    components_by_id = {}
    for component in expanded:
        if "UID" not in component or "DTSTART" not in component:
            continue
        original = component.decoded("RECURRENCE-ID", component.decoded("DTSTART"))
        if not isinstance(original, datetime):
            continue
        occurrence = iso(timestamp(original, source["timezone"])) if str(component.get("UID", "")) in recurring_uids else "single"
        components_by_id[source["sourceID"] + ":" + str(component["UID"]) + ":" + occurrence] = (str(component["UID"]), iso(timestamp(original, source["timezone"])))
    for event in events:
        if event["id"] in components_by_id:
            event["calendarUID"], event["originalOccurrence"] = components_by_id[event["id"]]
    return events


def emptied(before: list[dict], after: list[dict], now: datetime) -> bool:
    """Every lesson still to come disappeared at once: in an empty file, a fault of the calendar rather than a change of the timetable."""
    def ahead(events):
        return [event for event in events if timestamp(event["endsAt"]) > now]
    lessons = {event["id"] for event in ahead(before) if event["eligibility"] in {"SCHEDULED", "CONFLICT"}}
    return bool(lessons) and all(event.get("reasonCode") == "EVENT_DISAPPEARED" for event in ahead(after)
                                 if event["id"] in lessons or event["eligibility"] in {"SCHEDULED", "CONFLICT"})


def sync(store: CaptureStore, *, if_due: bool = False, now: datetime | None = None, source_id: str | None = None) -> dict:
    now = now or datetime.now(UTC)
    from .lesson_registry import release_overrides
    release_overrides(store.workspace)
    with store.lock():
        config = store.config()
        events = store.source_events()
        if source_id is not None and not any(s["sourceID"] == source_id for s in config["sources"]):
            raise CaptureError("Questo calendario non è più collegato: aggiorna la pagina.")
        path = store.directory / "sync.json"
        metadata = read_json(path, {"sources": {}})
        course_details = store.workspace.configuration_store().load()["courses"]
        courses = {c["code"] for c in course_details}
        reports = []
        for source in config["sources"]:
            if source_id is not None and source["sourceID"] != source_id:
                continue
            calendar_id = source["sourceID"]
            meta = metadata["sources"].get(calendar_id, {})
            desired_projection = projection_key(source, course_details)
            interpretation_changed = meta.get("projectionKey") != desired_projection
            new_interpretation = meta.get("attemptProjectionKey", meta.get("projectionKey")) != desired_projection
            if if_due and not new_interpretation and (timestamp(meta["nextAttempt"]) > now if meta.get("nextAttempt")
                           else meta.get("retryable") is False and not meta.get("lastSuccess")):
                continue
            resolved = None
            try:
                resolved = {**source, "url": capture_links.resolve(source["url"])}
                if source.get("importMode") in COMPLETE_MODES:
                    try:
                        require_calendar_recordings(store)
                    except CaptureError as error:
                        raise capture_links.CalendarLinkError("RECORDER_INCOMPATIBLE") from error
                url_hash = hashlib.sha256(resolved["url"].encode()).hexdigest()
                changed_url = (source["url"] != resolved["url"] or
                               (meta.get("feedURLHash") is not None and meta["feedURLHash"] != url_hash))
                validators = {} if changed_url or interpretation_changed else meta
                data, headers = download(resolved, validators)
                summary = meta.get("summary")
                if data is None and (not meta.get("lastSuccess") or interpretation_changed or changed_url):
                    raise capture_links.CalendarLinkError("INVALID_CALENDAR")
                if data is not None:
                    # Explicit event links are authoritative for legacy
                    # destinations too. Validate their effective course, not an
                    # obsolete source snapshot which is projected only later.
                    from .capture_associations import project_events
                    imported, summary = project_calendar(data, resolved, project_events(store, events), course_details, now)
                    if (meta.get("lastSuccess") and b"BEGIN:VEVENT" not in data.upper()
                            and emptied([e for e in events if e["sourceID"] == calendar_id], imported, now)):
                        raise capture_links.CalendarLinkError("CALENDAR_EMPTY")
                    candidate = [e for e in events if e["sourceID"] != calendar_id] + imported
                    validate_windows(candidate, config)
                    events = candidate
                meta = success_metadata(resolved, headers, course_details, summary, now, config)
                source["url"] = resolved["url"]
                reports.append({"sourceID": calendar_id, "status": "UNCHANGED" if data is None else "UPDATED", "summary": summary})
            except Exception as error:
                detail = capture_links.diagnostic(error, resolved["url"] if resolved else "")
                # A link that worked is not wrong because a public Wi-Fi answered with its
                # login page: look again at the next refresh, or new lessons never arrive.
                wait = (timedelta(minutes=15) if detail["retryable"]
                        else timedelta(hours=config["refreshHours"]) if meta.get("lastSuccess") else None)
                meta = {**meta, **detail, "lastAttempt": iso(now), "error": detail["code"],
                        "attemptProjectionKey": desired_projection,
                        "nextAttempt": iso(now + wait) if wait else None}
                reports.append({"sourceID": calendar_id, "status": "FAILED", "error": detail["code"], **detail})
            metadata["sources"][calendar_id] = meta
        courses_changed = sorted(courses) != config["courseCodes"]
        config["courseCodes"] = sorted(courses)
        if reports:
            store.save_schedule(events, config)
            atomic_json_write(path, metadata)
        if reports or courses_changed:
            # Wake the native watcher after publishing all calendar changes.
            store.save_config(config)
        failed = [r for r in reports if r["status"] == "FAILED"]
        output = {"status": "SYNC_FAILED" if failed else "SYNCED", "sources": reports}
        if failed:
            output["message"] = failed[0]["message"]
        return output


def capture_status(store: CaptureStore) -> dict:
    runtime = read_json(store.runtime_path, {})
    running: bool | None = False
    process_check = "CHECKED"
    if runtime.get("pid") and runtime.get("updatedAt"):
        try:
            probe_process(int(runtime["pid"]))
            running = datetime.now(UTC) - timestamp(runtime["updatedAt"]) < timedelta(seconds=90)
        except PermissionError:
            # Provider sandboxes can deny process probes even when the app runs.
            running = None
            process_check = "UNAVAILABLE"
        except (OSError, ValueError):
            pass
    config = store.config()
    return {"workspace": str(store.workspace.root), "enabled": config["enabled"], "paused": config["paused"],
            "running": running, "processCheck": process_check,
            "recording": bool(runtime.get("recording")) if running else (False if running is False else None), "runtime": runtime,
            "sync": read_json(store.directory / "sync.json", {"sources": {}}),
            "pendingRequests": [p.stem for p in sorted((store.directory / "requests").glob("*.json"))]}


def recorder_is_off(store: CaptureStore) -> bool:
    """Nobody is there to answer. A recorder that has not written for a while, as after a sleep, can still be asked."""
    try:
        probe_process(int(read_json(store.runtime_path, {})["pid"]))
    except PermissionError:
        return False
    except (KeyError, TypeError, ValueError, OSError):
        return True
    return False


def request(store: CaptureStore, action: str, payload: dict | None = None, *, wait_seconds: float = 10) -> dict:
    request_id = uuid.uuid4().hex
    now = datetime.now(UTC)
    atomic_json_write(store.directory / "requests" / f"{request_id}.json", {
        "schemaVersion": 1, "id": request_id, "action": action, "createdAt": iso(now),
        "expiresAt": iso(now + timedelta(seconds=60)), "payload": payload or {},
    })
    deadline = time.monotonic() + wait_seconds
    while time.monotonic() < deadline:
        answer = read_json(store.directory / "responses" / f"{request_id}.json")
        if answer:
            return answer
        time.sleep(0.1)
    return {"status": "PENDING", "requestID": request_id, "message": "Il registratore non ha ancora risposto: la richiesta è partita, ma non è confermata."}


def app_path() -> Path:
    configured = os.environ.get("MYNOTES_CAPTURE_APP")
    candidates = [Path(configured).expanduser()] if configured else []
    candidates += [Path(sys.executable).parent.parent.parent.parent.parent / "current/MyNotes Capture.app",
                   Path(sys.executable).parent.parent.parent / "MyNotes Capture.app",
                   Path(__file__).resolve().parents[2] / "capture/output/MyNotes Capture.app"]
    for candidate in candidates:
        if (candidate / "Contents/MacOS/MyNotesCapture").is_file():
            return candidate.absolute()
    raise CaptureError("Il registratore di MyNotes non è installato: apri le Impostazioni e installalo, poi riprova.")


def capture_executable() -> Path:
    if sys.platform == "win32":
        from .capture_windows import executable
        return executable()
    if is_linux():
        from .capture_linux import executable
        return executable()
    return app_path() / "Contents/MacOS/MyNotesCapture"


def installed_workspace(plist_path: Path) -> str | None:
    """The workspace an installed LaunchAgent records for; None when absent or unreadable."""
    import plistlib
    from xml.parsers.expat import ExpatError
    try:
        arguments = plistlib.loads(plist_path.read_bytes())["ProgramArguments"]
        workspace = arguments[arguments.index("--workspace") + 1]
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError, ExpatError):
        return None
    return workspace if isinstance(workspace, str) and workspace else None


def is_workspace_of(store: CaptureStore, owner: str | None) -> bool:
    """The same folder, however its path is written."""
    try:
        return owner is not None and os.path.samefile(owner, store.workspace.root)
    except OSError:
        return False


def require_own_recorder(store: CaptureStore, owner: str | None) -> None:
    """There is one recorder per user: refuse to touch another workspace's, and name the way out.

    A workspace that was moved or deleted cannot be asked to disable its recorder: this one takes over.
    """
    if owner is None or is_workspace_of(store, owner) or not Workspace(Path(owner)).is_initialized():
        return
    quoted = f'"{owner}"' if os.name == "nt" else shlex.quote(owner)
    raise CaptureError(f"Il registratore di questo computer è già di un’altra cartella di lavoro di MyNotes: «{owner}». "
                       "Apri quella e disattiva la registrazione automatica, poi attivala qui. Non ho cambiato nulla."
                       ) from RuntimeError(f"mynotes capture disable --workspace {quoted}")


@contextmanager
def recorder_lease():
    """Never interrupt a recording: the recorder holds this lock while it records or saves, the installer while it updates."""
    path = service_home() / "update.lock"
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+") as lease:
        try:
            file_lock.flock(lease.fileno(), file_lock.LOCK_EX | file_lock.LOCK_NB)
        except BlockingIOError as error:
            raise CaptureError(RECORDER_BUSY) from error
        yield


def set_enabled(store: CaptureStore, enabled: bool) -> dict:
    """Turn this workspace's recorder on or off.

    There is one recorder per macOS user, and the installed plist says whose it is, because launchd runs
    exactly that. active.json only helps the installer: it is repaired here and never decides.
    """
    if sys.platform == "win32":
        from .capture_windows import set_enabled as enable_windows_capture
        return enable_windows_capture(store, enabled)
    if is_linux():
        from .capture_linux import set_enabled as enable_linux_capture
        return enable_linux_capture(store, enabled)
    import plistlib
    if sys.platform != "darwin":
        raise CaptureError("La registrazione automatica non è disponibile su questo computer. Puoi sempre importare un audio registrato altrove.")
    root = store.workspace.root
    active_path = runtime_home() / "active.json"
    plist_path = Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"
    domain = f"gui/{os.getuid()}"
    if enabled and is_workspace_of(store, installed_workspace(plist_path)) and store.config()["enabled"]:
        running = capture_status(store)["running"]
        if running is not False:
            atomic_json_write(active_path, {"workspace": str(root)})
            return {"status": "ENABLED", "alreadyRunning": running}
    with recorder_lease():
        owner = installed_workspace(plist_path)
        require_own_recorder(store, owner)
        state = capture_status(store)
        if state["running"] is not False and (state["runtime"].get("recording", False) or state["runtime"].get("exporting", False)):
            raise CaptureError(RECORDER_BUSY)  # A recorder from before the shared lock.
        was_enabled = store.config()["enabled"]
        if not enabled:
            # Otherwise nothing says that a loaded recorder is this workspace's: leave launchd alone.
            if owner is not None or was_enabled:
                subprocess.run(["launchctl", "bootout", f"{domain}/{LABEL}"], capture_output=True)
                _save_enabled(store, False)
                plist_path.unlink(missing_ok=True)
            active_path.unlink(missing_ok=True)
            return {"status": "DISABLED"}
        app = app_path()
        store.prepare()
        log_dir = runtime_home() / "logs"
        log_dir.mkdir(parents=True, exist_ok=True)
        for name in ("capture.out.log", "capture.err.log"):
            log = log_dir / name
            if log.exists() and log.stat().st_size > MAX_FEED_BYTES:
                os.replace(log, log.with_suffix(".log.1"))
        plist = {"Label": LABEL, "ProgramArguments": [str(app / "Contents/MacOS/MyNotesCapture"), "--workspace", str(root)],
                 "RunAtLoad": True, "KeepAlive": {"SuccessfulExit": False}, "ThrottleInterval": 30,
                 "StandardOutPath": str(log_dir / "capture.out.log"), "StandardErrorPath": str(log_dir / "capture.err.log")}
        plist_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = plist_path.with_suffix(".tmp")
        temporary.write_bytes(plistlib.dumps(plist))
        os.replace(temporary, plist_path)
        subprocess.run(["launchctl", "bootout", f"{domain}/{LABEL}"], capture_output=True)
        _save_enabled(store, True)
    # The lease is free again: a lesson may be on now, and the new recorder needs it to start recording.
    completed = subprocess.run(["launchctl", "bootstrap", domain, str(plist_path)], capture_output=True, text=True)
    if completed.returncode:
        _save_enabled(store, was_enabled)
        raise CaptureError("Il Mac non ha avviato il registratore. Riprova; se succede di nuovo, riavvia il Mac. Motivo: " + completed.stderr.strip())
    atomic_json_write(active_path, {"workspace": str(root)})
    return {"status": "ENABLED", "audioReadinessVerified": False}


def _save_enabled(store: CaptureStore, enabled: bool) -> None:
    with store.lock():
        config = store.config()
        config["enabled"] = enabled
        store.save_config(config)


def add_parser(subparsers) -> None:
    capture = subparsers.add_parser("capture", help="configure and control MyNotes Capture")
    commands = capture.add_subparsers(dest="capture_command", required=True)
    for name in ("configure", "import", "subscribe", "connect", "source", "schedule", "status", "dashboard", "add-lesson", "edit-lesson", "reset-lesson", "unsubscribe", "sync", "pending", "assign", "exclude-title", "add-search", "remove-search", "set-import-mode", "enable", "disable", "pause", "resume", "start", "stop", "test", "recover", "confirm-test"):
        command = commands.add_parser(name)
        command.add_argument("--workspace")
        command.add_argument("--json", action="store_true")
        if name in {"configure", "import", "subscribe", "connect", "add-lesson", "edit-lesson", "assign"}:
            command.add_argument("--file", required=name != "configure", help="private JSON input")
        if name == "confirm-test":
            command.add_argument("--audio", required=True)
            command.add_argument("--audible-confirmed", action="store_true", required=True)
        if name == "sync":
            command.add_argument("--if-due", action="store_true")
            command.add_argument("--source")
        if name == "set-import-mode":
            command.add_argument("--source", required=True)
            command.add_argument("--mode", choices=IMPORT_MODES, required=True)
        if name in {"add-search", "remove-search"}:
            command.add_argument("--source", required=True)
            command.add_argument("--text", required=True)
        if name == "add-search":
            command.add_argument("--course", required=True)
        if name == "exclude-title":
            command.add_argument("--source", required=True)
            command.add_argument("--title", required=True)
        if name in {"edit-lesson", "reset-lesson"}:
            command.add_argument("--event", required=True)
        if name in {"unsubscribe", "source"}:
            command.add_argument("--source", required=True)
        if name == "start":
            command.add_argument("--course")
            command.add_argument("--lesson", type=int)
            command.add_argument("--unassigned", action="store_true")
            command.add_argument("--title")
            command.add_argument("--language")
            command.add_argument("--duration-minutes", type=int, required=True)
        if name == "recover":
            command.add_argument("--session", help="explicit attempt ID when multiple attempts exist")
        if name in {"start", "stop", "test", "recover"}:
            command.add_argument("--wait-seconds", type=float, default=10)


def run_cli(arguments) -> int:
    store = CaptureStore(Workspace.from_value(arguments.workspace))
    action = arguments.capture_command
    if action in {"dashboard", "add-lesson", "edit-lesson", "reset-lesson", "unsubscribe"}:
        from . import capture_dashboard
        if action == "dashboard": output = capture_dashboard.dashboard(store)
        elif action == "add-lesson": output = capture_dashboard.add_lesson(store, read_json(Path(arguments.file)))
        elif action == "edit-lesson": output = capture_dashboard.edit_lesson(store, arguments.event, read_json(Path(arguments.file)))
        elif action == "reset-lesson": output = capture_dashboard.reset_lesson(store, arguments.event)
        else: output = capture_dashboard.unsubscribe(store, arguments.source)
    elif action in {"pending", "assign", "exclude-title", "add-search", "remove-search"}:
        from . import capture_associations
        if action.endswith("-search") and os.environ.get("MYNOTES_ASSISTANT_PANEL"):
            raise CaptureError("Da questo pannello la ricerca si propone soltanto: la conferma lo studente con il pulsante.")
        if action == "pending": output = capture_associations.pending(store)
        elif action == "assign": output = capture_associations.assign(store, read_json(Path(arguments.file)))
        elif action == "add-search": output = capture_associations.add_search(store, arguments.source, arguments.course, arguments.text)
        elif action == "remove-search": output = capture_associations.remove_search(store, arguments.source, arguments.text)
        else: output = capture_associations.exclude_title(store, arguments.source, arguments.title)
    elif action == "confirm-test":
        from .onboarding import confirm_capture_audio
        output = {"status": "VERIFIED", **confirm_capture_audio(store.workspace, Path(arguments.audio), audible=arguments.audible_confirmed)}
    elif action == "configure":
        output = configure(store, read_json(Path(arguments.file)) if arguments.file else {})
    elif action == "import":
        output = import_schedule(store, read_json(Path(arguments.file)))
    elif action == "connect":
        output = connect(store, read_json(Path(arguments.file)))
    elif action == "source":
        source = next((s for s in store.config()["sources"] if s["sourceID"] == arguments.source), None)
        if source is None:
            raise CaptureError("Questo calendario non è più collegato: aggiorna la pagina.")
        output = {"status": "SOURCE", "source": source}
    elif action == "subscribe":
        output = subscribe(store, read_json(Path(arguments.file)))
    elif action == "set-import-mode":
        output = set_import_mode(store, arguments.source, arguments.mode)
    elif action == "schedule":
        output = store.schedule()
    elif action == "status":
        output = capture_status(store)
    elif action == "sync":
        output = sync(store, if_due=arguments.if_due, source_id=arguments.source)
    elif action in {"enable", "disable"}:
        output = set_enabled(store, action == "enable")
    elif action in {"pause", "resume"}:
        with store.lock():
            config = store.config()
            config["paused"] = action == "pause"
            store.save_config(config)
        output = {"status": "PAUSED" if action == "pause" else "RESUMED", "activeRecordingUnaffected": True}
    else:
        payload = {}
        if action == "start":
            courses = {c["code"] for c in store.workspace.configuration_store().load()["courses"]}
            now = datetime.now(UTC)
            raw = {"courseCode": arguments.course, "lessonNumber": arguments.lesson,
                   "startsAt": now, "endsAt": now + timedelta(minutes=arguments.duration_minutes)}
            if arguments.title is not None:
                raw["title"] = arguments.title
            if arguments.language is not None:
                raw["transcriptionLanguage"] = arguments.language
            if arguments.unassigned:
                require_standalone(store)
                raw["recordingID"] = uuid.uuid4().hex
            event = normalize_event(raw, courses, "manual")
            event["recordAt"], event["stopAt"] = event["startsAt"], event["endsAt"]
            mark_repeated_titles([event], store.config())
            payload = {"event": event}
        elif action == "recover" and arguments.session:
            payload = {"sessionID": arguments.session}
        if action in {"start", "recover"} and recorder_is_off(store):
            raise CaptureError("RECORDER_OFF: Il registratore è spento: accendilo dalle Impostazioni, poi riprova. Non è partito nulla.")
        if not 0 <= arguments.wait_seconds <= 30:
            raise CaptureError("wait-seconds must be between zero and thirty")
        output = request(store, action, payload, wait_seconds=arguments.wait_seconds)
    print(json.dumps(output, ensure_ascii=False, sort_keys=True))
    return 2 if output.get("status") in {"FAILED", "REJECTED", "SYNC_FAILED", "INTERRUPTED"} else 0


def standalone_supported(store) -> bool:
    if sys.platform == "win32":
        if capture_status(store)["running"] is not False:
            return "standalone-recordings-v1" in read_json(store.runtime_path, {}).get("capabilities", [])
        from .capture_windows import installed
        return installed()
    if is_linux():
        if capture_status(store)["running"] is not False:
            return "standalone-recordings-v1" in read_json(store.runtime_path, {}).get("capabilities", [])
        from .capture_linux import installed
        return installed()
    if ("standalone-recordings-v1" in read_json(store.runtime_path, {}).get("capabilities", [])
            and capture_status(store)["running"] is True):
        return True
    import plistlib
    info = Path(sys.executable).parent.parent.parent / "MyNotes Capture.app/Contents/Info.plist"
    try:
        return "standalone-recordings-v1" in plistlib.loads(info.read_bytes()).get("MyNotesCaptureCapabilities", [])
    except (OSError, ValueError):
        return False


def require_standalone(store):
    if not standalone_supported(store):
        raise CaptureError("Aggiorna il registratore Capture per usare registrazioni senza corso. I calendari esistenti sono conservati.")


def calendar_recordings_supported(store) -> bool:
    runtime = read_json(store.runtime_path, {})
    if capture_status(store)["running"] is not False:
        return "calendar-recordings-v1" in runtime.get("capabilities", [])
    if sys.platform == "win32":
        from .capture_windows import installed
        return installed()
    if is_linux():
        from .capture_linux import installed
        return installed()
    import plistlib
    info = Path(sys.executable).parent.parent.parent / "MyNotes Capture.app/Contents/Info.plist"
    try:
        return "calendar-recordings-v1" in plistlib.loads(info.read_bytes()).get("MyNotesCaptureCapabilities", [])
    except (OSError, ValueError):
        return False


def require_calendar_recordings(store):
    if not calendar_recordings_supported(store):
        raise CaptureError("Aggiorna il registratore Capture prima di collegare un calendario completo. I calendari esistenti sono conservati.")
