"""Name-only Capture courses, without resetting interactive onboarding."""
from __future__ import annotations

import re
import unicodedata

from .configuration import RESERVED_CODES, ConfigurationError, normalize_course
from .refusals import no_course


def _name_key(name: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", unicodedata.normalize("NFKC", name).casefold()).split())


def named(settings: dict, name: str) -> dict | None:
    """The course with this name, whatever its capitals, spaces and way of writing accents."""
    return next((course for course in settings["courses"] if _name_key(course["name"]) == _name_key(name)), None)


def new_code(settings: dict, name: str) -> str:
    ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    base = re.sub(r"[^A-Z0-9]", "", ascii_name.upper())[:12] or "COURSE"
    used = {value.upper() for course in settings["courses"] for value in [course["code"], *course["aliases"]]}
    code, suffix = base, 2
    if code in RESERVED_CODES:
        code = base = base + "X"  # "CON2" would do, but COM and LPT are reserved with a number too.
    while code in used or code in RESERVED_CODES:
        code, suffix = f"{base}{suffix}", suffix + 1
    return code


def added(course: dict, created: bool) -> dict:
    """The one answer to a request for a new course. A name that is already there changes nothing."""
    answer = {"status": "ADDED" if created else "EXISTS", "created": created, "code": course["code"], "name": course["name"], "course": course}
    if not created:
        answer["message"] = f"Hai già il corso «{course['name']}» ({course['code']}). Non è cambiato nulla: per modificarlo apri quel corso, oppure scegli un altro nome."
    return answer


def pending_courses(workspace) -> list[dict]:
    return [{"code": c["code"], "name": c["name"]} for c in workspace.configuration_store().load()["courses"]
            if c.get("context_setup") == "pending"]


def course_languages(lesson: str | None, notes: str | None) -> dict:
    """The languages of a new course: the lessons are in the language of the notes unless the learner said otherwise."""
    return {"lesson": lesson or notes or "en", "notes": notes or "en"}


def spoken_language(lesson: str | None) -> str:
    """What the speech engine is told: a language only if the learner named the one spoken in class."""
    return lesson if lesson and re.fullmatch(r"[a-z]{2,3}(?:-[A-Za-z]{2,4})?", lesson) else "auto"


def add_course(workspace, name: str, *, notes_language: str | None = None, lesson_language: str | None = None) -> dict:
    from .onboarding import documents_root, managed_tools
    name = name.strip()
    if not name or len(name) > 120 or any(ord(c) < 32 for c in name):
        raise ConfigurationError("Dai al corso un nome di 120 caratteri al massimo, su una riga.")
    selected = {}

    def edit(settings):
        existing = named(settings, name)
        if existing:
            selected.update(course=existing, created=False)
            return settings
        code = new_code(settings, name)
        root = documents_root() / code
        folders = {"materials": "Materials", "personal_notes": "Personal Notes", "handout": "Handouts"}
        course = normalize_course({"code": code, "name": name, "context_setup": "pending",
                                   "languages": course_languages(lesson_language, notes_language),
                                   "folders": {k: str(root / v) for k, v in folders.items()}})
        # Unknown until the learner supplies it; capture works now.
        course["transcription"]["language"] = spoken_language(lesson_language)
        tools = managed_tools()
        course["transcription"]["tools"].update({k: tools[k] for k in ("argmax", "model_cache") if isinstance(tools.get(k), str)})
        for folder in folders.values():
            (root / folder).mkdir(parents=True, exist_ok=True)
        settings["courses"].append(course)
        selected.update(course=course, created=True)
        return settings

    workspace.configuration_store().update(edit)
    return added(**selected)


def defer_context(workspace, code: str) -> dict:
    def edit(settings):
        course = next((c for c in settings["courses"] if c["code"] == code.upper()), None)
        if course is None:
            raise ConfigurationError(no_course(code))
        if course.get("context_setup") == "pending":
            course["context_setup"] = "deferred"
        return settings
    workspace.configuration_store().update(edit)
    return {"status": "DEFERRED", "code": code.upper()}
