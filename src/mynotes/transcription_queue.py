"""Local, durable transcription queue. No provider or note generation calls."""
from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from functools import lru_cache
from itertools import count
from . import file_lock
import errno
import json
import re
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid

from .asr_outcome import FAILED, explain
from .process_status import probe_process
from .refusals import said
from .utils import atomic_json_write, file_stamp, read_state


def root(workspace):
    return workspace.state_dir / "transcription-queue"


@contextmanager
def database(workspace, *, readonly=False):
    """The queue. On a full disk SQLite cannot even read it, and speaks of an input/output error: that is not a damaged file."""
    try:
        with _database(workspace, readonly=readonly) as conn:
            yield conn
    except sqlite3.OperationalError as error:
        if re.search('disk', str(error)) and shutil.disk_usage(workspace.root).free < 5_000_000:
            raise OSError(errno.ENOSPC, 'No space left on device', str(root(workspace))) from error
        raise


@contextmanager
def _database(workspace, *, readonly):
    path = root(workspace) / "queue.sqlite3"
    if readonly:
        conn = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=10)
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='recording_aliases'").fetchone():
            conn.close()  # The last table is not there: another process is making this file now, or it was emptied.
            readonly = False
    if not readonly:
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        conn = sqlite3.connect(path, timeout=10)
        os.chmod(path, 0o600)
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, recording_id TEXT NOT NULL, cache_key TEXT NOT NULL, payload TEXT NOT NULL, status TEXT NOT NULL, created REAL NOT NULL, updated REAL NOT NULL, pid INTEGER, error TEXT, result TEXT, UNIQUE(recording_id, cache_key))")
        conn.execute("CREATE UNIQUE INDEX IF NOT EXISTS jobs_input_settings ON jobs(cache_key)")
        conn.execute("CREATE TABLE IF NOT EXISTS queue_events (id INTEGER PRIMARY KEY, job_id TEXT, action TEXT, created REAL, detail TEXT)")
        conn.execute("CREATE TABLE IF NOT EXISTS recordings (id TEXT PRIMARY KEY, metadata TEXT NOT NULL)")
        conn.execute("CREATE TABLE IF NOT EXISTS recording_aliases (recording_id TEXT PRIMARY KEY, job_id TEXT NOT NULL, mtime_ns INTEGER NOT NULL, size INTEGER NOT NULL)")
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        if not readonly:
            conn.commit()
    except BaseException:
        if not readonly:
            conn.rollback()
        raise
    finally:
        conn.close()


def asr_directory(workspace, recording):
    key = ("_recordings/" + recording["id"]) if recording.get("storage_recording_id") else recording.get("lecture_id") or ("_recordings/" + recording["id"])
    return workspace.runs_dir / key / "asr"


def profile(workspace, recording):
    """Lesson context enriches ASR; missing context cannot prevent transcription."""
    from .configuration import course_template
    from .sourcepack import transcription_course_context, SourcePackError
    from .extraction import ExtractionError
    from .workflow import parse_lecture_id, WorkflowError
    courses = {c['code']: c for c in workspace.configuration_store().load()['courses']}
    recording.pop('context_warning', None)
    code = recording.get('course_code')
    if code in courses:
        course = deepcopy(courses[code])
        if recording.get('lecture_id'):
            try:
                parsed_code, _ = parse_lecture_id(recording['lecture_id'])
                if parsed_code != code:
                    raise WorkflowError('Questa lezione è di un altro corso: aggiorna la pagina e riprova.')
                course = transcription_course_context(workspace, recording['lecture_id'])
            except (WorkflowError, SourcePackError, ExtractionError, OSError):
                recording['context_warning'] = 'Contesto della lezione non disponibile: trascrivo con il profilo del corso.'
    else:
        course = course_template()
        course.update(name=recording['title'])
        course['transcription']['language'] = 'auto'
    if recording.get('language'):
        course['transcription']['language'] = recording['language']
    return course


def _failure(message):
    if 'timestamp' in message.casefold() and explain(message)[0] is None or 'invalid timestamps' in message:
        return {"code": "TRANSCRIPTION_FAILED", "cause": "INVALID_TIMESTAMPS", "message": "Trascrizione non riuscita. "
                "I tempi segnati dal programma che trascrive non tornano: puoi riprovare da zero. L’audio è conservato."}
    cause, sentence = explain(message)
    return {"code": "TRANSCRIPTION_FAILED", "cause": cause, "message": sentence if sentence == FAILED else "Trascrizione non riuscita. " + sentence}


def _left_empty(path):
    """An empty file that nobody has written for a while: it is not being saved, it stays like that."""
    try:
        state = path.stat()
        return state.st_size == 0 and time.time() - state.st_mtime > 60
    except OSError:
        return False


def _checked_transcript(path):
    """(True when a saved transcript passes its integrity checks, what the library shows of it), read again only when the file changes."""
    valid, saved = _checked(str(path), file_stamp(os.stat(path)))
    return valid, deepcopy(saved)


@lru_cache(4096)
def _checked(path, _stamp):
    from .asr import validate_transcript, segments_digest
    saved = json.loads(Path(path).read_text())
    valid = (saved.get("status") == "COMPLETED" and not validate_transcript(saved, saved.get("audio_duration_seconds"))
             and saved.get("segments_sha256") == segments_digest(saved.get("segments")))
    return valid, {key: saved.get(key) for key in ("audio_sha256", "quality_summary")}


def library(workspace, *, query=None, date=None, course=None, audio=None):
    """Read configured folders only; no renames, ASR, hashing large audio or writes. `audio` is what `discover` just found."""
    from .capture import CaptureStore, read_json
    store = CaptureStore(workspace)
    items = {}
    runtime = read_json(store.runtime_path, {})
    active_ids = set()
    if _alive(runtime.get("pid")):  # The recorder, not a transcription.
        sessions = list(runtime.get("sessions") or [])
        if runtime.get("currentSession"):
            sessions.append(runtime["currentSession"])
        for current in sessions:
            if current.get("status") in {"RECORDING", "STARTED_LATE", "EXPORTING"}:
                event = current.get("event") or {}
                active_ids.update(filter(None, (event.get("recordingID"), event.get("id"))))
    from .recording_library import discover
    for item in discover(workspace) if audio is None else audio:
        if item['id'] in active_ids or item.get('event_id') in active_ids:
            item['stable'] = False
        items[item['path']] = item
    counts = {}
    for item in items.values():
        if item["lecture_id"]:
            counts[item["lecture_id"]] = counts.get(item["lecture_id"], 0) + 1
    labels = _kept(workspace, 'labels.json', {})
    for item in items.values():
        item["title"] = labels.get(item["id"], item["title"])
        item["warnings"], item["blocking_reasons"] = [], []
        if item["partial"]:
            manual = item.get("capture_reason") == "Stopped manually"
            reason = item.get("capture_reason", "").casefold()
            recovered = "recover" in reason or "interruption" in reason
            late = "late" in reason
            code = "MANUAL_STOP" if manual else "RECOVERED_AUDIO" if recovered else "STARTED_LATE" if late else "PARTIAL_COVERAGE"
            message = ("Registrazione terminata manualmente." if manual else
                "Recuperata dopo un’interruzione: potrebbe mancare una parte della lezione." if recovered else
                "Registrazione avviata in ritardo: manca l’inizio della lezione." if late else
                "La registrazione copre solo una parte della lezione; l’audio salvato può essere trascritto.")
            item["warnings"].append({"code": code, "message": message})
        if item.get("unknown_course"):
            item["warnings"].append({"code": "UNKNOWN_COURSE", "message": "Il corso di questa registrazione non è in MyNotes: puoi trascriverla e sceglierlo dopo."})
        elif not item.get("course_code"):
            item["warnings"].append({"code": "COURSE_UNASSIGNED", "message": "Questa registrazione non ha ancora un corso: puoi trascriverla e sceglierlo dopo."})
        if counts.get(item["lecture_id"], 0) > 1:
            item["warnings"].append({"code": "DUPLICATE_LECTURE", "message": "Questa lezione ha più di una registrazione: scegli quella da usare."})
        if counts.get(item["lecture_id"], 0) > 1 and not item.get("storage_recording_id"):
            item["blocking_reasons"].append({"code": "AMBIGUOUS_LEGACY_LECTURE", "message": "Più file hanno il posto di questa lezione: scegli quale registrazione usare, poi trascrivi."})
        state = "NOT_STARTED" if item["stable"] else "WAITING"
        if not item["audio_available"]:
            item["blocking_reasons"].append({"code": "AUDIO_UNAVAILABLE", "message": "L’audio è ancora nel cloud: scaricalo sul computer, poi trascrivi." if os.path.isfile(item['path']) else "Non trovo il file audio: rimettilo dov’era, oppure sceglilo di nuovo."})
        elif not item["stable"] and item["id"] not in active_ids and _left_empty(Path(item["path"])):
            item["blocking_reasons"].append({"code": "AUDIO_EMPTY", "message": "Il file audio è vuoto e aspettare non serve: copialo di nuovo dal registratore o dal telefono."})
        elif not item["stable"]:
            item["blocking_reasons"].append({"code": "AUDIO_NOT_FINAL", "message": "L’audio si sta ancora registrando o salvando: aspetta che finisca."})
        path = Path(item.get("transcript_json") or asr_directory(workspace, item) / "transcript.json")
        if path.is_file():
            try:
                valid, saved = _checked_transcript(path)
                if valid:
                    if item["audio_available"] and item["id"] not in active_ids and item.get("event_id") not in active_ids:
                        audio_stat = Path(item['path']).stat()
                        verified = item.get('verified_audio') == [audio_stat.st_mtime_ns, audio_stat.st_size] and item.get('audio_sha256') == saved.get('audio_sha256')
                        # Polling only reads metadata. Full audio validation belongs to
                        # explicit sync, import and transcription preparation.
                        # Never verified: it stopped after the text was ready. Trying again only checks and files it.
                        state = "COMPLETED" if verified else "OUTDATED" if item.get('verified_audio') else "INTERRUPTED"
                        if state == "COMPLETED":
                            if path.with_suffix(".txt").is_file():
                                item["transcript_text"] = str(path.with_suffix(".txt"))
                            item["transcript_json"] = str(path)
                            item['quality_summary'] = saved.get('quality_summary')
                        elif state == "INTERRUPTED":
                            item["warnings"].append(_failure('Worker stopped before completion'))
                        else:
                            item["blocking_reasons"].append({"code": "AUDIO_CHANGED", "message": "L’audio è cambiato dopo la trascrizione: ascoltalo, e se serve trascrivilo di nuovo."})
                else:
                    state = "NEEDS_REVIEW"
                    item["blocking_reasons"].append({"code": "TRANSCRIPT_INVALID", "message": "La trascrizione salvata è rovinata: trascrivi di nuovo la registrazione. L’audio è al suo posto."})
            except (OSError, ValueError, TypeError):
                state = "NEEDS_REVIEW"
                item["blocking_reasons"].append({"code": "TRANSCRIPT_UNREADABLE", "message": "La trascrizione salvata non si legge: trascrivi di nuovo la registrazione. L’audio è al suo posto."})
        try:
            detail = _read(asr_directory(workspace, item) / "status.json", {})
        except (OSError, ValueError):
            detail = {"status": "NEEDS_REVIEW", "error": "Lo stato della trascrizione non è leggibile."}
        if state == "NOT_STARTED" and detail.get("status") in {"RUNNING", "FAILED", "INTERRUPTED", "NEEDS_REVIEW", "COMPLETED"}:
            state = detail["status"]
            if state == "RUNNING" and not _alive(detail.get("pid"), workspace):
                state = "INTERRUPTED"
            if state == "COMPLETED":
                state = "NEEDS_REVIEW"
                detail = {**detail, "error": "Il risultato della trascrizione completata non è più disponibile. Ripristina i file salvati."}
            if state in {"FAILED", "INTERRUPTED", "NEEDS_REVIEW"}:
                message = str(detail.get("error") or "La trascrizione è stata interrotta prima del completamento.").strip()[:600]
                item["warnings"].append(_failure(message))
                if state == "NEEDS_REVIEW":
                    item["blocking_reasons"].append({"code": "ASR_RESULT_INVALID", "message": message})
        if detail.get('review_path') and Path(detail['review_path']).is_file():
            item['diagnostic_path'] = detail['review_path']
        item["transcription_status"] = state
        # Existing clients retain the old aggregate status; new clients use the
        # independent transcription state and explicit availability information.
        item["status"] = "NEEDS_REVIEW" if state == "NOT_STARTED" and (item["partial"] or item.get("unknown_course") or counts.get(item["lecture_id"], 0) > 1) else state
    # The explicit enqueue action records duplicate identities; polling never hashes audio.
    if (root(workspace) / "queue.sqlite3").exists():
        with database(workspace, readonly=True) as conn:
            jobs = {row["recording_id"]: row for row in conn.execute("SELECT * FROM jobs ORDER BY created")}
            aliases = {}
            if conn.execute("SELECT 1 FROM sqlite_master WHERE name='recording_aliases'").fetchone():
                aliases = {row["recording_id"]: row for row in conn.execute("SELECT a.*,j.id AS id,j.status,j.result,j.pid,j.error FROM recording_aliases a JOIN jobs j ON j.id=a.job_id")}
            for item in items.values():
                if item["transcription_status"] not in {"NOT_STARTED", "RUNNING", "FAILED", "INTERRUPTED", "NEEDS_REVIEW"}:
                    continue
                alias = aliases.get(item["id"])
                stat = Path(item["path"]).stat() if item["audio_available"] else None
                if alias and stat and (stat.st_mtime_ns, stat.st_size) == (alias["mtime_ns"], alias["size"]):
                    job = alias
                else:
                    job = jobs.get(item["id"])
                if not job:
                    continue
                item['job_id'] = job['id']
                if job["status"] == "CANCELLED":
                    if item["transcription_status"] != "COMPLETED":
                        item["transcription_status"] = item["status"] = "NOT_STARTED" if item["stable"] else "WAITING"
                        item["warnings"] = [w for w in item["warnings"] if w["code"] != "TRANSCRIPTION_FAILED"]
                        item["blocking_reasons"] = [r for r in item["blocking_reasons"] if r["code"] not in {"ASR_RESULT_INVALID", "TRANSCRIPT_INVALID", "TRANSCRIPT_UNREADABLE"}]
                    continue
                job_state = ("INTERRUPTED" if job["status"] == "RUNNING" else "CANCELLED") if job["status"] in {"RUNNING", "CANCELLING"} and not _alive(job["pid"], workspace) else job["status"]
                if job_state == 'CANCELLED': job_state = 'NOT_STARTED' 
                if job_state == "COMPLETED" and job["result"]:
                    result = json.loads(job["result"])
                    # A completed alias is only a pointer. Validate its small
                    # transcript metadata as well; audio hashes are checked on use.
                    candidate = Path(result.get("transcript_json") or "")
                    try:
                        valid, saved = _checked_transcript(candidate)
                    except (OSError, ValueError, TypeError):
                        valid = False
                    if valid:
                        if result.get("transcript_text") and Path(result["transcript_text"]).is_file():
                            item["transcript_text"] = result["transcript_text"]
                        item["transcript_json"] = str(candidate)
                        item['quality_summary'] = saved.get('quality_summary')
                    else:
                        job_state = "NEEDS_REVIEW"
                        item["blocking_reasons"].append({"code": "TRANSCRIPT_INVALID", "message": "La trascrizione di questa lezione è rovinata: trascrivi di nuovo la registrazione. L’audio è al suo posto."})
                if job_state in {"QUEUED", "RUNNING", "COMPLETED"}:
                    item["warnings"] = [w for w in item["warnings"] if w["code"] != "TRANSCRIPTION_FAILED"]
                    item["blocking_reasons"] = [r for r in item["blocking_reasons"] if r["code"] != "ASR_RESULT_INVALID"]
                item["transcription_status"] = job_state
                if job is alias or job_state not in {"QUEUED", "RUNNING"}:
                    item["status"] = job_state
                if job["error"] or job_state == "NEEDS_REVIEW":
                    message = str(job["error"] or "Il risultato non supera i controlli di integrità.").strip()[:600]
                    # The attempt and the queue tell the same failure: said once.
                    item["warnings"] = [w for w in item["warnings"] if w["code"] != "TRANSCRIPTION_FAILED"] + [_failure(message)]
                    if job_state == "NEEDS_REVIEW":
                        item["blocking_reasons"].append({"code": "ASR_RESULT_INVALID", "message": message})
    queue_state = status(workspace)
    for item in items.values():
        state = item['transcription_status']
        jobs_for_item = [j for j in queue_state['jobs'] if j['recording_id'] == item['id']]
        job = jobs_for_item[-1] if jobs_for_item else None
        item['job_id'] = item.get('job_id') or (job['id'] if job else None)
        structural = [r for r in item['blocking_reasons'] if r['code'] not in {'ASR_RESULT_INVALID', 'TRANSCRIPT_INVALID', 'TRANSCRIPT_UNREADABLE', 'AUDIO_CHANGED'}]
        usable = item['stable'] and not structural
        item['can_transcribe'] = bool(usable and state not in {'COMPLETED', 'QUEUED', 'RUNNING', 'CANCELLING'})
        actions = []
        if usable and state == 'NOT_STARTED': actions.append('enqueue')
        if usable and state in {'FAILED', 'INTERRUPTED'}: actions.append('retry')
        if usable and job and 'recover' in job.get('actions', []): actions.append('recover')
        if usable and state in {'NEEDS_REVIEW', 'OUTDATED'}: actions.append('restart')
        if item.get('job_id') and state == 'QUEUED': actions.append('remove')
        if item.get('job_id') and state == 'RUNNING': actions.append('cancel')
        if state == 'COMPLETED': actions.append('finish')
        if not item['audio_available']: actions.append('download' if os.path.isfile(item['path']) else 'relink')
        if usable and state not in {'QUEUED', 'RUNNING', 'CANCELLING'} and item.get('storage_recording_id'):
            actions.append('associate')
        if item.get('archive_status') == 'PENDING':
            actions = ['finish']
            if not item.get('export_text') or not Path(item['export_text']).is_file():
                item['transcription_status'] = state = 'FAILED'
        item['actions'] = actions
        item['review_summary'] = job.get('review_summary') if job and state == 'NEEDS_REVIEW' else None
        # The TXT in the collection is a copy: without it, the text kept beside the recording still counts.
        if item.get('export_text') and not Path(item['export_text']).is_file():
            item.pop('export_text')
        item['queue_position'] = job.get('queue_position') if job else None
        item['wait_reason'] = queue_state.get('wait_reason') if state == 'QUEUED' else None
        item['status'] = state if state != 'NOT_STARTED' else item['status']
        item['warnings'] = list({(w['code'], w['message']): w for w in item['warnings']}.values())
        item['blocking_reasons'] = structural
        if state in {'QUEUED', 'RUNNING'}:
            item['can_transcribe'] = False
    values = items.values()
    from .audio_sources import project
    project(workspace, list(items.values()))
    if query:
        from .capture_calendar import contains
        values = [r for r in values if contains(r["title"], query)]
    if date:
        from datetime import date as date_type
        from zoneinfo import ZoneInfo
        from .capture import timestamp
        date_type.fromisoformat(date)
        values = [r for r in values if r["created_at"] and timestamp(r["created_at"]).astimezone(ZoneInfo(r.get("timezone") or "UTC")).date().isoformat() == date]
    if course:
        values = [r for r in values if r.get("course_code") == course.upper()]
    return sorted(values, key=lambda r: (r["created_at"], r["path"]))


def show_titles(workspace, items, key="id"):
    """Original names of imported audio, for display; a name the user gave (labels.json) stays.

    Not in library(): its titles are compared with queued jobs and name the course of unassigned audio.
    """
    from .audio_sources import policy, shown_title
    labels, imports = _kept(workspace, 'labels.json', {}), policy(workspace)["imports"]
    for item in items:
        if item.get(key) not in labels:
            item["title"] = shown_title(item["title"], [item.get(key)], imports)
    return items


def library_view(workspace, *, query=None, date=None, course=None):
    """The `transcription-queue library` answer, shared with mynotes serve."""
    from .audio_sources import project
    from .lesson_registry import listing
    from .recording_library import discover, folder, linked_elsewhere, options, unavailable
    from .transcript_library import scan
    texts, audio = scan(workspace), discover(workspace)  # Once: the two lists below are made from the same files.
    recordings = library(workspace, query=query, date=date, course=course, audio=deepcopy(audio))
    return {"status": "OK", "recordings": show_titles(workspace, recordings), "folder": str(folder(workspace)),
            "lessons": listing(workspace, project(workspace, audio), texts), "folder_configured": bool(options(workspace).get("folder")),
            "transcripts": show_titles(workspace, texts, "recording_id"), "unavailable": [*unavailable(workspace), *linked_elsewhere(workspace, audio)]}


def queue_has_work(workspace):
    """True when a runner has something to start or to reconcile."""
    if not (root(workspace) / "queue.sqlite3").exists():
        return False
    with database(workspace, readonly=True) as conn:
        return conn.execute("SELECT 1 FROM jobs WHERE status IN ('QUEUED','RUNNING','CANCELLING') LIMIT 1").fetchone() is not None


def _read(path, default):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return deepcopy(default)


def _kept(workspace, name, default):
    """A small file of the queue. Spoiled by a broken copy or sync, it is set aside: the queue goes on without it."""
    value = read_state(root(workspace) / name)
    return value if isinstance(value, dict) else deepcopy(default)


def _alive(pid, workspace=None):
    """True while that transcription works. After a restart of the computer its process ID can be of any other program:
    a transcription holds a lock with its number, and a lock cannot be reused. Without that file, of an earlier version
    or of one that is just starting, the number is all there is."""
    if type(pid) is not int or pid <= 0:
        return False
    try:
        probe_process(pid)
    except ProcessLookupError:
        return False
    except PermissionError:
        pass
    presence = _presence(workspace, pid) if workspace else None
    return not presence or not presence.exists() or file_lock.held(presence)


def _presence(workspace, pid):
    return root(workspace) / 'workers' / f'{pid}.lock'


@contextmanager
def present(workspace):
    """Hold the lock that tells this transcription from another program with the same process ID."""
    path = _presence(workspace, os.getpid())
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a+') as lease:
        try:
            file_lock.flock(lease, file_lock.LOCK_EX | file_lock.LOCK_NB)
        except BlockingIOError:  # Held further up in this same process.
            yield
            return
        try:
            yield
        finally:
            if os.name != 'nt':
                path.unlink(missing_ok=True)
            file_lock.flock(lease, file_lock.LOCK_UN)


def settings(workspace):
    default = {"parallel": 1, "paused": False}
    return {**default, **_kept(workspace, "settings.json", default)}


def status(workspace):
    from .recording_library import allowed, records, roots
    catalogue, bases = records(workspace), None
    jobs, history_events, following = [], [], None
    labels = _kept(workspace, 'labels.json', {})
    from .capture_associations import registry
    from .capture import CaptureStore
    links = registry(CaptureStore(workspace))["recordings"]
    if (root(workspace) / "queue.sqlite3").exists():
        with database(workspace, readonly=True) as conn:
            for row in conn.execute("SELECT * FROM jobs ORDER BY created, id"):
                job = dict(row); item = json.loads(job.pop("payload")); job.update(title=labels.get(job["recording_id"], item["recording"]["title"]), course_code=item["recording"].get("course_code"))
                job["course_code"] = links.get(job["recording_id"], {}).get("courseCode", job["course_code"])
                job["created_at"] = item["recording"].get("created_at", "")
                if job['status'] == 'QUEUED':
                    following = following or item['recording']
                raw_result = job.pop("result", None)
                if raw_result:
                    result = json.loads(raw_result)
                    job["outputs"] = {key: result[key] for key in ("transcript_json", "transcript_text") if key in result}
                    job['quality_summary'] = result.get('quality_summary')
                if job['status'] == 'CANCELLING' and not _alive(job['pid'], workspace):
                    job['status'] = 'CANCELLED'
                try:
                    detail = _read(asr_directory(workspace, item['recording']) / 'status.json', {})
                except (OSError, ValueError):
                    detail = {}
                if detail.get('review_path') and Path(detail['review_path']).is_file(): job['diagnostic_path'] = detail['review_path']
                if job["status"] == "RUNNING":
                    if detail.get('job_id') != job['id'] or detail.get('claim_id') != item.get('_claim'):
                        detail = _kept(workspace, f"preparation/{job['id']}/status.json", {})
                    if not _alive(job["pid"], workspace): job["status"] = "INTERRUPTED"
                    from .asr_progress import continuous_time
                    owned = (detail.get('job_id') == job['id'] and detail.get('claim_id') == item.get('_claim')
                             and detail.get('pid') == job['pid'])
                    if owned:
                        for key in ('phase', 'elapsed_seconds', 'attempt_id', 'started_at', 'updated_at', 'finished_at',
                                    'started_clock', 'updated_clock', 'engine_pid', 'engine_running', 'recovery_notice'):
                            job[key] = detail.get(key)
                        job['sampled_clock'] = continuous_time()
                        age = max(0, job['sampled_clock'] - detail.get('updated_clock', 0))
                        job['heartbeat_age_seconds'] = age
                        job['state_fresh'] = age <= 15
                        if job['state_fresh'] and not detail.get('finished_at'):
                            job['elapsed_seconds'] = max(0, continuous_time() - detail['started_clock'])
                    else:
                        job.update(phase='preparing_context', state_fresh=False, elapsed_seconds=None)
                    job['activity'] = ('stale' if not job.get('state_fresh') else
                        'saving' if job.get('phase') == 'finalizing' else
                        'processing' if job.get('engine_running') else 'preparing')
                if job['error']:
                    job['error_code'], job['error'] = explain(job['error'])
                job['actions'] = ({'QUEUED': ['remove'], 'RUNNING': ['cancel'], 'FAILED': ['retry', 'restart'], 'INTERRUPTED': ['retry', 'restart'], 'NEEDS_REVIEW': ['restart'], 'COMPLETED': ['finish']}).get(job['status'], [])
                if job['status'] in {'FAILED', 'INTERRUPTED', 'NEEDS_REVIEW'}:
                    from .asr_recovery import recovery_candidate
                    if recovery_candidate(asr_directory(workspace, item['recording'])):
                        job['actions'].insert(0, 'recover')
                if job['status'] == 'NEEDS_REVIEW':
                    from .asr_recovery import review_summary
                    job['review_summary'] = review_summary(detail.get('issues', []))
                current_recording = catalogue.get(job['recording_id'], {})
                current_path = Path(current_recording.get('path') or item['recording']['path'])
                bases = bases or roots(workspace)
                job['source_present'] = os.path.isfile(current_path) and allowed(workspace, current_path, bases)
                for key in ('export_text', 'archive_status', 'archive_error'):
                    if key in current_recording: job[key] = current_recording[key]
                if job.get('archive_status') == 'PENDING': job['actions'] = ['finish']
                jobs.append(job)
            if conn.execute("SELECT 1 FROM sqlite_master WHERE name='queue_events'").fetchone():
                for event in conn.execute("SELECT e.*,j.status AS current_status FROM queue_events e JOIN jobs j ON j.id=e.job_id WHERE e.action IN ('clear','remove') AND j.status!='CANCELLED' ORDER BY e.created DESC"):
                    payload = json.loads(event['detail']); recording = payload['recording']
                    history_events.append({'id':f"event-{event['id']}", 'recording_id':recording['id'],
                        'title':recording['title'], 'course_code':recording.get('course_code'),
                        'created_at':recording.get('created_at'), 'status':'CANCELLED', 'actions':[]})
    for event in show_titles(workspace, history_events, 'recording_id'):
        event['title'] += ' — rimozione precedente'
    lease = _kept(workspace, 'ui.json', {})
    closed = (root(workspace) / "closed" / str(lease.get("session", "none"))).is_file()
    for position, job in enumerate((j for j in jobs if j['status'] == 'QUEUED'), 1):
        job['queue_position'] = position
    current_settings = settings(workspace)
    ui_open = lease.get('expires_at', 0) > time.time() and not closed
    wait = _kept(workspace, 'wait.json', {}).get('reason')
    stuck = next((job['error'] for job in jobs if job['status'] == 'QUEUED' and job.get('error')), None)
    full = following and _no_room(workspace, following)  # Not from the runner: a full disk cannot keep its reason.
    # Before the window: with no space left the app cannot say that it is open.
    code = ('PAUSED' if current_settings['paused'] else 'DISK_FULL' if full else 'WINDOW_CLOSED' if not ui_open
            else 'AUDIO_NOT_HERE' if stuck == NOT_HERE else 'BUSY' if stuck
            else next((code for code, sentence in HOLDS.items() if sentence == wait and code != 'DISK_FULL'), None))
    reason = {'PAUSED': 'In pausa', 'WINDOW_CLOSED': 'In attesa dell’apertura di MyNotes', 'AUDIO_NOT_HERE': NOT_HERE,
              'BUSY': 'Slot di trascrizione occupati', **HOLDS}.get(code)
    counts = {name: sum(j.get('activity') == name and j['status'] == 'RUNNING' for j in jobs)
              for name in ('processing', 'preparing', 'saving', 'stale')}
    counts['queued'] = sum(j['status'] == 'QUEUED' for j in jobs)
    return {'status': 'OK', **current_settings, 'ui_open': ui_open, 'jobs': show_titles(workspace, jobs, 'recording_id'), 'wait_reason': reason, 'wait_code': code, 'activity_counts': counts, 'history_events': history_events}


def enqueue(workspace, parallel=None, *, recording_id=None, ready_recording_ids=None):
    from .asr import cache_identity, validate_transcript, segments_digest, wav_intact, write_transcript_text
    if parallel is not None and (type(parallel) is not int or not 1 <= parallel <= 4):
        raise ValueError("Puoi trascrivere da 1 a 4 registrazioni insieme.")
    from .recording_library import sync, discover
    if recording_id is not None and not any(item['id'] == recording_id for item in discover(workspace)):
        raise ValueError("Questa registrazione non c’è più: aggiorna la pagina e scegline un’altra.")
    sync(workspace)
    recordings = library(workspace)
    added, skipped, reuse_archives, notices = 0, [], [], []
    if recording_id is not None:
        recordings = [item for item in recordings if item["id"] == recording_id]
        if not recordings:
            raise ValueError("Questa registrazione non c’è più: aggiorna la pagina e scegline un’altra.")
    if ready_recording_ids is not None:
        by_id = {item["id"]: item for item in recordings}
        recordings = []
        for identifier in dict.fromkeys(ready_recording_ids):
            if identifier in by_id:
                recordings.append(by_id[identifier])
            else:
                skipped.append({"recording_id": identifier, "reason": "SOURCE_MISSING",
                                "blocking_reasons": [{"message": "Una registrazione non c’è più: aggiorna la pagina."}]})
    if parallel is not None:
        configure(workspace, parallel=parallel)
    for item in recordings:
        state = item["transcription_status"]
        named = recording_id is not None or ready_recording_ids is not None  # Two copies of a lesson are transcribed only if asked by name.
        if not item.get('source_selected', True) and not (named and item['source_selection_required'] and not item['source_excluded']):
            skipped.append({"recording_id": item["id"], "reason": "SOURCE_SELECTION", "blocking_reasons": item["blocking_reasons"]
                            or [row for row in item['warnings'] if row['code'] == 'SOURCE_SELECTION']})
            continue
        if ready_recording_ids is not None and (state != "NOT_STARTED" or "enqueue" not in item["actions"]):
            skipped.append({"recording_id": item["id"], "reason": state, "blocking_reasons": item["blocking_reasons"]})
            continue
        if recording_id is None and ready_recording_ids is None and (item.get('collection', 'inbox') != 'inbox' or state not in {'NOT_STARTED', 'COMPLETED'}):
            continue
        if state != "COMPLETED" and not item["can_transcribe"]:
            skipped.append({"recording_id": item["id"], "reason": state, "blocking_reasons": item["blocking_reasons"]}); continue
        if state == "COMPLETED" and item.get("storage_recording_id"):
            from .capture_associations import validated_transcript
            existing = validated_transcript(workspace, item)
            if existing:
                if not existing[0].with_suffix(".txt").exists():
                    write_transcript_text(existing[0].with_suffix(".txt"), existing[1])
                continue
        if state in {'FAILED', 'INTERRUPTED', 'NEEDS_REVIEW', 'OUTDATED'}:
            previous = next((j for j in reversed(status(workspace)['jobs']) if j['recording_id'] == item['id']), None)
            if previous:
                change_job(workspace, previous['id'], 'restart' if state in {'NEEDS_REVIEW', 'OUTDATED'} else 'retry')
                added += 1
                continue
        course = profile(workspace, item)
        if item.get('context_warning'):
            notices.append({'recording_id': item['id'], 'message': item['context_warning']})
        try:
            sha, signature, key, _ = cache_identity(workspace, course, Path(item["path"]))
        except FileNotFoundError:
            if ready_recording_ids is None:
                raise
            skipped.append({"recording_id": item["id"], "reason": "SOURCE_MISSING",
                            "blocking_reasons": [{"message": "Una registrazione non c’è più: aggiorna la pagina."}]})
            continue
        transcript = asr_directory(workspace, item) / "transcript.json"
        if transcript.is_file():
            saved = _read(transcript, {})
            if (saved.get("cache_key") == key and saved.get("status") == "COMPLETED"
                    and not validate_transcript(saved, saved.get("audio_duration_seconds"))
                    and saved.get("segments_sha256") == segments_digest(saved.get("segments"))
                    and wav_intact(saved)):
                if not transcript.with_suffix(".txt").exists():
                    write_transcript_text(transcript.with_suffix(".txt"), saved)
                continue
            # Preserve the invalid candidate; ASR quarantines it before a new attempt.
        now = time.time()
        with database(workspace) as conn:
            conn.execute("BEGIN IMMEDIATE")
            if ready_recording_ids is not None and conn.execute(
                "SELECT 1 FROM jobs WHERE recording_id=? AND status IN ('QUEUED','RUNNING','CANCELLING')",
                (item["id"],),
            ).fetchone():
                continue
            # Identical input/settings at another path are aliases, not two ASR runs.
            duplicate = conn.execute("SELECT id,status,result FROM jobs WHERE cache_key=?", (key,)).fetchone()
            if duplicate:
                stat = Path(item['path']).stat()
                conn.execute("INSERT OR REPLACE INTO recording_aliases VALUES (?,?,?,?)", (item['id'], duplicate['id'], stat.st_mtime_ns, stat.st_size))
                if duplicate['status'] == 'COMPLETED' and duplicate['result']:
                    reuse_archives.append((item, json.loads(duplicate['result'])['transcript_json']))
                if duplicate['status'] == 'CANCELLED':
                    conn.execute("UPDATE jobs SET status='QUEUED',recording_id=?,payload=?,updated=?,error=NULL WHERE id=?", (item['id'], json.dumps({'recording':item,'audio_sha256':sha,'settings_hash':signature,'course_profile':course}), now, duplicate['id']))
                    added += 1
                continue
            cur = conn.execute("INSERT OR IGNORE INTO jobs VALUES (?,?,?,?,?,?,?,?,?,?)", (uuid.uuid4().hex, item["id"], key,
                json.dumps({"recording": item, "audio_sha256": sha, "settings_hash": signature, "course_profile": course}), "QUEUED", now, now, None, None, None))
            added += cur.rowcount
    from .recording_library import finish
    for item, path in reuse_archives:
        finish(workspace, item, path)
    return {"status": "QUEUED", "added": added, "completed_reused": len(reuse_archives), "skipped": skipped, "notices": notices, "queue": status(workspace)}


def source_gone(conn, identifier, items):
    """The file of this job is not in the collection any more. If the same audio is also in another file, that one is
    transcribed in its place; otherwise a waiting job is over. `items` are the recordings that are there now."""
    row = conn.execute('SELECT * FROM jobs WHERE id=?', (identifier,)).fetchone()
    there = {item['id']: item for item in items if item['audio_available']}
    for alias in conn.execute('SELECT * FROM recording_aliases WHERE job_id=?', (identifier,)).fetchall():
        copy = there.get(alias['recording_id'])
        stat = copy and Path(copy['path']).stat()
        if stat and (stat.st_mtime_ns, stat.st_size) == (alias['mtime_ns'], alias['size']):
            conn.execute('UPDATE jobs SET recording_id=?,payload=?,updated=? WHERE id=?',
                         (copy['id'], json.dumps({**json.loads(row['payload']), 'recording': copy}), time.time(), identifier))
            conn.execute('DELETE FROM recording_aliases WHERE recording_id=?', (copy['id'],))
            return copy
    conn.execute("UPDATE jobs SET status='CANCELLED',error='Audio rimosso dalla raccolta',updated=? WHERE id=? AND status='QUEUED'", (time.time(), identifier))
    return None


def _same_audio(conn, item, identifier, key):
    """Another job for the same audio and settings: when it is done or on its way, this recording follows it and `identifier`
    is over. One that led nowhere gives way."""
    other = conn.execute('SELECT id,status,result FROM jobs WHERE cache_key=? AND id!=?', (key, identifier)).fetchone()
    if other is None:
        return None
    if other['status'] not in {'QUEUED', 'RUNNING', 'COMPLETED'}:
        conn.execute("UPDATE jobs SET cache_key='replaced:'||id WHERE id=?", (other['id'],))
        return None
    stat = Path(item['path']).stat()
    conn.execute('INSERT OR REPLACE INTO recording_aliases VALUES (?,?,?,?)', (item['id'], other['id'], stat.st_mtime_ns, stat.st_size))
    conn.execute("UPDATE jobs SET status='CANCELLED',error='Sorgente già presente nella coda con le stesse impostazioni',pid=NULL,updated=? WHERE id=?", (time.time(), identifier))
    return other


def _finish_copy(workspace, item, other):
    """The recording gets the text that was already heard from an identical one."""
    if other['status'] == 'COMPLETED' and other['result']:
        from .recording_library import finish
        finish(workspace, item, json.loads(other['result'])['transcript_json'])


def refresh_queued_association(workspace, identifier):
    """Reconcile inference before admission; never touch an active/frozen worker."""
    from .asr import cache_identity
    from .recording_library import save
    with database(workspace, readonly=True) as conn:
        row = conn.execute("SELECT * FROM jobs WHERE id=? AND status='QUEUED'", (identifier,)).fetchone()
    if row is None:
        return False
    payload = json.loads(row['payload'])
    old = payload['recording']
    items = library(workspace)
    current = next((r for r in items if r['id'] == old['id']), None)
    if current is None:
        with database(workspace) as conn:
            source_gone(conn, identifier, items)
        return False
    fields = ('path', 'title', 'course_code', 'lecture_id', 'association_source', 'association_filename', 'association_state')
    if all(old.get(k) == current.get(k) for k in fields):
        return True
    if not current['audio_available'] or not current['stable']:
        with database(workspace) as conn:
            conn.execute("UPDATE jobs SET error=?,updated=? WHERE id=? AND status='QUEUED' AND payload=?", (NOT_HERE, time.time(), identifier, row['payload']))
        return False
    association_changed = current.get('association_source') == 'filename' and (old.get('course_code'), old.get('lecture_id')) != (current.get('course_code'), current.get('lecture_id'))
    course = profile(workspace, current) if association_changed else payload.get('course_profile') or profile(workspace, current)
    sha, signature, key, _ = cache_identity(workspace, course, Path(current['path']))
    if sha != payload['audio_sha256']:
        # A rename never authorizes transcription of different source bytes.
        with database(workspace) as conn:
            conn.execute("UPDATE jobs SET status='FAILED',error='Il contenuto audio è cambiato: scegli Riprova per elaborare la nuova sorgente.',updated=? WHERE id=? AND status='QUEUED' AND payload=?", (time.time(), identifier, row['payload']))
        return False
    payload.update(recording=current, course_profile=course, settings_hash=signature)
    with database(workspace) as conn:
        conn.execute('BEGIN IMMEDIATE')
        owned = conn.execute("SELECT 1 FROM jobs WHERE id=? AND status='QUEUED' AND payload=?", (identifier, row['payload'])).fetchone()
        if owned is None:
            return False
        other = _same_audio(conn, current, identifier, key)
        if other is None:
            conn.execute('INSERT INTO queue_events(job_id,action,created,detail) VALUES (?,?,?,?)', (identifier, 'association_refresh', time.time(), row['payload']))
            conn.execute("UPDATE jobs SET payload=?,cache_key=?,updated=?,error=NULL WHERE id=?", (json.dumps(payload), key, time.time(), identifier))
    if other:
        _finish_copy(workspace, current, other)
        return False
    save(workspace, current)
    return True


def configure(workspace, *, parallel=None, paused=None):
    with database(workspace) as conn:
        conn.execute("BEGIN IMMEDIATE")
        value = settings(workspace)
        if parallel is not None:
            if type(parallel) is not int or not 1 <= parallel <= 4:
                raise ValueError("Puoi trascrivere da 1 a 4 registrazioni insieme.")
            value["parallel"] = parallel
        if paused is not None:
            value["paused"] = bool(paused)
        atomic_json_write(root(workspace) / "settings.json", value)
        atomic_json_write(workspace.state_dir / "asr-concurrency.json", {"parallel": value["parallel"]})
    return {"status": "PAUSED" if value["paused"] else "RESUMED", **value,
            "message": "Coda in pausa: i lavori in attesa sono conservati; quelli già avviati termineranno." if value['paused']
                       else "Coda attiva: i lavori partiranno nei limiti delle risorse disponibili."}


def clear(workspace):
    with database(workspace) as conn:
        conn.execute('BEGIN IMMEDIATE')
        rows = conn.execute("SELECT id,payload FROM jobs WHERE status='QUEUED'").fetchall()
        now = time.time()
        for row in rows:
            conn.execute("INSERT INTO queue_events(job_id,action,created,detail) VALUES (?,?,?,?)",
                         (row['id'], 'clear', now, row['payload']))
        conn.execute("UPDATE jobs SET status='CANCELLED',error=NULL,pid=NULL,updated=? WHERE status='QUEUED'", (now,))
        running = conn.execute("SELECT COUNT(*) FROM jobs WHERE status IN ('RUNNING','CANCELLING')").fetchone()[0]
        paused = settings(workspace)['paused']
    return {'status':'OK', 'removed':len(rows), 'running':running, 'paused':paused,
            'message':(f'{len(rows)} lavori rimossi' if len(rows) != 1 else '1 lavoro rimosso') + '; ' + (f'{running} già avviati continuano.' if running != 1 else '1 già avviato continua.') + ' L’audio è conservato.'}


def ui_lease(workspace, session, *, opened=True):
    session = str(uuid.UUID(session))
    with database(workspace) as conn:
        conn.execute("BEGIN IMMEDIATE")
        root(workspace).mkdir(parents=True, exist_ok=True, mode=0o700)
        current = _kept(workspace, 'ui.json', {})
        tombstone = root(workspace) / "closed" / session
        if opened and tombstone.is_file():
            return {"status": "CLOSED"}
        if opened or current.get("session") == session:
            if not opened:
                tombstone.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                tombstone.touch(mode=0o600)
            atomic_json_write(root(workspace) / "ui.json", {"session": session, "expires_at": time.time() + 15 if opened else 0, "closed": not opened})
        return {"status": "OK"}

def _worker_command(workspace, action, identifier=None):
    python_flags = ["-I", "-X", "utf8"] if os.name == "nt" else []
    return [sys.executable, *python_flags, "-m", "mynotes", "transcription-queue", action,
            "--workspace", str(workspace.root)] + (["--job", identifier] if identifier else [])


def runner_active(workspace):
    """True while a queue runner holds runner.lock; the probe never blocks.

    The probe holds the lock only for an instant. A runner starting in that
    instant exits as if another runner were active, which is harmless because
    a probe that finds the lock free is followed by launching a runner.
    """
    path = root(workspace) / "runner.lock"
    if not path.is_file():
        return False
    try:
        with path.open("a+") as lease:
            try:
                file_lock.flock(lease, file_lock.LOCK_EX | file_lock.LOCK_NB)
            except BlockingIOError:
                return True
            file_lock.flock(lease, file_lock.LOCK_UN)
    except OSError:
        return False  # Unknown: launch as before; a redundant runner exits at once.
    return False


# What stops the whole queue, not one recording: the runner writes it, looks again and goes on by itself.
HOLDS = {'MEMORY': 'In attesa di memoria disponibile',
         'DISK_FULL': 'Lo spazio sul disco non basta per la prossima registrazione: libera spazio e la coda riparte da sola.',
         'FOLDER_AWAY': 'La cartella delle registrazioni non si apre: ricollega il disco, o rimettila dov’era. Poi la coda riparte da sola.',
         'ENGINE_MISSING': 'Il programma che trascrive non è completo su questo computer: apri le Impostazioni e installa o ripara i componenti. '
                           'Poi la coda riparte da sola.'}
NOT_HERE = 'L’audio non è ancora pronto su questo computer: aspetta che finisca di essere salvato.'


def _no_room(workspace, recording):
    """A transcription works on a copy of the recording and on its WAV, 32 KB a second. Better to wait than to fail thirty times."""
    try:
        needed = 2 * Path(recording['path']).stat().st_size + 32000 * (recording.get('duration') or 4 * 3600) + 50_000_000
        return shutil.disk_usage(workspace.root).free < needed
    except OSError:
        return False


def _obstacle(workspace, identifier):
    from .asr import engine_ready
    with database(workspace, readonly=True) as conn:
        row = conn.execute("SELECT payload FROM jobs WHERE id=?", (identifier,)).fetchone()
    payload = json.loads(row['payload']) if row else {}
    if not payload.get('course_profile'):
        return None
    from .recording_library import away, folder, options
    missing = away(workspace)
    return ('FOLDER_AWAY' if missing and (options(workspace).get('folder') and folder(workspace).resolve() in missing or any(Path(payload['recording']['path']).is_relative_to(base) for base in missing))
            else 'DISK_FULL' if _no_room(workspace, payload['recording'])
            else None if engine_ready(workspace, payload['course_profile']['transcription']) else 'ENGINE_MISSING')


def runner_needed(workspace):
    """True when a runner would do something: start, reconcile or re-check a hold.

    With nothing queued, running or cancelling, a runner only rewrites
    wait.json and exits; status() reads back only the memory hold from it.
    """
    if queue_has_work(workspace):
        return True
    return _kept(workspace, 'wait.json', {}).get('reason') in HOLDS.values()


def launch_runner(workspace):
    """Start the queue runner when it has work and none is running; returns the process or None."""
    if runner_active(workspace):
        return None
    try:
        needed = runner_needed(workspace)
    except (OSError, ValueError, sqlite3.Error):
        needed = True  # Unknown: launch as before; an idle runner exits at once.
    if not needed:
        return None
    root(workspace).mkdir(parents=True, exist_ok=True, mode=0o700)
    from .provider_process import popen_detached
    with (root(workspace) / "runner.log").open("ab") as log:
        # Outside the caller's session or job object: the runner keeps the queue
        # going when the app or `mynotes serve` that started it exits.
        return popen_detached(_worker_command(workspace, "run"), popen=subprocess.Popen,
                              stdin=subprocess.DEVNULL, stdout=log, stderr=log)


@contextmanager
def _worker_processes():
    children = {}
    try:
        yield children
    finally:
        for _, job in children.values():
            if job:
                job.close()


def _start_worker(workspace, identifier):
    command = _worker_command(workspace, "worker", identifier)
    options = dict(stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if os.name == "nt":
        from .provider_process import WindowsJob
        job = WindowsJob()
        try:
            return job.start(command, **options), job
        except BaseException:
            job.close()
            raise
    return subprocess.Popen(command, start_new_session=True, **options), None


def run_job(workspace, identifier, *, engines=None):
    with present(workspace):
        return _run_job(workspace, identifier, engines=engines)


def _run_job(workspace, identifier, *, engines=None):
    from .asr import ENGINE_MISSING, ASRBusyError, ASRReviewError, ASRError, ArgmaxEngine, cache_identity, transcribe_audio
    if hasattr(os, "nice"):
        try:
            os.nice(10)
        except OSError:
            pass
    with database(workspace) as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT * FROM jobs WHERE id=?", (identifier,)).fetchone()
        if row is None or row["status"] != "RUNNING" or row["pid"] != os.getpid():
            raise ValueError("Queue worker does not own this job")
        payload = json.loads(row["payload"])
    from .asr_progress import AttemptProgress, continuous_time
    preparation_dir = root(workspace) / 'preparation' / identifier
    preparation_attempt = preparation_dir / 'attempts' / (payload.get('_claim') or uuid.uuid4().hex)
    preparation_attempt.mkdir(parents=True, exist_ok=True, mode=0o700)
    prep = AttemptProgress(workspace, preparation_dir, preparation_attempt,
        {'lecture_id':payload['recording'].get('lecture_id') or payload['recording']['id'],
         'attempt_id':None, 'job_id':identifier, 'claim_id':payload.get('_claim'), 'pid':os.getpid(), 'status':'RUNNING',
         'started_at':payload.get('started_at', time.time()), 'started_clock':payload.get('started_clock', continuous_time())}).start()
    item, outcome, result, error, saved_payload = payload["recording"], "FAILED", None, None, row['payload']
    from .recording_library import resolve_path
    item['path'] = str(resolve_path(workspace, item['path'], recording_id=item['id']))
    try:
        course = payload.get("course_profile") or profile(workspace, item)
        sha, signature, key, registry = cache_identity(workspace, course, Path(item["path"]), engines=engines)
        if sha != payload["audio_sha256"]:
            raise ValueError("Il file audio è cambiato mentre era in coda: aggiungi di nuovo la registrazione.")
        if signature != payload["settings_hash"]:
            # The profile of the course is the one of when it was queued: only the engine was repaired or updated since.
            with database(workspace) as conn:
                conn.execute("UPDATE OR IGNORE jobs SET cache_key=? WHERE id=?", (key, identifier))
        if engines is None:
            for name in ("primary_engine", "secondary_engine", "extra_pass_engine"):
                engine = registry.get(course["transcription"].get(name))
                if name == "primary_engine" and engine is None:
                    raise ValueError(ENGINE_MISSING)
                if isinstance(engine, ArgmaxEngine) and not any((p / "AudioEncoder.mlmodelc").is_dir() for p in engine.model_dir.rglob("*" + course["transcription"][name.replace("engine", "model")])):
                    raise ValueError(ENGINE_MISSING)
        prep.finish('HANDED_OFF')
        manifest = transcribe_audio(workspace, item.get('lecture_id') or item['id'], course, Path(item['path']),
            recording_id=item['id'] if item.get('storage_recording_id') or not item.get('lecture_id') else None,
            engines=engines, force=payload.get('force', False), recover_from=payload.get('recover_from'),
            queue_context={'job_id':identifier, 'claim_id':payload.get('_claim'),
                           **({'recovery_notice':'Il risultato precedente non è riutilizzabile; trascrivo nuovamente l’audio.'} if payload.get('recovery_fallback') else {}),
                           **({k:payload[k] for k in ('started_at','started_clock') if k in payload})})
        directory = asr_directory(workspace, item)
        result = {'status': manifest['status'], 'transcript_json': str(directory / 'transcript.json'),
            'transcript_text': str(directory / 'transcript.txt'), 'segments': len(manifest['segments']),
            **{k: manifest[k] for k in ('archive_status', 'archive_error', 'current_audio_path', 'export_text', 'quality_summary', 'language_check') if k in manifest}}
        outcome = "COMPLETED"
        if result.get('archive_status') == 'PENDING' and not result.get('export_text'):
            outcome, error = 'FAILED', 'La trascrizione è pronta, ma non riesco a salvarne il testo. ' + (result.get('archive_error') or '')
    except ASRBusyError as e:
        outcome, error = "QUEUED", said(e)
    except ASRReviewError as e:
        from .asr_recovery import review_message
        outcome, error = "NEEDS_REVIEW", review_message(e)
    except (KeyboardInterrupt, SystemExit) as e:
        outcome, saved_payload = _after_a_stop(row['payload'])  # A cancelled one is told apart below, by its state.
        error = str(e) if outcome == 'INTERRUPTED' else None
    except (ValueError, OSError, ASRError) as e:
        outcome, error = "FAILED", str(e) if isinstance(e, ASRError) else said(e)  # Of these the technical words tell the cause: see asr_outcome.
    finally:
        if not prep.state.get('finished_at'):
            prep.finish(outcome, error=error)
        with database(workspace) as conn:
            conn.execute("UPDATE jobs SET status=CASE WHEN status='CANCELLING' THEN 'CANCELLED' ELSE ? END, payload=?, updated=?, error=?, result=?, pid=NULL WHERE id=? AND status IN ('RUNNING','CANCELLING') AND pid=? AND payload=?", (outcome, saved_payload, time.time(), error, json.dumps(result) if result else None, identifier, os.getpid(), row['payload']))
    if outcome == 'COMPLETED' and result:
        from .recording_library import discover, finish
        with database(workspace, readonly=True) as conn:
            committed = conn.execute("SELECT status FROM jobs WHERE id=?", (identifier,)).fetchone()
            ids = {r['recording_id'] for r in conn.execute('SELECT recording_id FROM recording_aliases WHERE job_id=?', (identifier,))}
        if committed and committed['status'] == 'COMPLETED':
            for alias in discover(workspace):
                if alias['id'] in ids and alias['id'] != item['id']:
                    finish(workspace, alias, result['transcript_json'])
    return {**(result or {}), "status": outcome, "job": identifier, **({"message": explain(error)[1]} if error else {})}


def _after_a_stop(payload):
    """(status, payload) of a transcription that stopped though nobody asked: the computer was turned off, or the process
    was killed. It goes back in the queue by itself, once, and only if the queue had started it."""
    value = json.loads(payload)
    if value.get('resumed') or 'started_at' not in value:
        return 'INTERRUPTED', payload
    del value['started_at']
    return 'QUEUED', json.dumps({**value, 'resumed': True})


def _settle(conn, row):
    """The process of this job is gone without a word."""
    status, payload = ('CANCELLED', row['payload']) if row['status'] == 'CANCELLING' else _after_a_stop(row['payload'])
    conn.execute('UPDATE jobs SET status=?,payload=?,error=?,pid=NULL,updated=? WHERE id=? AND pid IS ?',
                 (status, payload, 'Worker stopped before completion' if status == 'INTERRUPTED' else None, time.time(), row['id'], row['pid']))


def run(workspace, *, tick=1):
    from .asr import ASRError
    directory = root(workspace)
    directory.mkdir(parents=True, exist_ok=True)
    pressure_checked, pressure_hold = 0, False
    with (directory / "runner.lock").open("a+") as lease, _worker_processes() as children:
        try:
            file_lock.flock(lease, file_lock.LOCK_EX | file_lock.LOCK_NB)
        except BlockingIOError:
            return
        with database(workspace) as conn:  # Those of a job that seems to be running are needed: they tell that it is not.
            running = {f"{row['pid']}.lock" for row in conn.execute("SELECT pid FROM jobs WHERE status IN ('RUNNING','CANCELLING')")}
        for path in (directory / 'workers').glob('*.lock'):
            if path.name not in running and not file_lock.held(path):
                path.unlink(missing_ok=True)
        hold = None
        for turn in count():
            if turn:
                time.sleep(tick * 5 if hold else tick)
            for key, (child, job) in list(children.items()):
                if child.poll() is not None:
                    if job:
                        job.close()
                    del children[key]
                    with database(workspace) as conn:
                        for row in conn.execute("SELECT * FROM jobs WHERE id=? AND pid=? AND status IN ('RUNNING','CANCELLING')", (key, child.pid)).fetchall():
                            _settle(conn, row)
            with database(workspace) as conn:
                for row in conn.execute("SELECT * FROM jobs WHERE status IN ('RUNNING','CANCELLING')").fetchall():
                    if row["status"] == "CANCELLING" and row["id"] in children:
                        child, job = children[row["id"]]
                        if job and child.pid == row["pid"]:
                            job.close()
                    if not _alive(row['pid'], workspace):
                        _settle(conn, row)
            snapshot = status(workspace)
            ready = snapshot["ui_open"] and not snapshot["paused"]
            if not ready and not children:
                return
            if sys.platform == "darwin" and time.monotonic() - pressure_checked >= 15:
                pressure_checked = time.monotonic()
                try:
                    output = subprocess.run(["/usr/bin/memory_pressure", "-Q"], capture_output=True, text=True, timeout=3)
                    match = re.search(r"free percentage:\s*(\d+)%", output.stdout)
                    pressure_hold = bool(match and int(match[1]) < 8)
                except (OSError, subprocess.TimeoutExpired):
                    pressure_hold = False
            pending = None
            if ready and len(children) < snapshot["parallel"]:
                waiting = [j for j in snapshot["jobs"] if j["status"] == "QUEUED" and (not j.get("error") or abs(time.time() - j["updated"]) >= 10)]
                # One on a disk that is not connected waits without stopping the others.
                pending = next((j for j in waiting if j["source_present"]), next(iter(waiting), None))
            hold = 'MEMORY' if pressure_hold else pending and _obstacle(workspace, pending['id'])
            reason = HOLDS.get(hold) or ("In pausa" if snapshot["paused"] else "In attesa dell’apertura di MyNotes" if not snapshot["ui_open"] else None)
            if _kept(workspace, 'wait.json', {'reason': ''}) != {'reason': reason}:
                try:
                    atomic_json_write(directory / "wait.json", {"reason": reason})
                except OSError:
                    pass  # Only what is shown: never a reason to stop.
            if ready and not hold and len(children) < snapshot["parallel"]:
                if pending:
                    try:
                        if not refresh_queued_association(workspace, pending['id']):
                            continue
                    except (OSError, ValueError, ASRError) as error:
                        with database(workspace) as conn:
                            conn.execute("UPDATE jobs SET status='FAILED',error=?,updated=? WHERE id=? AND status='QUEUED'", ('Preparazione della trascrizione non riuscita. ' + said(error), time.time(), pending['id']))
                        continue
                    with database(workspace) as conn:
                        conn.execute("BEGIN IMMEDIATE")
                        controls = settings(workspace)
                        ui = _kept(workspace, 'ui.json', {})
                        closed = (root(workspace) / 'closed' / str(ui.get('session', 'none'))).is_file()
                        admitted = conn.execute("SELECT COUNT(*) FROM jobs WHERE status IN ('RUNNING','CANCELLING')").fetchone()[0]
                        if controls['paused'] or closed or ui.get('expires_at', 0) <= time.time() or admitted >= controls['parallel']:
                            continue
                        owned = conn.execute("SELECT status,payload FROM jobs WHERE id=?", (pending['id'],)).fetchone()
                        if not owned or owned['status'] != 'QUEUED':
                            continue
                        # The child waits for the parent to commit its claim.
                        child, job = _start_worker(workspace, pending["id"])
                        children[pending["id"]] = (child, job)
                        from .asr_progress import continuous_time
                        payload = json.loads(owned['payload'])
                        payload.update(_claim=uuid.uuid4().hex, started_at=time.time(), started_clock=continuous_time())
                        conn.execute("UPDATE jobs SET status='RUNNING',pid=?,updated=?,payload=? WHERE id=? AND status='QUEUED'", (child.pid, time.time(), json.dumps(payload), pending["id"]))
                elif not children:
                    return


def change_job(workspace, identifier, action):
    """Serialize user transitions with runner claims; keep attempt files intact."""
    import signal
    from .recording_library import resolve_path, sync
    if action in {'retry', 'restart', 'recover'}:
        target = next((j for j in status(workspace)['jobs'] if j['id'] == identifier), None)
        if target:
            if not target['source_present']:
                sync(workspace)  # Renamed or moved since the page was read: found again, as when it is queued.
            source = next((i for i in library(workspace) if i['id'] == target['recording_id']), None)
            if source and not source.get('source_selected', True):
                raise ValueError('Scegli questa sorgente audio prima di avviare un nuovo tentativo.')
    pid = other = None
    if action not in {'retry', 'restart', 'recover', 'remove', 'cancel'}:
        raise ValueError('Questa azione non si può fare adesso: aggiorna la pagina e riprova. Non ho cambiato nulla.')
    with database(workspace) as conn:
        conn.execute('BEGIN IMMEDIATE')
        row = conn.execute('SELECT * FROM jobs WHERE id=?', (identifier,)).fetchone()
        if row is None:
            raise ValueError('Questa trascrizione non è più in coda: aggiorna la pagina.')
        if action == "cancel" and row["status"] not in {"QUEUED", "RUNNING", "CANCELLING"}:
            return {"status": "OK", "message": "Il tentativo è già terminato."}
        live = row['pid'] and _alive(row['pid'], workspace)
        if action == 'remove' and row['status'] == 'CANCELLED':
            return {'status':'OK', 'message':'Registrazione già rimossa dalla coda; audio conservato.'}
        if action == 'remove' and row['status'] != 'QUEUED':
            raise ValueError('Solo un lavoro in attesa può essere rimosso dalla coda')
        if action in {'retry', 'restart', 'recover'} and (live or row['status'] == 'QUEUED'):
            raise ValueError('Questa trascrizione è già in corso: aspetta che finisca, oppure interrompila.' if live else 'Questa registrazione è già in coda: aspetta il suo turno.')
        payload = json.loads(row['payload'])
        if action in {'retry', 'restart', 'recover'}:
            previous = payload['recording']
            items = library(workspace)
            listed = next((r for r in items if r['id'] == previous['id']), None)
            if listed is None and (copy := source_gone(conn, identifier, items)):
                listed = previous = copy
            current_recording = listed or previous
            item = current_recording if current_recording.get('association_source') == 'filename' else previous
            payload['recording'] = item
            item['path'] = str(resolve_path(workspace, item['path'], recording_id=item['id']))
            from .ingestion import is_stable
            if not Path(item['path']).is_file():
                raise FileNotFoundError(errno.ENOENT, 'No such file', item['path'])
            if not (listed['stable'] if listed else is_stable(Path(item['path']), workspace.configuration_store().load()['ingestion']['stable_seconds'])):
                raise ValueError(NOT_HERE)
            from .asr import cache_identity
            changed_association = item.get('association_source') == 'filename' and (item.get('course_code'), item.get('lecture_id')) != (previous.get('course_code'), previous.get('lecture_id'))
            course = deepcopy(profile(workspace, item) if changed_association else payload.get('course_profile') or profile(workspace, item))
            current = profile(workspace, item)['transcription']
            if current.get('tools', {}).get('fluidaudio'):
                course['transcription']['tools']['fluidaudio'] = current['tools']['fluidaudio']
            sha, signature, key, _ = cache_identity(workspace, course, Path(item['path']))
            source_changed = sha != payload['audio_sha256']
            if source_changed:
                conn.execute("INSERT INTO queue_events(job_id,action,created,detail) VALUES (?,?,?,?)",
                             (identifier, 'source_version', time.time(), row['payload']))
                payload['audio_sha256'] = sha
                payload['force'] = True
            payload.pop('recover_from', None)
            if action == 'recover':
                from .asr_recovery import attest_recovery
                try:
                    if source_changed:
                        raise ValueError('Questo file è cambiato da quando l’avevi scelto: sceglilo di nuovo.')
                    payload['recover_from'] = attest_recovery(asr_directory(workspace, item), sha, course['transcription']['primary_model'])
                except (OSError, ValueError) as error:
                    payload['recovery_fallback'] = str(error)
                    payload['force'] = True
            payload.update(course_profile=course, settings_hash=signature, force=action == 'restart' or source_changed or bool(payload.get('recovery_fallback')), _claim=uuid.uuid4().hex)
            for key_name in ('started_at', 'started_clock', 'resumed'): payload.pop(key_name, None)
            other = _same_audio(conn, item, identifier, key)
            if other is None:
                conn.execute("UPDATE jobs SET status='QUEUED',payload=?,cache_key=?,error=NULL,pid=NULL,updated=? WHERE id=?", (json.dumps(payload), key, time.time(), identifier))
        else:
            pid = row['pid'] if action == 'cancel' and live else None
            state = 'CANCELLING' if pid else 'CANCELLED'
            conn.execute("INSERT INTO queue_events(job_id,action,created,detail) VALUES (?,?,?,?)",
                         (identifier, action, time.time(), row['payload']))
            conn.execute('UPDATE jobs SET status=?,error=NULL,updated=? WHERE id=?', (state, time.time(), identifier))
    if pid and os.name != "nt":
        # The worker's SIGTERM handler tears down only its own dedicated ASR group.
        try: os.kill(pid, signal.SIGTERM)
        except ProcessLookupError: pass
    if other:
        _finish_copy(workspace, item, other)
        message = ("Lo stesso audio era già trascritto: uso quel testo." if other['status'] == 'COMPLETED'
                   else "Lo stesso audio è già in coda: il testo varrà per tutti e due i file.")
    elif action == "cancel":
        message = "Interruzione richiesta; audio conservato." if pid else "Tentativo annullato; audio conservato."
    elif action == "remove":
        message = "La registrazione è fuori dalla coda. L’audio è conservato."
    else:
        message = "Nuovo tentativo aggiunto alla coda."
    return {"status": "OK", "message": message}


def add_parser(subparsers):
    parser = subparsers.add_parser("transcription-queue", help="local recording transcription queue")
    commands = parser.add_subparsers(dest="queue_command", required=True)
    for action in ("library", "transcripts", "rename-transcript", "enqueue", "status", "pause", "resume", "clear", "configure", "heartbeat", "close", "retry", "restart", "recover", "remove", "cancel", "finish", "folder", "relink", "download", "associate", "rename", "playable", "inspect-audio", "import-audio", "prefer-audio", "exclude-audio", "restore-audio", "prepare-trash", "associate-audio", "verify-library", "lessons", "lesson-edit", "course-profile", "run", "worker"):
        command = commands.add_parser(action)
        command.add_argument("--workspace")
        command.add_argument("--json", action="store_true")
        if action == 'course-profile':
            command.add_argument('--course', required=True)
        if action == 'lesson-edit':
            command.add_argument('--file', required=True)
        if action == 'associate-audio':
            command.add_argument('--recording', required=True)
            command.add_argument('--file', required=True)
        if action in {'inspect-audio', 'import-audio'}:
            command.add_argument('--file', required=True)
        if action in {'prefer-audio', 'exclude-audio', 'restore-audio', 'prepare-trash'}:
            command.add_argument('--recording', required=True)
        if action == "rename-transcript":
            command.add_argument("--transcript", required=True)
            command.add_argument("--name", required=True)
        if action in {"library", "transcripts"}:
            command.add_argument("--sync", action="store_true")
            command.add_argument("--query")
            command.add_argument("--date", help="event date in its calendar timezone, YYYY-MM-DD")
            command.add_argument("--course")
        if action in {"enqueue", "configure"}:
            command.add_argument("--parallel", type=int, default=None)
        if action == "enqueue":
            target = command.add_mutually_exclusive_group(required=True)
            target.add_argument("--all-untranscribed", action="store_true")
            target.add_argument("--recording", help="enqueue only this recording ID")
            target.add_argument("--ready-recording", action="append", help="enqueue only these ready recording IDs")
        if action in {"heartbeat", "close"}:
            command.add_argument("--session", required=True)
        if action in {"worker", "retry", "restart", "recover", "remove", "cancel"}:
            command.add_argument("--job", required=True)
        if action in {'folder', 'relink', 'playable'}:
            command.add_argument('--path', required=True)
        if action in {'finish', 'relink', 'download', 'associate'}:
            command.add_argument('--recording', required=True)
        if action == 'associate':
            command.add_argument('--course', required=True)
            command.add_argument('--lesson', type=int)
        if action == "rename":
            command.add_argument("--recording", required=True)
            command.add_argument("--title", required=True)


def run_cli(args):
    from .workspace import Workspace
    ws, action = Workspace.from_value(args.workspace).require(), args.queue_command
    if action == 'lessons':
        from .lesson_registry import listing
        value = {'status': 'OK', 'lessons': listing(ws)}
    elif action == 'course-profile':
        from .lesson_registry import profile
        value = profile(ws, args.course)
    elif action == 'lesson-edit':
        from .lesson_registry import action as edit, renumber, move_audio, trash_completed, update_lesson, resume_renames
        payload = json.loads(Path(args.file).read_text())
        if payload.get('action') == 'resume-renames':
            value = resume_renames(ws, payload['id'])
        elif payload.get('action') in {'update', 'create'}:
            value = update_lesson(ws, payload)
        elif payload.get('action') == 'renumber':
            value = renumber(ws, payload.get('changes'), preview=payload.get('preview') is True, expected=payload.get('token'))
        elif payload.get('action') == 'move-audio':
            value = move_audio(ws, payload.get('recording'), payload.get('target'), preview=payload.get('preview') is True, expected=payload.get('token'))
        elif payload.get('action') == 'join-transcripts':
            from .transcript_library import join_transcripts
            value = join_transcripts(ws, payload.get('id'), payload.get('transcripts'))
        elif payload.get('action') == 'trash-completed':
            value = trash_completed(ws, payload['id'], payload.get('completed', []))
        else: value = edit(ws, payload)
    elif action in {'inspect-audio', 'import-audio'}:
        from .audio_sources import import_audio
        from .lesson_registry import inspect_imports
        payload = json.loads(Path(args.file).read_text())
        if action == 'import-audio' and 'items' in payload:
            from .lesson_registry import import_items
            value = import_items(ws, payload['items'])
        else:
            value = ({'status': 'OK', 'files': inspect_imports(ws, payload['paths'])}
                 if action == 'inspect-audio' else import_audio(ws, payload['paths'], event_id=payload.get('event_id'), course=payload.get('course'), lesson=payload.get('lesson')))

    elif action == 'associate-audio':
        from .audio_sources import associate
        payload = json.loads(Path(args.file).read_text())
        value = associate(ws, args.recording, event_id=payload.get('event_id'), course=payload.get('course'), lesson=payload.get('lesson'))
    elif action in {'prefer-audio', 'exclude-audio', 'restore-audio', 'prepare-trash'}:
        from .audio_sources import choose
        value = choose(ws, args.recording, action)
    elif action == "verify-library":
        from .recording_library import sync, tidy
        tidy(ws)
        sync(ws)
        from .transcript_library import not_read
        texts = not_read(ws)
        value = {"status": "OK", "not_read": texts, "message": "File della raccolta verificati. Nessuna nuova trascrizione avviata." + (
            "" if not texts else f" «{texts[0]}» non è un TXT: per usarlo aggiungilo con Importa." if len(texts) == 1 else
            f" {len(texts)} testi non sono TXT, come «{texts[0]}»: per usarli aggiungili con Importa.")}
    elif action == "rename-transcript":
        from .transcript_library import rename
        value = rename(ws, args.transcript, args.name)
    elif action == "transcripts":
        from .transcript_library import scan
        value = {"status": "OK", "transcripts": scan(ws, persist=getattr(args, "sync", False))}
    elif action == "library":
        from .recording_library import sync
        if getattr(args, 'sync', False): sync(ws)
        value = library_view(ws, query=args.query, date=args.date, course=args.course)
    elif action == "enqueue":
        value = enqueue(ws, args.parallel, recording_id=args.recording, ready_recording_ids=args.ready_recording)
        launch_runner(ws)
    elif action == "status":
        value = status(ws)
    elif action == "clear":
        value = clear(ws)
    elif action in {"pause", "resume", "configure"}:
        value = configure(ws, **({"parallel": args.parallel} if action == "configure" else {"paused": action == "pause"}))
        if action == "resume":
            launch_runner(ws)
    elif action in {"heartbeat", "close"}:
        value = ui_lease(ws, args.session, opened=action == "heartbeat")
        if action == "heartbeat" and (root(ws) / "queue.sqlite3").exists():
            launch_runner(ws)
    elif action == "rename":
        title = args.title.strip()
        if not title or len(title) > 120 or any(ord(c) < 32 for c in title):
            raise ValueError("Il titolo deve contenere 1–120 caratteri stampabili")
        if not any(r["id"] == args.recording for r in library(ws)):
            raise ValueError("Questa registrazione non c’è più: aggiorna la pagina e scegline un’altra.")
        with database(ws) as conn:
            conn.execute("BEGIN IMMEDIATE")
            labels = _kept(ws, 'labels.json', {})
            labels[args.recording] = title
            atomic_json_write(root(ws) / "labels.json", labels)
        value = {"status": "OK"}
    elif action in {'retry', 'restart', 'recover', 'remove', 'cancel'}:
        value = change_job(ws, args.job, action)
        if action in {'retry', 'restart', 'recover'}: launch_runner(ws)
    elif action == 'folder':
        from .recording_library import set_folder
        value = set_folder(ws, args.path)
    elif action == 'download':
        from .ingestion import hydrate
        from .recording_library import sync
        item = next((r for r in library(ws) if r['id'] == args.recording), None)
        if not item or not Path(item['path']).is_file(): raise ValueError('Non trovo più questo audio: rimettilo dov’era, oppure aggiungilo di nuovo.')
        hydrate(Path(item['path'])); sync(ws)
        value = {'status': 'OK', 'message': 'Audio disponibile sul computer.'}
    elif action == 'associate':
        from .capture_associations import assign
        from .capture import CaptureStore
        value = assign(CaptureStore(ws), {'assignments': [{'recordingID': args.recording, 'courseCode': args.course, 'lessonNumber': args.lesson}]})
    elif action == 'playable':
        from .audio_sources import playable
        value = {'status': 'OK', 'path': str(playable(ws, args.path))}
    elif action == 'relink':
        from .recording_library import relink
        value = relink(ws, args.recording, args.path)
    elif action == 'finish':
        from .recording_library import finish
        item = next((r for r in library(ws) if r['id'] == args.recording), None)
        if not item: raise ValueError('Questa registrazione non c’è più: aggiorna la pagina e scegline un’altra.')
        value = {'status': 'OK', **finish(ws, item, item.get('transcript_json') or asr_directory(ws, item) / 'transcript.json')}
        if value.get('archive_status') == 'PENDING':
            value.update(status='DEFERRED', message=value.get('archive_error'))
        else:
            with database(ws) as conn:
                # One that was killed while it filed the recording has no result yet.
                for row in conn.execute("SELECT id,result,status,pid FROM jobs WHERE recording_id=? AND (result IS NOT NULL OR status IN ('RUNNING','INTERRUPTED'))", (item['id'],)).fetchall():
                    if row['status'] == 'RUNNING' and _alive(row['pid'], ws): continue
                    text = asr_directory(ws, item) / 'transcript.json'
                    result = json.loads(row['result'] or 'null') or {'transcript_json': str(text), 'transcript_text': str(text.with_suffix('.txt'))}
                    result.update(value)
                    conn.execute("UPDATE jobs SET status='COMPLETED',error=NULL,pid=NULL,result=? WHERE id=?", (json.dumps(result),row['id']))
    elif action == "worker":
        value = run_job(ws, args.job)
    else:
        run(ws); value = {"status": "STOPPED"}
    print(json.dumps(value, ensure_ascii=False))
    return 0
