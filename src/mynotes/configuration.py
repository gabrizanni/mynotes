"""Validated, versioned private configuration and resumable onboarding."""

from __future__ import annotations

import copy
import hashlib
import json
import os
import re
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Iterable

from . import file_lock
from .platform_paths import is_linux
from .refusals import Refusal, no_course
from .resources import default_configuration
from .utils import DEVICE, atomic_json_write, iso_utc, now_compact_utc, set_aside

SCHEMA_VERSION = 2

ONBOARDING_GROUPS = ("personal", "paths", "courses", "style", "providers")
COURSE_CODE_RE = re.compile(r"^[A-Z0-9]+$")
COURSE_KINDS = {"quantitative", "theoretical", "cases", "programming", "mixed"}
# The one list of what MyNotes takes as a recording: `tests/test_audio_types.py` converts a file of each.
AUDIO_TYPES = tuple(default_configuration()["ingestion"]["audio_extensions"])
QUALITY_LEVELS = {"base", "standard", "approfondito", "revisione"}
SUPPORTED_PROVIDERS = {"codex", "agy", "claude"}
STYLE_PROFILE_DEFAULTS: dict[str, Any] = {
    "writing_style": "clear_study",
    "slide_scope": "lecture",
    "list_density": "balanced",
    "image_policy": "essential",
    "image_limit": None,
    "question_count": 5,
    "recap": True,
    "recap_language": "it",
    # The Word design is specified in code, without a reference document.
    "page_size": "A4",
    "margin_cm": 1.5,
    "body_font": "Aptos",
    "heading_font": "Aptos Display",
    "body_pt": 11,
    "body_after_pt": 3,
    "body_line_spacing": 1.15,
    "lesson_heading_pt": 16,
    "section_heading_pt": 14,
    "subsection_heading_pt": 12,
    "heading_before_pt": 8,
    "heading_after_pt": 4,
    "heading_color": "0F4761",
    "accent_color": "ED7D31",
    "question_color": "4F81BD",
    "caption_color": "595959",
    "page_numbers": True,
    "page_number_position": "center",
}
EDITABLE_STYLE_FIELDS = {
    "slide_scope": {"lecture", "all_supplied"},
    "writing_style": {"clear_study", "concise", "detailed"},
    "list_density": {"balanced", "prose_first", "list_first"},
    "image_policy": {"essential", "none", "explanatory"},
    "recap_language": {"it", "en", "same_as_notes"},
}


class ConfigurationError(ValueError):
    """Raised when private configuration does not meet the stable contract."""


def clean_path(value: str) -> str:
    """Normalize pasted or Finder-quoted paths without requiring they exist."""
    stripped = value.strip()
    if len(stripped) > 1 and stripped[0] == stripped[-1] and stripped[0] in {"'", '"'}:
        stripped = stripped[1:-1]
    return str(Path(stripped).expanduser())


def provider_availability(provider: str) -> dict[str, str | bool]:
    """Report local launcher detection; never silently selects another provider."""
    if provider not in SUPPORTED_PROVIDERS:
        raise ConfigurationError(f"Unsupported provider: {provider}")
    from .providers import provider_executable
    executable = provider_executable(provider)
    return {
        "provider": provider,
        "available": executable is not None,
        "detail": executable or "local launcher not detected",
    }


def course_template() -> dict[str, Any]:
    return {
        "code": "",
        "name": "",
        "aliases": [],
        "languages": {"lesson": "en", "notes": "en"},
        "kind": "mixed",
        "instructors": [],
        "modules": [],
        "assessment": "",
        "context": "",
        "context_setup": "not_requested",
        "preparation": "",
        "difficult_topics": [],
        "folders": {
            "materials": "",
            "personal_notes": "",
            "handout": "",
            "syllabus": "",
            "recordings": "",
            "own_recordings": "",  # The same folder, when the student said that all of them are of this course.
            "transcripts": "",
        },
        # Exact per-lesson sources take precedence over filename discovery.
        # Paths remain private workspace configuration, never bundled with code.
        "lesson_sources": {},
        "files": {"personal_notes": "", "handout": ""},
        "files_explained": False,
        "publication": {"mode": "automatic"},
        "style": {},
        "preferences": {"persistent_instructions": []},
        "web_access": "disabled",
        "transcription": {
            "language": "en",
            "vocabulary": [],
            "accent": "",
            "primary_engine": "whispercpp" if os.name == "nt" or is_linux() else "argmax",
            "primary_model": "large-v3-turbo" if os.name == "nt" or is_linux() else "large-v3-v20240930_626MB",
            "secondary_engine": None,
            "secondary_model": "v2",
            "extra_pass_engine": None,
            "extra_pass_model": "mlx-community/whisper-large-v3-mlx",
            "agreement_threshold": 0.72,
            "verification_mode": "selective",
            "recovery_engine": "fluidaudio",
            "recovery_model": "v2",
            "diarization_engine": None,
            "professor_reference": "",
            "tools": {}
        },
    }


def _string_list(value: Any, field: str) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ConfigurationError(f"{field} must be a list of text values")
    return [item.strip() for item in value if item.strip()]


def instruction_map(value: Any) -> dict[str, str]:
    """Named user rules support explicit replacement and course overrides."""
    if not isinstance(value, dict) or any(
        not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}", key)
        or not isinstance(text, str) for key, text in value.items()
    ):
        raise ConfigurationError("Instructions must map short identifiers to text")
    return {key: text.strip() for key, text in value.items()}


def normalize_style_profile(value: dict[str, Any], *, partial: bool = False) -> dict[str, Any]:
    """Validate user-editable style fields; visual rules remain code-owned."""
    if not isinstance(value, dict):
        raise ConfigurationError("Style profile must be an object")
    allowed = set(EDITABLE_STYLE_FIELDS) | {"question_count", "recap", "image_limit"}
    unknown = set(value) - allowed
    if unknown:
        raise ConfigurationError(f"Unknown style profile field: {', '.join(sorted(unknown))}")
    result = {} if partial else {key: STYLE_PROFILE_DEFAULTS[key] for key in allowed}
    result.update(value)
    for key, choices in EDITABLE_STYLE_FIELDS.items():
        if key in result and (not isinstance(result[key], str) or result[key] not in choices):
            raise ConfigurationError(f"Style {key} must be one of: {', '.join(sorted(choices))}")
    if "question_count" in result and (
        type(result["question_count"]) is not int or not 1 <= result["question_count"] <= 5
    ):
        raise ConfigurationError("Le domande di ripasso possono essere da 1 a 5.")
    if "recap" in result and type(result["recap"]) is not bool:
        raise ConfigurationError("Style recap must be true or false")
    if "image_limit" in result and result["image_limit"] is not None and (
        type(result["image_limit"]) is not int or result["image_limit"] < 0
    ):
        raise ConfigurationError("Il numero massimo di immagini deve essere zero o più.")
    return result


def effective_style(configuration: dict[str, Any], course_code: str | None = None) -> dict[str, Any]:
    """Resolve the built-in study design, global choices, then course overrides."""
    profile = copy.deepcopy(STYLE_PROFILE_DEFAULTS)
    global_style = configuration.get("style", {})
    profile.update(normalize_style_profile(global_style.get("profile", {}), partial=True))
    if course_code is not None:
        code = course_code.upper()
        course = next((item for item in configuration.get("courses", []) if item["code"] == code), None)
        if course is None:
            raise ConfigurationError(no_course(code))
        overrides = {key: value for key, value in course.get("style", {}).items()
                     if key in EDITABLE_STYLE_FIELDS or key in {"question_count", "recap", "image_limit"}}
        profile.update(normalize_style_profile(overrides, partial=True))
    return profile


def check_new_code(code: str) -> None:
    """Only new courses are checked: one that already works on a Mac keeps its code."""
    if DEVICE.fullmatch(code):
        raise ConfigurationError(f"Windows non accetta «{code}» come nome di cartella: scegli un’altra sigla per il corso.")


def normalize_course(value: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ConfigurationError("A course must be an object")
    course = copy.deepcopy(course_template())
    for key, item in value.items():
        if key in course and isinstance(course[key], dict) and isinstance(item, dict):
            course[key].update(item)
        elif key in course:
            course[key] = item
    course["code"] = str(course["code"]).upper().strip()
    if not COURSE_CODE_RE.fullmatch(course["code"]):
        raise ConfigurationError("La sigla del corso può avere solo lettere maiuscole e numeri, senza spazi.")
    course["name"] = str(course["name"]).strip()
    if not course["name"]:
        raise ConfigurationError("Dai un nome al corso.")
    if not isinstance(course["context"], str):
        raise ConfigurationError("Course context must be text")
    if course["context_setup"] not in {"not_requested", "pending", "deferred", "complete"}:
        raise ConfigurationError("Invalid course context setup state")
    if course["context"].strip() and course["context_setup"] in {"pending", "deferred"}:
        course["context_setup"] = "complete"
    if "speaker_focus" in course and course["speaker_focus"] not in {"lecture", "professor"}:
        raise ConfigurationError("speaker_focus must be lecture or professor")
    course["aliases"] = _string_list(course["aliases"], "course aliases")
    course["instructors"] = _string_list(course["instructors"], "course instructors")
    course["modules"] = _string_list(course["modules"], "course modules")
    course["difficult_topics"] = _string_list(course["difficult_topics"], "course difficult topics")
    if course["kind"] not in COURSE_KINDS:
        raise ConfigurationError(f"Course kind must be one of: {', '.join(sorted(COURSE_KINDS))}")
    if not isinstance(course["languages"], dict) or not all(
        isinstance(course["languages"].get(field), str) and course["languages"][field].strip()
        for field in ("lesson", "notes")
    ):
        raise ConfigurationError("Course languages must include non-empty lesson and notes values")
    if not isinstance(course["folders"], dict):
        raise ConfigurationError("Course folders must be an object")
    # Legacy style-reference paths are ignored and removed on the next save;
    # generating notes never reads an external style document.
    course["folders"].pop("style_reference", None)
    for field in course_template()["folders"]:
        path = course["folders"].get(field, "")
        if not isinstance(path, str):
            raise ConfigurationError(f"Course folder {field} must be text")
        course["folders"][field] = clean_path(path) if path.strip() else ""
    file_settings = course.get("files")
    if not isinstance(file_settings, dict):
        raise ConfigurationError("Course files must be an object")
    for role in ("personal_notes", "handout"):
        value = file_settings.get(role, "")
        if not isinstance(value, str):
            raise ConfigurationError("Course file paths must be text")
        if value.strip():
            from .note_files import file_path
            file_settings[role] = str(file_path(value, handout=role == "handout"))
        else:
            file_settings[role] = ""
    if file_settings["personal_notes"] and file_settings["personal_notes"] == file_settings["handout"]:
        raise ConfigurationError("Il quaderno personale e il Word del corso devono essere due file diversi: scegline un altro per uno dei due.")
    if type(course.get("files_explained")) is not bool:
        raise ConfigurationError("Course files_explained must be boolean")
    if not isinstance(course.get("publication"), dict) or course["publication"].get("mode") not in {"automatic", "review"}:
        raise ConfigurationError("Publication mode must be automatic or review")
    lesson_sources = course.get("lesson_sources")
    if not isinstance(lesson_sources, dict):
        raise ConfigurationError("Course lesson_sources must be an object")
    normalized_sources: dict[str, dict[str, Any]] = {}
    for lesson, sources in lesson_sources.items():
        try:
            number = int(str(lesson).removeprefix("L").removeprefix("l"))
        except ValueError as error:
            raise ConfigurationError(f"Invalid lesson_sources key: {lesson}") from error
        if number < 1 or number > 999 or not isinstance(sources, dict):
            raise ConfigurationError(f"Invalid lesson_sources entry: {lesson}")
        materials = _string_list(sources.get("materials", []), "lesson materials")
        personal_notes = sources.get("personal_notes", "")
        if not isinstance(personal_notes, str):
            raise ConfigurationError("Lesson personal_notes must be a path or empty text")
        normalized_sources[str(number)] = {
            "materials": list(dict.fromkeys(clean_path(path) for path in materials)),
            "personal_notes": clean_path(personal_notes) if personal_notes.strip() else "",
        }
    course["lesson_sources"] = normalized_sources
    if not isinstance(course["style"], dict) or not isinstance(course["preferences"], dict):
        raise ConfigurationError("Course style and preferences must be objects")
    normalize_style_profile(
        {key: value for key, value in course["style"].items()
         if key in EDITABLE_STYLE_FIELDS or key in {"question_count", "recap", "image_limit"}},
        partial=True,
    )
    course["preferences"]["persistent_instructions"] = _string_list(
        course["preferences"].get("persistent_instructions", []),
        "course persistent instructions",
    )
    for field in ("note_instructions", "dialogue_instructions"):
        if field in course["preferences"]:
            course["preferences"][field] = instruction_map(course["preferences"][field])
    if course["web_access"] not in {"disabled", "linked_resources"}:
        raise ConfigurationError("Course web access must be disabled or linked_resources")
    if not isinstance(course["transcription"], dict):
        raise ConfigurationError("Course transcription settings must be an object")
    if not isinstance(course["transcription"].get("language"), str):
        raise ConfigurationError("Course transcription language must be text")
    course["transcription"]["vocabulary"] = _string_list(
        course["transcription"].get("vocabulary", []), "course transcription vocabulary"
    )
    transcription = course["transcription"]
    for field in (
        "primary_engine", "primary_model", "secondary_model", "extra_pass_model",
        "accent", "professor_reference",
    ):
        if not isinstance(transcription.get(field), str):
            raise ConfigurationError(f"Course transcription {field} must be text")
    for field in ("secondary_engine", "extra_pass_engine", "diarization_engine"):
        if transcription.get(field) is not None and not isinstance(transcription[field], str):
            raise ConfigurationError(f"Course transcription {field} must be text or null")
    for field, default in (("verification_mode", "selective"), ("recovery_engine", "fluidaudio"), ("recovery_model", "v2")):
        transcription.setdefault(field, default)
        if not isinstance(transcription[field], str):
            raise ConfigurationError(f"Course transcription {field} must be text")
    if transcription["verification_mode"] not in {"selective", "legacy"}:
        raise ConfigurationError("Course transcription verification_mode must be selective or legacy")
    threshold = transcription.get("agreement_threshold")
    if not isinstance(threshold, (int, float)) or not 0 <= float(threshold) <= 1:
        raise ConfigurationError("Course transcription agreement_threshold must be between 0 and 1")
    transcription["agreement_threshold"] = float(threshold)
    if not isinstance(transcription.get("tools"), dict) or not all(
        isinstance(key, str) and isinstance(value, str) for key, value in transcription["tools"].items()
    ):
        raise ConfigurationError("Course transcription tools must map names to paths")
    transcription["professor_reference"] = (
        clean_path(transcription["professor_reference"])
        if transcription["professor_reference"].strip()
        else ""
    )
    return course


def merge_course(existing: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    """Apply a course edit without dropping fields the user did not mention."""
    if not isinstance(patch, dict):
        raise ConfigurationError("Course edit must be an object")
    merged = copy.deepcopy(existing)
    for key, value in patch.items():
        if key in merged and isinstance(merged[key], dict) and isinstance(value, dict):
            if key == "preferences":
                for field, answer in value.items():
                    if field == "persistent_instructions":
                        merged[key][field] = list(dict.fromkeys(
                            _string_list(merged[key].get(field, []), field) + _string_list(answer, field)))
                    elif field in {"note_instructions", "dialogue_instructions"}:
                        merged[key].setdefault(field, {}).update(instruction_map(answer))
                    else:
                        merged[key][field] = answer
            else:
                merged[key].update(value)
        else:
            merged[key] = value
    before, now = existing.get("languages", {}).get("lesson"), (merged.get("languages") or {}).get("lesson")
    if now != before and isinstance(merged.get("transcription"), dict) and merged["transcription"].get("language") == before:
        merged["transcription"] = {**merged["transcription"], "language": now}  # The engine was told the old one.
    return normalize_course(merged)


def name_key(name: str) -> str:
    """The same for a name whatever its capitals, spaces and way of writing accents."""
    return " ".join(unicodedata.normalize("NFKC", unicodedata.normalize("NFKC", name).casefold()).split())


def keep_old_name(course: dict[str, Any], old: str, others: list[dict[str, Any]]) -> None:
    """A renamed course goes on answering to its old name: the events of the calendar still carry it.

    Never a name that it has already, nor one that a course has as name, code or alias."""
    taken = {name_key(value) for item in [course, *others] for value in [item["name"], item["code"], *item["aliases"]]}
    if name_key(old) not in taken:
        course["aliases"] = [*course["aliases"], old]


def validate_configuration(raw: dict[str, Any]) -> dict[str, Any]:
    """Return a normalized copy or fail before anything is written."""
    if not isinstance(raw, dict):
        raise ConfigurationError("Configuration must be an object")
    configuration = copy.deepcopy(raw)
    if configuration.get("workspace_schema_version") != SCHEMA_VERSION:
        raise ConfigurationError("Unsupported workspace configuration version")
    onboarding = configuration.get("onboarding")
    if not isinstance(onboarding, dict) or onboarding.get("status") not in {
        "not_started",
        "in_progress",
        "complete",
    }:
        raise ConfigurationError("Invalid onboarding state")
    completed = _string_list(onboarding.get("completed_groups", []), "completed onboarding groups")
    if any(group not in ONBOARDING_GROUPS for group in completed):
        raise ConfigurationError("Invalid completed onboarding group")
    onboarding["completed_groups"] = list(dict.fromkeys(completed))
    next_group = onboarding.get("next_group")
    if next_group is not None and next_group not in ONBOARDING_GROUPS:
        raise ConfigurationError("Invalid next onboarding group")
    personal = configuration.get("personal")
    if not isinstance(personal, dict) or not isinstance(personal.get("interface_language"), str):
        raise ConfigurationError("Personal interface language is required")
    if personal.get("primary_goal") not in {"exam", "understanding", "exercises", "work", "personal"}:
        raise ConfigurationError("Invalid primary goal")
    if not isinstance(personal.get("background", ""), str):
        raise ConfigurationError("Personal background must be text")
    if type(personal.get("background_confirmed", False)) is not bool:
        raise ConfigurationError("Background confirmation must be true or false")
    if "dialogue_instructions" in personal:
        personal["dialogue_instructions"] = instruction_map(personal["dialogue_instructions"])
    paths = configuration.get("paths")
    if not isinstance(paths, dict):
        raise ConfigurationError("Paths must be an object")
    paths["recording_dirs"] = [clean_path(path) for path in _string_list(paths.get("recording_dirs", []), "recording_dirs")]
    ingestion = configuration.setdefault("ingestion", {"stable_seconds": 90})
    if not isinstance(ingestion, dict):
        raise ConfigurationError("Ingestion settings must be an object")
    stable_seconds = ingestion.get("stable_seconds", 90)
    if not isinstance(stable_seconds, int) or stable_seconds < 0:
        raise ConfigurationError("Ingestion stable_seconds must be a non-negative integer")
    ingestion["stable_seconds"] = stable_seconds
    extensions = _string_list(ingestion.get("audio_extensions", []), "ingestion audio_extensions")
    # A workspace keeps the list of the version that made it: the types MyNotes reads today are always there.
    ingestion["audio_extensions"] = list(dict.fromkeys(
        [*AUDIO_TYPES, *(value.casefold() if value.startswith(".") else f".{value.casefold()}" for value in extensions)]))
    style = configuration.get("style")
    if not isinstance(style, dict) or style.get("quality") not in QUALITY_LEVELS:
        raise ConfigurationError("Invalid default quality")
    if not isinstance(style.get("freeform_preferences"), str):
        raise ConfigurationError("Style preferences must be text")
    if "note_instructions" in style:
        style["note_instructions"] = instruction_map(style["note_instructions"])
    # Old version-2 workspaces remain loadable; the profile is filled with
    # deterministic defaults instead of consulting any external Word file.
    style["profile"] = normalize_style_profile(style.get("profile", {}))
    providers = configuration.get("providers")
    if not isinstance(providers, dict) or not isinstance(providers.get("configured"), dict):
        raise ConfigurationError("Providers must include a configured object")
    selected = providers.get("default")
    if selected is not None and selected not in SUPPORTED_PROVIDERS:
        raise ConfigurationError("Default provider must be codex, agy, claude, or null")
    if providers.get("quota_behavior") not in {"pause_and_resume", "stop"}:
        raise ConfigurationError("Invalid quota behavior")
    for provider, options in providers["configured"].items():
        if provider not in SUPPORTED_PROVIDERS or not isinstance(options, dict):
            raise ConfigurationError("Invalid configured provider")
        if "model" in options and not isinstance(options["model"], str):
            raise ConfigurationError("Provider model must be text")
        if "effort" in options and not isinstance(options["effort"], str):
            raise ConfigurationError("Provider effort must be text")
    roles = providers.get('roles', {})
    if not isinstance(roles, dict) or set(roles) - {'chat', 'notes'}:
        raise ConfigurationError('Model roles must contain only chat and notes')
    for selection in roles.values():
        if selection is None:
            continue
        if (not isinstance(selection, dict) or set(selection) != {'provider', 'model', 'effort'}
                or not isinstance(selection['provider'], str) or selection['provider'] not in SUPPORTED_PROVIDERS
                or not isinstance(selection['model'], str) or not isinstance(selection['effort'], str)):
            raise ConfigurationError('A model role needs an agent, model and effort')
        from .models import valid_model
        if not valid_model(selection['model']) or (selection['effort'] and not re.fullmatch(r'[a-z][a-z0-9_-]{0,63}', selection['effort'])):
            raise ConfigurationError('Invalid model role selection')
    courses = configuration.get("courses")
    if not isinstance(courses, list):
        raise ConfigurationError("Courses must be a list")
    normalized_courses = [normalize_course(course) for course in courses]
    codes = [course["code"] for course in normalized_courses]
    if len(codes) != len(set(codes)):
        raise ConfigurationError("Un altro corso usa già questa sigla: scegline un’altra.")
    for course in normalized_courses:  # A name is of the course that has it: as an alias of another, the lessons would be of neither.
        others = {name_key(other["name"]) for other in normalized_courses if other is not course}
        course["aliases"] = [alias for alias in course["aliases"] if name_key(alias) not in others]
    names = [course["code"].casefold() for course in normalized_courses]
    names.extend(alias.casefold() for course in normalized_courses for alias in course["aliases"])
    if len(names) != len(set(names)):
        raise ConfigurationError("Un altro corso usa già questa sigla o questo soprannome: scegline un altro.")
    configuration["courses"] = normalized_courses
    return configuration


def merge_group_answers(configuration: dict[str, Any], group: str, answers: dict[str, Any]) -> dict[str, Any]:
    """Apply one onboarding group, retaining answers from an interrupted run."""
    if group not in ONBOARDING_GROUPS:
        raise ConfigurationError(f"Unknown onboarding group: {group}")
    if not isinstance(answers, dict):
        raise ConfigurationError("Onboarding answers must be an object")
    updated = copy.deepcopy(configuration)
    if group == "courses":
        updated["courses"] = answers.get("courses", [])
    elif group == "style":
        style_answers = {key: value for key, value in answers.items() if key != "course_profiles"}
        updated["style"].update(style_answers)
        course_profiles = answers.get("course_profiles", {})
        if not isinstance(course_profiles, dict):
            raise ConfigurationError("Course style choices must be an object")
        for code, patch in course_profiles.items():
            if not isinstance(code, str):
                raise ConfigurationError("Course style code must be text")
            target = next((item for item in updated["courses"] if item["code"] == code.upper()), None)
            if target is None:
                raise ConfigurationError(no_course(code))
            target["style"].update(normalize_style_profile(patch, partial=True))
    else:
        updated[group].update(answers)
    completed = updated["onboarding"]["completed_groups"]
    if group not in completed:
        completed.append(group)
    remaining = [item for item in ONBOARDING_GROUPS if item not in completed]
    updated["onboarding"]["next_group"] = remaining[0] if remaining else None
    updated["onboarding"]["status"] = "in_progress" if remaining else "complete"
    return validate_configuration(updated)


@dataclass
class ConfigurationStore:
    """Persist one workspace configuration; every saved version is kept."""

    path: Path
    history_dir: Path

    def load(self) -> dict[str, Any]:
        return self.read()[0]

    def read(self) -> tuple[dict[str, Any], str]:
        """The saved settings and the hash of exactly those bytes, or a Refusal that says what the student can do."""
        raw = None
        try:
            content = self.path.read_bytes()
            raw = json.loads(content)
            return validate_configuration(raw), hashlib.sha256(content).hexdigest()
        except (FileNotFoundError, ValueError, TypeError, KeyError, AttributeError) as error:
            raise self._unusable(raw, missing=isinstance(error, FileNotFoundError)) from error
        except OSError as error:
            raise Refusal("SETTINGS_UNREADABLE", f"Non riesco a leggere le impostazioni di MyNotes nella cartella «{self.path.parent}»: "
                          "controlla i permessi della cartella e riprova. Non ho cambiato nulla.") from error

    def _unusable(self, raw: Any, *, missing: bool) -> Refusal:
        version = raw.get("workspace_schema_version") if isinstance(raw, dict) else None
        if type(version) is int and version > SCHEMA_VERSION:
            return Refusal("SETTINGS_NEWER", "Queste impostazioni sono state salvate da una versione più nuova di MyNotes: aggiorna MyNotes "
                           "su questo computer e riapri. Non ho cambiato nulla.")
        happened = ("Non trovo le impostazioni di MyNotes." if missing else
                    "Le impostazioni di MyNotes sono rovinate, forse per una copia o una sincronizzazione interrotta.")
        if copy := self.intact_copy():
            return Refusal("SETTINGS_DAMAGED", f"{happened} Ne ho una copia del {_when(copy)}: ripristinala e ritrovi corsi e preferenze. "
                           "Lezioni, trascrizioni e Word non sono stati toccati.")
        return Refusal("SETTINGS_LOST", f"{happened} Non ne ho una copia: puoi ripartire con impostazioni nuove. Aggiungi poi i corsi con lo "
                       "stesso nome e ritrovi le loro lezioni. Trascrizioni e Word non sono stati toccati.")

    def _persist_locked(self, normalized: dict[str, Any]) -> None:
        """Write the settings and keep them as they are now, while the caller owns settings.lock.

        The version on disk is kept too, when something else wrote it. The newest one kept is
        therefore the last one saved, and a damaged file loses nothing.
        """
        if self.path.exists():
            self._keep(json.loads(self.path.read_text(encoding="utf-8")))
        atomic_json_write(self.path, normalized)
        self._keep(normalized)

    def _keep(self, version: dict[str, Any]) -> None:
        newest = self.history()[-1:]
        try:
            if newest and json.loads(newest[0].read_text(encoding="utf-8")) == version:
                return
        except ValueError:
            pass
        atomic_json_write(self.history_dir / f"{now_compact_utc()}-{uuid.uuid4().hex[:8]}-settings.json", version)

    def save(self, configuration: dict[str, Any]) -> dict[str, Any]:
        """Replace an explicitly supplied full configuration under the write lock."""
        normalized = self._resolve_relative_paths(validate_configuration(configuration))
        lock_path = self.path.with_suffix(".lock")
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with lock_path.open("a+", encoding="utf-8") as lock:
            file_lock.flock(lock.fileno(), file_lock.LOCK_EX)
            try:
                self._persist_locked(normalized)
            finally:
                file_lock.flock(lock.fileno(), file_lock.LOCK_UN)
        return normalized

    def update(self, transform: Callable[[dict[str, Any]], dict[str, Any]], *,
               expected_configuration: dict[str, Any] | None = None) -> dict[str, Any]:
        """Apply an edit to the latest settings in one atomic read-modify-write.

        The callback must not call save/update on this store: it already owns
        the non-reentrant file lock. Unchanged edits do not create history.
        """
        lock_path = self.path.with_suffix(".lock")
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        with lock_path.open("a+", encoding="utf-8") as lock:
            file_lock.flock(lock.fileno(), file_lock.LOCK_EX)
            try:
                current = self.load()
                if expected_configuration is not None and current != expected_configuration:
                    raise ConfigurationError("CONFIGURATION_CONFLICT: Le impostazioni sono cambiate in un’altra finestra. Riaprile e ripeti la modifica: non ho salvato nulla.")
                edited = transform(copy.deepcopy(current))
                normalized = self._resolve_relative_paths(validate_configuration(edited))
                if normalized != current:
                    self._persist_locked(normalized)
                return normalized
            finally:
                file_lock.flock(lock.fileno(), file_lock.LOCK_UN)

    def _resolve_relative_paths(self, configuration: dict[str, Any]) -> dict[str, Any]:
        base = self.path.parent.parent
        result = copy.deepcopy(configuration)
        def resolve(value: str) -> str:
            path = Path(value).expanduser()
            return str((base / path).resolve()) if value and not path.is_absolute() else str(path)
        result["paths"]["recording_dirs"] = [resolve(item) for item in result["paths"]["recording_dirs"]]
        for course in result["courses"]:
            for key, value in course["folders"].items():
                course["folders"][key] = resolve(value) if value else ""
            reference = course["transcription"].get("professor_reference", "")
            course["transcription"]["professor_reference"] = resolve(reference) if reference else ""
        return result

    def history(self) -> list[Path]:
        return sorted(self.history_dir.glob("*-settings.json")) if self.history_dir.is_dir() else []

    def intact_copy(self) -> Path | None:
        """The newest kept version that can be used."""
        for entry in reversed(self.history()):
            try:
                validate_configuration(json.loads(entry.read_text(encoding="utf-8")))
                return entry
            except (OSError, ValueError, TypeError, KeyError, AttributeError):
                continue
        return None

    def restore(self, name: str) -> dict[str, Any]:
        candidate = self.history_dir / Path(name).name
        if candidate.parent != self.history_dir or not candidate.is_file():
            raise ConfigurationError("Non trovo questa copia delle impostazioni: scegline un’altra dall’elenco.")
        self._set_unusable_aside()
        with candidate.open(encoding="utf-8") as handle:
            return self.save(json.load(handle))

    def recover(self) -> dict[str, Any]:
        """Put the newest intact version in place of settings that cannot be used, or new ones if none was kept."""
        try:
            self.load()
            return {"status": "ALREADY_FINE", "message": "Le impostazioni sono a posto: non ho cambiato nulla."}
        except Refusal as refusal:
            if refusal.code not in {"SETTINGS_DAMAGED", "SETTINGS_LOST"}:
                raise
        damaged, copy = self._set_unusable_aside(), self.intact_copy()
        saved = self.save(json.loads(copy.read_text(encoding="utf-8")) if copy else default_configuration())
        kept = " Il file rovinato è conservato accanto a quello nuovo." if damaged else ""
        message = (f"Ho rimesso le impostazioni del {_when(copy)}." if copy else
                   "Ho creato impostazioni nuove: scegli di nuovo l’assistente AI e aggiungi i corsi con lo stesso nome di prima.")
        return {"status": "RESTORED" if copy else "RESET", "saved_at": copy and iso_utc(copy.name.split("-")[0]),
                "courses": [course["code"] for course in saved["courses"]], "damaged_file": damaged and str(damaged), "message": message + kept}

    def _set_unusable_aside(self) -> Path | None:
        try:
            self.load()
        except Refusal as refusal:
            if refusal.code in {"SETTINGS_DAMAGED", "SETTINGS_LOST"} and self.path.exists():
                return set_aside(self.path)
        return None


def _when(entry: Path) -> str:
    return f"{datetime.fromisoformat(iso_utc(entry.name.split('-')[0])).astimezone():%d/%m/%Y alle %H:%M}"


def configured_directories(configuration: dict[str, Any]) -> Iterable[Path]:
    for path in configuration["paths"]["recording_dirs"]:
        yield Path(path)
    for course in configuration["courses"]:
        for path in course["folders"].values():
            if path:
                yield Path(path)
