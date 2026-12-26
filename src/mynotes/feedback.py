"""What a student sends to MyNotes' maintainer with "Segnala": a problem or an idea, only when they press "Invia".

The window writes the report, one JSON text, and shows it. `send` sends exactly those bytes, or keeps them on this
computer when they cannot leave; nothing goes by itself, not even later. What a report may contain is closed:
resources/feedback-schema.json, the same file as feedback/lib/schema.json of the service that receives it. The
technical data never have a sentence, a title, a path or a link of the student's; the only free text in them, the
messages of the window's own errors, arrives already cleaned and is refused here if a personal name is left.
"""
from __future__ import annotations

import http.client
import json
import os
import platform
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from . import __version__
from .refusals import Refusal, told
from .resources import feedback_schema

# The only place with the address of the service (its code is in feedback/).
ENDPOINT = "https://mynotes-feedback.vercel.app/api/report"
MAX_BYTES = 64 * 1024
MAX_ANSWER_BYTES = 4096
TIMEOUT_SECONDS = 15
RECENT_SECONDS = 14 * 86400
NAME = re.compile(r"[0-9a-f]{16}")

SCHEMA = feedback_schema()
TECHNICAL = SCHEMA["properties"]["technical"]["properties"]
# A folder of anybody's, on every system, and the short names of Windows (`MARIOR~1`).
PLACE = re.compile(r"[\\/](?:users|utenti|home|documents and settings)[\\/]+[^\\/\s]|\w~\d", re.I)
# Accounts that name nobody, and one that is also an assistant.
NOBODY = {"user", "admin", "administrator", "root", "utente", "student", "studente", "guest", "owner", "home", "mac", "claude"}


# What a report may contain ---------------------------------------------------

def fits(value: Any, rule: dict) -> bool:
    """The part of JSON Schema that the file uses; feedback/lib/schema.js reads it in the same way."""
    if "enum" in rule:
        return any(type(value) is type(one) and value == one for one in rule["enum"])
    kinds = rule["type"] if isinstance(rule["type"], list) else [rule["type"]]
    if value is None:
        return "null" in kinds
    if isinstance(value, str):
        # `$` alone would let a last new line pass, here and not in JavaScript.
        return ("string" in kinds and rule.get("minLength", 0) <= len(value) <= rule["maxLength"]
                and ("pattern" not in rule or re.search(rule["pattern"].removesuffix("$") + r"\Z", value) is not None))
    if isinstance(value, list):
        return "array" in kinds and len(value) <= rule["maxItems"] and all(fits(item, rule["items"]) for item in value)
    if isinstance(value, dict):
        fields = rule.get("properties", {})
        return "object" in kinds and value.keys() == fields.keys() and all(fits(value[key], fields[key]) for key in fields)
    return False


def _once(pairs: list[tuple[str, Any]]) -> dict:
    found = dict(pairs)
    if len(found) != len(pairs):
        raise ValueError("a field is there twice")  # Only the last would be checked, and both would be sent.
    return found


def read(text: str) -> dict:
    """The report in these exact words, or a Refusal."""
    try:
        report = json.loads(text, object_pairs_hook=_once)
        size = len(text.encode("utf-8"))
        json.dumps(report, ensure_ascii=False).encode("utf-8")  # Half of an emoji.
    except (ValueError, RecursionError):
        report, size = None, 0
    if size > MAX_BYTES or not fits(report, SCHEMA) or not report["text"].strip():
        raise Refusal("FEEDBACK_INVALID", "Non riesco a preparare questa segnalazione, quindi non ho inviato nulla: il testo è ancora qui, copialo e riprova.")
    return report


def _plain(text: str) -> str:
    return unicodedata.normalize("NFC", text).casefold()


def _people() -> tuple[set[str], set[str]]:
    """The home folder, and the words that name whoever uses this computer: the account, and its name and surname."""
    homes = {str(Path.home()), *(os.environ.get(key, "") for key in ("HOME", "USERPROFILE", "MYNOTES_USER_HOME"))} - {""}
    homes |= {os.path.realpath(home) for home in homes}
    names = {re.split(r"[\\/]", home.rstrip("\\/"))[-1] for home in homes} | {os.environ.get(key, "") for key in ("USER", "USERNAME", "LOGNAME")}
    try:
        import pwd
        account = pwd.getpwuid(os.getuid())
        names |= {account.pw_name, account.pw_gecos.split(",")[0]}
    except (ImportError, KeyError, OSError):  # Windows, or an account without a record.
        pass
    words = {name for name in names if len(name) > 1} | {word for name in names for word in re.split(r"[\s._-]+", name) if len(word) > 2}
    return {_plain(home) for home in homes if len(home) > 1}, {_plain(word) for word in words} - NOBODY


def _courses(workspace: str) -> set[str]:
    from .workspace import Workspace
    try:
        courses = Workspace.from_value(workspace).configuration_store().load()["courses"]
        return {_plain(name) for course in courses for name in (course["code"], course["name"], *course.get("aliases", [])) if len(name) > 2}
    except Exception:
        return set()  # Settings that cannot be read name no course.


def _says(text: str, words: set[str]) -> bool:
    return any(re.search(rf"(?<![^\W_]){re.escape(word)}(?![^\W_])", text) for word in words)


def _texts(value: Any, key: str = "") -> Iterator[tuple[str, str]]:
    """Every text, with the name of its field."""
    if isinstance(value, str):
        yield key, value
    elif isinstance(value, dict):
        for name, item in value.items():
            yield from _texts(item, name)
    elif isinstance(value, list):
        for item in value:
            yield from _texts(item, key)


def personal(technical: dict, workspace: str) -> bool:
    """Whether the technical data name the student, a folder of theirs or a course.

    A folder is looked for everywhere, a name only in the messages, the one free text: the other fields are codes,
    versions and models of ours, and an account can be called "it", "max" or "Windows" as they are."""
    homes, people = _people()
    names = people | _courses(workspace)
    for key, text in _texts(technical):
        text = _plain(text)
        if PLACE.search(text) or any(home in text or home.replace("\\", "/") in text for home in homes):
            return True
        if key == "message" and _says(text, names):
            return True
    return False


# The technical data ----------------------------------------------------------

def _system() -> str:
    if sys.platform == "darwin":
        return f"macOS {platform.mac_ver()[0]}"
    if os.name == "nt":
        return f"Windows {platform.version()}"
    try:
        release = platform.freedesktop_os_release()
        name = f"Linux {release.get('NAME', '')} {release.get('VERSION_ID', '')}".replace("/", " ")
        # "Debian GNU/Linux", "Pop!_OS": only the characters that the schema has, or the whole name would be left out.
        return " ".join(re.sub(r"[^0-9A-Za-z ._()-]", "", name).split())[:TECHNICAL["system"]["maxLength"]]
    except OSError:
        return "Linux"


def _when(seconds: Any) -> str | None:
    try:
        moment = datetime.fromisoformat(seconds) if isinstance(seconds, str) else datetime.fromtimestamp(seconds, UTC)
        return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def _reason(name: str, check: dict) -> str | None:
    """`doctor` tells the student in a sentence, with folders and names, what is missing: here it is a code."""
    if check.get("status") in {"ready", "login_required"}:
        return None
    for field, code in (("registry_error", "REGISTRY_DAMAGED"), ("missing_capabilities", "OUTDATED"),
                        ("authentication_error", "SIGN_IN_UNREADABLE"), ("evidence_error", "TEST_UNREADABLE")):
        if check.get(field):
            return code
    if name == "agent" and not check.get("provider"):
        return "NOT_CHOSEN"
    if name in {"agent", "transcription", "word"} and not check.get("executable"):
        return "PROGRAM_MISSING"
    if check.get("model_present") is False:
        return "MODEL_MISSING"
    if check.get("execution_verified") is False:
        return "NOT_TRIED"
    return check.get("code")


def _checks(workspace) -> list[dict]:
    from .onboarding import doctor
    try:
        found = doctor(workspace)["checks"]
    except Exception as error:
        return [{"name": "doctor", "status": "error", "code": told(error)[0]}]
    return [{"name": name, "status": check["status"], "code": _reason(name, check)} for name, check in found.items()]


def _recorder(board: dict) -> list[dict]:
    runtime = board["runtime"]
    status = ("off" if not board["enabled"] else "paused" if board["paused"] else "unknown" if board["running"] is None
              else "stopped" if not board["running"] else "recording" if runtime.get("recording") else "running")
    return [{"name": "recorder", "status": status, "code": None},
            {"name": "microphone", "status": runtime.get("microphonePermission") or "unknown", "code": None}]


def _stopped_jobs(workspace) -> Iterator[dict]:
    from .serve_jobs import read_record
    for path in (workspace.state_dir / "desktop-jobs").glob("job-*.json"):
        record = read_record(path) or {}
        if record.get("state") not in {"FAILED", "INTERRUPTED"} or time.time() - record["startedAt"] > RECENT_SECONDS:
            continue
        error, result = record.get("error") or {}, (record.get("result") or {}).get("data")
        code = ((record.get("stop") or {}).get("code") or (error.get("data") or {}).get("code")
                or (result.get("status") if isinstance(result, dict) else None) or error.get("code"))
        yield {"what": record["method"], "status": record["state"], "code": str(code) if code else None,
               "at": _when(record.get("finishedAt") or record["startedAt"])}


def _transcriptions(workspace) -> Iterator[dict]:
    from .transcription_queue import status
    for job in status(workspace)["jobs"]:
        if job["status"] in {"FAILED", "INTERRUPTED", "NEEDS_REVIEW"} and time.time() - job["updated"] <= RECENT_SECONDS:
            yield {"what": "transcription", "status": job["status"], "code": job.get("error_code"), "at": _when(job["updated"])}


def _recordings(board: dict) -> Iterator[dict]:
    since = _when(time.time() - RECENT_SECONDS)
    for session in board["runtime"].get("sessions") or []:
        at = _when(session.get("actualStart"))
        if session.get("failure") and at and at >= since:
            yield {"what": "recording", "status": session["status"], "code": session["failure"]["code"], "at": at}
    for source in board["sources"]:
        if source.get("error"):
            yield {"what": "calendar", "status": "FAILED", "code": source.get("code"), "at": None}


def _assistant(workspace) -> dict:
    from .models import resolve_role_selection
    settings = workspace.configuration_store().load()
    chosen = {role: resolve_role_selection(settings, role) for role in ("chat", "notes")}
    return {role: {"provider": one["provider"], "model": one["model"] or None} if one["provider"] else None for role, one in chosen.items()}


def _tried(read_it, otherwise):
    """Whoever reports a problem may have a MyNotes that cannot read its own files: what can be read is enough."""
    try:
        return read_it()
    except Exception as error:
        print(f"feedback: {type(error).__name__}: {error}", file=sys.stderr)
        return otherwise


def technical(workspace: str, params: dict) -> dict:
    """The technical data of a report: versions, states and codes. REFUSED, without them, if they name the student."""
    from .workspace import Workspace
    place = Workspace.from_value(workspace)
    board, failures = None, []
    if place.is_initialized():  # Reading one that is gone would make it again, empty.
        from . import capture_dashboard
        from .capture import CaptureStore
        board = _tried(lambda: capture_dashboard.dashboard(CaptureStore(place)), None)
        failures = _tried(lambda: list(_stopped_jobs(place)), []) + _tried(lambda: list(_transcriptions(place)), [])
    if board:
        failures += _tried(lambda: list(_recordings(board)), [])
    failures.sort(key=lambda row: row["at"] or "9", reverse=True)  # A calendar without a date fails now.
    errors = params.get("errors") or []
    lists = {"checks": _checks(place) + (_tried(lambda: _recorder(board), []) if board else []), "failures": failures,
             "errors": errors[::-1] if isinstance(errors, list) else []}
    values = {"app": params["app"], "engine": __version__, "system": _system(), "arch": platform.machine() or None,
              "language": params["language"], "screen": params["screen"],
              "assistant": _tried(lambda: _assistant(place), None) if place.is_initialized() else None}
    values["assistant"] = values["assistant"] if fits(values["assistant"], TECHNICAL["assistant"]) else {"chat": None, "notes": None}
    for key in ("engine", "system", "arch"):
        values[key] = values[key] if fits(values[key], TECHNICAL[key]) else None
    for key, items in lists.items():
        values[key] = [item for item in items if fits(item, TECHNICAL[key]["items"])][:TECHNICAL[key]["maxItems"]]
    found = {key: values[key] for key in TECHNICAL}  # In the order of the schema, which is the one of the preview.
    if not fits(found, SCHEMA["properties"]["technical"]):
        raise Refusal("FEEDBACK_INVALID", "Non riesco a preparare i dati tecnici di questa segnalazione: togli «Allega dati tecnici» e invia solo il testo.")
    if personal(found, workspace):
        return {"status": "REFUSED", "technical": None}
    return {"status": "READY", "technical": found}


# Sending, and what waits to be sent ------------------------------------------

def _folder() -> Path:
    # Not in the workspace: that one may be what does not work.
    from .onboarding import runtime_home
    return runtime_home() / "feedback"


def _saved() -> list[tuple[Path, str, dict]]:
    """The reports that could not leave, the oldest first. Each one passed `send`, with its check of the names."""
    found = []
    for path in _folder().glob("*.json"):
        try:
            text = path.read_bytes().decode("utf-8")
            report = read(text)
        except (OSError, ValueError):
            continue
        if path.stem == report["id"]:
            found.append((path, text, report))
    return sorted(found, key=lambda one: one[2]["createdAt"])


def endpoint() -> str:
    """MYNOTES_FEEDBACK_URL is for the tests: over https, or on this computer."""
    address = os.environ.get("MYNOTES_FEEDBACK_URL") or ENDPOINT
    parts = urllib.parse.urlsplit(address)
    if parts.scheme != "https" and not (parts.scheme == "http" and parts.hostname in {"127.0.0.1", "localhost"}):
        raise ValueError("MYNOTES_FEEDBACK_URL must be https")
    return address


class _Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_arguments, **_options):
        return None  # A hotel's sign-in page is not the service, and must not get the report.


def _post(text: str, identifier: str) -> tuple[str, bool] | None:
    """None when the service has it. Otherwise why not, OFFLINE, or SERVICE when something answered, but not as it should;
    and whether every other report would now meet the same: not when it is this one that was refused."""
    request = urllib.request.Request(endpoint(), data=text.encode("utf-8"), method="POST",
                                     headers={"Content-Type": "application/json", "User-Agent": "MyNotes-Feedback/1"})
    try:
        with urllib.request.build_opener(_Stay()).open(request, timeout=TIMEOUT_SECONDS) as response:
            answer = json.loads(response.read(MAX_ANSWER_BYTES))
    except urllib.error.HTTPError as error:
        error.close()
        print(f"feedback: HTTP {error.code}", file=sys.stderr)
        return "SERVICE", error.code >= 500 or error.code == 429
    except (OSError, http.client.HTTPException) as error:
        print(f"feedback: {type(error).__name__}", file=sys.stderr)
        return "OFFLINE", True
    except (ValueError, RecursionError):
        return "SERVICE", False
    return None if isinstance(answer, dict) and answer.get("ok") is True and answer.get("id") == identifier else ("SERVICE", False)


def _drop(path: Path) -> None:
    try:
        path.unlink(missing_ok=True)
    except OSError as error:
        print(f"feedback: {type(error).__name__}", file=sys.stderr)


def send(workspace: str, params: dict) -> dict:
    """Send these exact words, once. Kept first, so that no fault loses them."""
    from .utils import atomic_write
    text = params["report"]
    report = read(text)
    if report["technical"] is not None and personal(report["technical"], workspace):
        raise Refusal("FEEDBACK_PRIVATE", "Nei dati tecnici c’è il tuo nome, una tua cartella o un tuo corso, quindi non ho inviato nulla: "
                      "togli «Allega dati tecnici» e invia solo il testo.")
    path, unsaved = _folder() / f"{report['id']}.json", None
    try:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        atomic_write(path, text.encode("utf-8"))
    except OSError as error:
        unsaved = error  # It may leave all the same.
    if fault := _post(text, report["id"]):
        if unsaved:
            raise unsaved
        return {"status": "SAVED", "id": report["id"], "reason": fault[0]}
    _drop(path)
    return {"status": "SENT", "id": report["id"]}


def pending(_workspace: str, _params: dict) -> dict:
    return {"items": [{**{key: report[key] for key in ("id", "createdAt", "kind", "text")}, "report": text} for _, text, report in _saved()]}


def retry(_workspace: str, _params: dict) -> dict:
    """The student asks again: all of them, until nothing can leave. One that is refused stays, and does not hold the others."""
    sent, why = [], None
    for path, text, report in _saved():
        if fault := _post(text, report["id"]):
            why, everyone = fault
            if everyone:
                break
            continue
        _drop(path)
        sent.append(report["id"])
    return {"status": "SAVED", "reason": why, "sent": sent} if why else {"status": "SENT", "sent": sent}


def discard(_workspace: str, params: dict) -> dict:
    if not NAME.fullmatch(params["id"]):
        raise Refusal("FEEDBACK_INVALID", "Questa segnalazione non c’è più: riapri la finestra.")
    (_folder() / f"{params['id']}.json").unlink(missing_ok=True)
    return {"status": "DISCARDED"}
