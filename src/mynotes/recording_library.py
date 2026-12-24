"""Original audio catalogue and recoverable user-facing exports.

Only explicit sync/finish/configure commands write. Polling library() stays read-only.
Technical metadata and ASR attempts never belong in the user's audio folders.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from functools import wraps
from . import file_lock
from datetime import datetime, UTC
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time

from .refusals import said
from .utils import NOT_IN_A_NAME, atomic_json_write, file_sha256, give_name


def directory(ws):
    return ws.state_dir / 'recording-library'


_in_operation = ContextVar('recording_library_operation', default='')  # The mark of the workspace that holds the lock.


def locked(function):
    @wraps(function)
    def run(ws, *args, **kwargs):
        if _in_operation.get():
            return function(ws, *args, **kwargs)
        directory(ws).mkdir(parents=True, exist_ok=True, mode=0o700)
        with (directory(ws) / 'operation.lock').open('a+') as lease:
            file_lock.flock(lease, file_lock.LOCK_EX)
            token = _in_operation.set(_mark(ws))
            try: return function(ws, *args, **kwargs)
            finally: _in_operation.reset(token)
    return run


def _mark(ws):
    """Which workspace of which computer a temporary copy is of: the folder of the recordings may be shared."""
    return hashlib.sha256(f'{ws.root.resolve()}:{ws.root.stat().st_ino}'.encode()).hexdigest()[:8]


def temporary_copy(directory, kind='mynotes'):
    """A hidden file for a copy of a recording. Only inside an operation of the library: see `tidy`."""
    mark = _in_operation.get()
    return tempfile.NamedTemporaryFile(dir=directory, prefix=f'.{kind}-{mark}-' if mark else f'.{kind}-', delete=False)


@contextmanager
def at_leisure(ws):
    """True when this moment is good for something that can wait: the library is not working, and nobody starts meanwhile."""
    if _in_operation.get():
        yield False
        return
    directory(ws).mkdir(parents=True, exist_ok=True, mode=0o700)
    with (directory(ws) / 'operation.lock').open('a+') as lease:
        try:
            file_lock.flock(lease, file_lock.LOCK_EX | file_lock.LOCK_NB)
        except BlockingIOError:
            yield False
            return
        token = _in_operation.set(_mark(ws))
        try: yield True
        finally: _in_operation.reset(token)


def tidy(ws):
    """Remove the copies left behind by an import or a move that was stopped, often hundreds of MB. Returns the bytes freed.

    Only names that MyNotes gives, and only when nobody is writing them: this workspace holds its own lock now. Those of
    another workspace, another computer or an earlier version have no lock to look at, so they must be a day old.
    """
    if not _in_operation.get():
        with at_leisure(ws) as free:
            return tidy(ws) if free else 0  # An import is working: next time.
    freed = 0
    for place in (folder(ws), folder(ws) / 'processate'):
        try:
            for path in place.iterdir():
                name = re.fullmatch(r'\.(?:import|mynotes)-(?:([0-9a-f]{8})-)?[a-z0-9_]{8}', path.name)
                if not name or path.is_symlink() or not path.is_file():
                    continue
                state = path.stat()
                if name[1] == _in_operation.get() or time.time() - max(state.st_mtime, state.st_ctime) > 86400:
                    path.unlink(missing_ok=True)
                    freed += state.st_size
        except OSError:
            continue  # Only untidy: never a reason to stop.
    return freed


def drop_copies(ws):
    """Lessons transcribed by a version that kept the copies of their audio for ever. Returns the bytes freed.

    The same rule as for a transcription that ends now (see `asr.spare_audio`). It may read gigabytes: call it in the
    background. The lock of a lesson is taken only to remove, and one that is working is left for the next time.
    """
    from .asr import drop_files, segments_digest, spare_audio, validate_transcript
    from .lesson_registry import load
    from .workflow import WorkflowError, _generation_lock
    waiting = [place for place in (*ws.runs_dir.glob('_recordings/*/asr'), *ws.runs_dir.glob('*/asr'))
               if next(place.glob('attempts/*/original*'), None)]
    if not waiting:
        return 0
    try:
        found = discover(ws)
    except ValueError:
        return 0  # The collection is on a disk that is away: next time.
    freed = 0
    for place in waiting:
        try:
            state, manifest = place / 'status.json', place / 'transcript.json'
            before = state.read_bytes() if state.is_file() else b'{}', manifest.read_bytes()
            saved = json.loads(before[1])
            if (json.loads(before[0]).get('status', 'COMPLETED') != 'COMPLETED' or saved.get('status') != 'COMPLETED'
                    or saved.get('completion_policy') == 'text_saved' or validate_transcript(saved, saved.get('audio_duration_seconds'))
                    or saved.get('segments_sha256') != segments_digest(saved.get('segments'))):
                continue
            digest, identifier = saved['audio_sha256'], place.parent.name
            paths = [Path(item['path']) for item in found if item['id'] == identifier or item.get('audio_sha256') == digest]
            audio = next((path for path in [*paths, resolve_path(ws, saved['audio_path'])] if local_audio(path) and file_sha256(path) == digest), None)
            spare = spare_audio(place, audio, finished=True) if audio else []
            if spare:
                with _generation_lock(ws, str(place.parent.relative_to(ws.runs_dir))):
                    leaving = {path for row in load(ws)['lessons'].values() for path in row.get('pending_trash') or []}  # Listed to go to the bin.
                    if leaving.isdisjoint(map(str, spare)) and before == (state.read_bytes() if state.is_file() else b'{}', manifest.read_bytes()) and local_audio(audio):
                        freed += drop_files(spare)
        except (OSError, ValueError, TypeError, KeyError, AttributeError, WorkflowError):
            continue
    return freed


def options(ws):
    try:
        return json.loads((directory(ws) / 'settings.json').read_text())
    except FileNotFoundError:
        return {}


def folder(ws):
    from .capture import CaptureStore
    return Path(options(ws).get('folder') or CaptureStore(ws).config()['outputDirectory'])


def assert_reachable(base):
    """Nothing is pruned, and nothing is refused by surprise, while a disk or a cloud folder is away."""
    try:
        list(base.iterdir())
    except OSError as error:
        raise ValueError(f'Cartella audio non accessibile: «{base.name}». Se è su un disco esterno, ricollegalo. '
                         'Se l’hai spostata o rinominata, scegli di nuovo la cartella nelle impostazioni: le lezioni restano come sono.') from error


def away(ws, bases=None):
    """The folders of the recordings that cannot be read now: what was in them is not gone."""
    missing = []
    for base in roots(ws) if bases is None else bases:
        try:
            next(base.iterdir(), None)
        except OSError:
            missing.append(base)
    return missing


def unavailable(ws):
    """The linked folders that cannot be read now, each with what to tell the student: their recordings are missing from the library."""
    from .note_files import missing_disk
    ours, bases = our_folders(ws), roots(ws)
    return [{'folder': str(base), 'message': (missing_disk(base) or (
        f'Non riesco ad aprire la cartella «{base.name}»: controlla i suoi permessi.' if os.path.isdir(base) else
        f'Non trovo la cartella «{base.name}»: se è su un disco ricollegalo, se l’hai spostata sceglila di nuovo nei file del corso.'))
        + ' Le registrazioni che contiene torneranno in Raccolta: non ho cancellato nulla.'}
        for base in away(ws, bases) if bases[base] or base not in ours]


def linked_elsewhere(ws, audio):
    """The folders with recordings that are only links to another file, each with what to tell the student.

    MyNotes never follows them, so `audio`, the library, does not have them. One that it has all the same, because the real
    file is in a folder it watches or was imported, is not missing.
    """
    from .ingestion import recording_files, recording_folders
    from .path_links import is_link, link_target
    kinds = ws.configuration_store().load()['ingestion']['audio_extensions']
    here = {item.get(key) for item in audio for key in ('path', 'imported_from')}
    seen, found = set(), []
    for base, inside in roots(ws).items():
        names = []
        for path in (path for place in recording_folders(base, inside) for path in recording_files(place)):
            if path in seen or path.name.startswith('.') or not is_link(path):
                continue
            seen.add(path)
            target = link_target(path)
            if target.suffix.casefold() in kinds and str(target) not in here and not os.path.isdir(target):
                names.append(path.name)
        if names:
            shown = names if len(names) < 5 else names[:3]
            more = len(names) - len(shown)
            listed = ', '.join(f'«{name}»' for name in shown) + (f' e altri {more}' if more else '')
            found.append({'folder': str(base), 'links': {'names': shown, 'more': more}, 'message': (
                f'{listed}, nella cartella «{base.name}», è solo un collegamento a un altro file, e MyNotes non lo legge. '
                'Metti lì il file vero, oppure importalo.' if len(names) == 1 else
                f'Nella cartella «{base.name}» MyNotes non legge questi file, perché sono solo collegamenti ad altri: {listed}. '
                'Metti lì i file veri, oppure importali.')})
    return found


def records(ws):
    from .transcription_queue import database, root
    if not (root(ws) / 'queue.sqlite3').exists():
        return {}
    with database(ws, readonly=True) as conn:
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE name='recordings'").fetchone():
            return {}
        return {r['id']: json.loads(r['metadata']) for r in conn.execute('SELECT * FROM recordings')}


def save(ws, item):
    from .transcription_queue import database
    value = {k: v for k, v in item.items() if k not in {'warnings', 'blocking_reasons', 'actions', 'can_transcribe', 'status', 'transcription_status', 'stable', 'audio_available'}}
    with database(ws) as conn:
        conn.execute('INSERT INTO recordings VALUES (?,?) ON CONFLICT(id) DO UPDATE SET metadata=excluded.metadata WHERE recordings.metadata != excluded.metadata', (item['id'], json.dumps(value, sort_keys=True)))
    if item.get('export_text'):
        from .source_routes import remember_transcript_folder
        remember_transcript_folder(ws, {**item, 'path': item['export_text']})


def roots(ws):
    """The folders that are watched, and for each whether those just inside count too: so it is for the ones linked to a course."""
    from .capture import CaptureStore
    config = ws.configuration_store().load()
    values = [folder(ws)]
    if not options(ws).get('folder'):
        values += [*config['paths']['recording_dirs'], CaptureStore(ws).config()['outputDirectory']]
    linked = [course['folders']['recordings'] for course in config['courses'] if course['folders']['recordings']]
    return {**{Path(p).expanduser().resolve(): False for p in values}, **{Path(p).expanduser().resolve(): True for p in linked}}


def our_folders(ws):
    """The collection, and where the recorder saves: here MyNotes puts files in order, in the student's folders it never does."""
    from .capture import CaptureStore
    return {folder(ws).resolve(), Path(CaptureStore(ws).config()['outputDirectory']).resolve()}


def students_own(path, bases, ours):
    """A recording in a folder linked to a course, and not in ours: it stays where the student keeps it, with its name."""
    return any(inside and _within(path, base, True) for base, inside in bases.items()) and not any(_within(path, base) for base in ours)


def collection(ws, path, bases=None):
    for base in bases or roots(ws):
        if path.is_relative_to(base / 'processate'):
            return 'processed'
        if path.is_relative_to(base / 'processed'):
            return 'legacy'
    return 'inbox'


def _within(path, base, inside=False):
    return (path.parent == base or path.is_relative_to(base / 'processate') or path.is_relative_to(base / 'processed')
            or inside and path.parent.parent == base and not path.parent.name.startswith('.'))


def allowed(ws, path, bases=None):
    p = path.resolve()
    return any(_within(p, base, inside) for base, inside in (bases or roots(ws)).items())


def local_audio(path):
    try:
        state = Path(path).stat()
        # Darwin sys/stat.h: SF_DATALESS marks cloud placeholders. Reading
        # bytes during polling would hydrate them; only explicit download does.
        return Path(path).is_file() and not (sys.platform == 'darwin' and getattr(state, 'st_flags', 0) & 0x40000000)
    except OSError:
        return False


def discover(ws, *, preview=None, whole=None):
    """Project existing files only; sessions enrich metadata, never create rows. `preview`: only what a folder would add, once linked,
    and with `whole` once it is all of that course."""
    if preview is None and options(ws).get('folder'):
        assert_reachable(folder(ws))
    from .capture import CaptureStore
    from .capture_associations import registry
    from .ingestion import declared_course, folder_courses, recording_files, recording_folders, recording_name_association, is_stable
    from .audio_sources import policy, project, untouched_copy
    from .path_links import is_link
    imports = policy(ws)['imports']
    config = ws.configuration_store().load()
    store = CaptureStore(ws)
    known = records(ws)
    verification_path = ws.state_dir / 'recording-library/verified-audio.json'
    verifications = json.loads(verification_path.read_text()) if verification_path.exists() else {}
    by_path = {x['path']: x for x in known.values()}
    for x in known.values():
        if x.get('pending_destination') and not Path(x['path']).exists():
            by_path[x['pending_destination']] = x
    by_inode = {}
    for x in known.values():
        if x.get('file_identity'):
            by_inode.setdefault(tuple(x['file_identity']), []).append(x)
    paths, sessions, sessions_by_id = set(), {}, {}
    bases = roots(ws) if preview is None else {Path(preview).resolve(): True}
    ours, homes = our_folders(ws), {}  # The folders that can say the course.
    for base, inside in bases.items():
        if not base.is_dir():
            continue
        places = recording_folders(base, inside)
        homes.update(folder_courses(places, config, declared_course(config, base) if preview is None else whole) if inside else {})
        for place in places:
            paths.update(recording_files(place))
        for name in ('processate', 'processed'):
            archive = base / name
            if os.path.isdir(archive):  # False, and no error, in a folder that cannot be opened.
                paths.update(archive.rglob('*'))
    sidecars = [p for p in paths if p.name.endswith('.capture.json')]
    # An original that was already copied in the collection is the same recording, not a second one of its lesson.
    copied = {(str(Path(x['imported_from']).resolve()), x['copy'][1]) for key, x in imports.items()
              if x.get('imported_from') and x.get('copy') and Path(known.get(key, {}).get('path', '/nonexistent')).is_file()}
    # A private session replaces the historical sidecar emitted next to audio.
    for p in [*sidecars, *sorted((store.directory / 'sessions').glob('*.json'))]:
        try:
            s = json.loads(p.read_text())
            audio = Path(s.get('outputPath') or str(p)[:-13]).resolve()
            if s.get('isTest') or not allowed(ws, audio, bases):
                continue
            if p in sidecars and p.parent.resolve() != audio.parent:
                continue
            sid = (s.get('event') or {}).get('recordingID') or hashlib.sha256(str(audio).encode()).hexdigest()[:32]
            sessions_by_id[sid] = s
            if sid in known and known[sid]['path'] != str(audio):
                continue
            s['_private_session'] = p.parent == store.directory / 'sessions'
            sessions[str(audio)] = s
            paths.add(audio)
        except (OSError, ValueError, TypeError):
            continue
    links = registry(store)['recordings']
    calendar = {e['id']: e for e in store.source_events() if e.get('id')}
    codes = {c['code'] for c in config['courses']}
    declared = {c['code']: c['folders']['own_recordings'] for c in config['courses']}
    found = {}
    for p in sorted(paths):
        if p.name.startswith('.') or p.is_symlink() or p.suffix.casefold() not in config['ingestion']['audio_extensions'] or not allowed(ws, p, bases):
            continue
        if not p.is_file() or is_link(p):
            continue
        p = p.resolve()
        if any(x.get('pending_destination') == str(p) and x['path'] != str(p) and Path(x['path']).exists() for x in known.values()):
            continue
        try:
            stat = p.stat()
        except OSError:
            stat = None
        own = students_own(p, bases, ours)
        if own and stat and (str(p), stat.st_size) in copied:
            continue
        old = by_path.get(str(p))
        if old is None and stat:
            matches = [v for v in by_inode.get((stat.st_dev, stat.st_ino), []) if not Path(v['path']).exists()]
            if len(matches) == 1:
                old = matches[0]
        session = sessions.get(str(p), {})
        event = session.get('event') or {}
        identifier = (old or {}).get('id') or event.get('recordingID') or hashlib.sha256(str(p).encode()).hexdigest()[:32]
        if not re.fullmatch('[a-f0-9]{32}', str(identifier)):
            continue
        if old is None and identifier in known and known[identifier]['path'] != str(p) and Path(known[identifier]['path']).exists() and stat:
            # A newly copied original may reuse an already-archived filename.
            identifier = hashlib.sha256(f'{p}\0{stat.st_dev}\0{stat.st_ino}\0{stat.st_mtime_ns}'.encode()).hexdigest()[:32]
        if not event and identifier in sessions_by_id:
            event = sessions_by_id[identifier].get('event') or {}
        if not event and old and old.get('event_id') in calendar:
            candidate = calendar[old['event_id']]
            if candidate.get('recordingID') in {None, identifier}: event = candidate
        link = links.get(identifier) or links.get(event.get('id'))
        resolved_code, resolved_number = recording_name_association(p, config, home=homes.get(p.parent, (None, False)))
        resolved = (resolved_code, resolved_number) if resolved_code and resolved_number else None
        # Only durable links and capture/calendar events are authoritative. A
        # cached filename inference must never outrank the current filename.
        said_by = None  # The folder that the student declared all of this course.
        if link:
            code, number = link.get('courseCode'), link.get('lessonNumber')
            association_source = 'explicit'
        elif event.get('courseCode'):
            code, number = event.get('courseCode'), event.get('lessonNumber')
            association_source = 'calendar' if event.get('sourceID') not in {None, 'manual', 'special', 'static'} else 'capture'
        elif old and old.get('association_source') in {'calendar', 'capture'}:
            code = old.get('course_code')
            try:
                from .workflow import parse_lecture_id
                previous_code, number = parse_lecture_id(old.get('lecture_id') or '')
                if previous_code != code: number = None
            except (RuntimeError, TypeError):
                number = None
            association_source = old['association_source']
        else:
            code, number = resolved_code, resolved_number
            said_by = declared[code] if code and homes.get(p.parent) == (code, True) else None
            # A recording already in its course does not move because the rule for names is another now.
            if (old and old['path'] == str(p) and old.get('association_source') == 'filename' and old.get('course_code') in codes
                    and not old.get('association_conflict') and old.get('declared') in {None, declared[old['course_code']]}):
                code, number = old['course_code'], int(old['lecture_id'].rsplit('-L', 1)[1]) if old.get('lecture_id') else None
                said_by = old.get('declared')
            association_source = 'filename' if code else 'unassigned'
        lecture = f'{code}-L{number:02d}' if code and type(number) is int and 1 <= number <= 999 else None
        historical = bool(lecture and (ws.runs_dir / lecture / 'asr').exists())
        storage = (old or {}).get('storage_recording_id') if old else (session.get('event') or {}).get('recordingID') or (None if historical or (session and lecture and not (session.get('event') or {}).get('recordingID')) or (resolved and not own and not options(ws).get('folder')) else identifier)
        if old and not old.get('storage_recording_id') and old.get('lecture_id') != lecture:
            previous_asr = ws.runs_dir / (old.get('lecture_id') or '_unknown') / 'asr' / 'transcript.json'
            if previous_asr.is_file() and not old.get('transcript_json'):
                old = {**old, 'transcript_json': str(previous_asr)}
            storage = identifier
        item = {**(old or {}), 'id': identifier, 'path': str(p), 'original_path': (old or {}).get('original_path', str(p)),
            'title': p.stem if old and Path(old.get('original_path') or old['path']).stem != p.stem else ((old or {}).get('title') or event.get('title') or p.stem), 'course_code': code, 'lecture_id': lecture,
            'storage_recording_id': storage, 'event_id': event.get('id', (old or {}).get('event_id')), 'source_id': event.get('sourceID', (old or {}).get('source_id')),
            'duration': session.get('durationSeconds', (old or {}).get('duration')), 'language': event.get('transcriptionLanguage', (old or {}).get('language')),
            'created_at': event.get('startsAt') or (old or {}).get('created_at') or (datetime.fromtimestamp(stat.st_mtime, UTC).isoformat() if stat else ''),
            'recorded_at': session.get('actualStart') or (old or {}).get('recorded_at'),
            'timezone': event.get('timezone', (old or {}).get('timezone', 'UTC')), 'partial': session.get('partial', (old or {}).get('partial', False)),
            'capture_status': session.get('status', (old or {}).get('capture_status')), 'capture_reason': session.get('reason', (old or {}).get('capture_reason', '')),
            'collection': collection(ws, p, bases), 'audio_available': bool(stat and local_audio(p)), 'stable': bool(stat and local_audio(p) and (not session or session.get('status') in {'COMPLETED', 'PARTIAL'}) and (session.get('_private_session') or untouched_copy(imports, identifier, stat) or is_stable(p, config['ingestion']['stable_seconds']))),
            'unknown_course': code is not None and code not in codes,
            'association_source': association_source, 'association_filename': p.name, 'declared': said_by,
            'association_state': (link or {}).get('associationState', 'resolved' if code in codes else 'unresolved'),
            'association_reason': (link or {}).get('reason'),
            'association_alternatives': (link or {}).get('alternatives', []),
            'association_conflict': (link or {}).get('conflict')}
        proof = verifications.get(identifier)
        if proof and (not item.get('verified_audio') or stat and proof.get('verified_audio') == [stat.st_mtime_ns, stat.st_size]):
            item.update(proof)
        if stat:
            item['file_identity'] = [stat.st_dev, stat.st_ino]
        if identifier not in found or item['audio_available'] or not found[identifier]['audio_available']:
            found[identifier] = item
    if preview is None:  # On a disk that is not connected: still in the library, and not there to be heard.
        missing = away(ws, {base: inside for base, inside in bases.items() if inside})
        for identifier, item in known.items():
            if identifier not in found and any(_within(Path(item['path']), base, True) for base in missing):
                found[identifier] = {**item, 'audio_available': False, 'stable': False}
    return project(ws, list(found.values()))


@locked
def sync(ws):
    for item in records(ws).values():
        target = item.get('pending_destination')
        if target and item.get('move_sha256') and Path(target).exists() and item['path'] != target and allowed(ws, Path(target)) and allowed(ws, Path(item['path'])):
            _move_original(item['path'], target, item['move_sha256'])
            item.update(path=target, collection=collection(ws, Path(target)))
            save(ws, item)
    found = discover(ws)
    from .transcript_library import rename, scan
    transcripts = scan(ws, persist=True)
    previous_records = records(ws)
    for transcript in transcripts:
        recording = previous_records.get(transcript.get('recording_id'), {})
        if recording:
            legacy = Path(recording['original_path']).stem + '-' + recording['id'][:8] + '.txt'
            if Path(transcript['path']).name == legacy:
                rename(ws, transcript['id'], Path(recording['original_path']).stem)
    linked = records(ws)  # scan/rename may have just updated the TXT link. Read once: a folder can have thousands of files.
    for item in found:
        latest = linked.get(item['id'], {})
        for key in ('export_text', 'transcript_name', 'transcript_id'):
            if key in latest: item[key] = latest[key]
        if item['audio_available'] and item.get('audio_sha256'):
            stat = Path(item['path']).stat()
            signature = [stat.st_mtime_ns, stat.st_size]
            if item.get('verified_audio') != signature and file_sha256(Path(item['path'])) == item['audio_sha256']:
                item['verified_audio'] = signature
        save(ws, item)
    from .transcription_queue import database, source_gone
    live, missing = {item['id'] for item in found}, away(ws)
    live |= {key for key, item in records(ws).items() if any(Path(item['path']).is_relative_to(base) for base in missing)}
    with database(ws) as conn:
        for row in conn.execute('SELECT id FROM recordings').fetchall():
            if row['id'] not in live:
                conn.execute('DELETE FROM recordings WHERE id=?', (row['id'],))
        for row in conn.execute("SELECT id,recording_id FROM jobs WHERE status='QUEUED'").fetchall():
            if row['recording_id'] not in live:
                source_gone(conn, row['id'], found)
    scan(ws, persist=True)
    return {'status': 'OK'}


def resolve_path(ws, path, *, recording_id=None):
    known = records(ws)
    if recording_id in known:
        return Path(known[recording_id]['path'])
    value = str(Path(path).resolve())
    return Path(next((x['path'] for x in known.values() if value in {x['path'], x.get('original_path'), x.get('move_source')}), value))


def second_name(source, destination, digest):
    """Put a file in another place too, never over one that is there: a link, or a verified copy where the disk has no links or is another."""
    try:
        os.link(source, destination)
    except FileExistsError:
        raise
    except OSError:
        out = temporary_copy(destination.parent)
        temporary = Path(out.name)
        try:
            with out, source.open('rb') as original:
                shutil.copyfileobj(original, out)
                out.flush(); os.fsync(out.fileno())
            if file_sha256(temporary) != digest:
                raise ValueError('La copia non corrisponde all’originale, che è rimasto al suo posto: riprova.')
            when = source.stat()
            os.utime(temporary, ns=(when.st_atime_ns, when.st_mtime_ns))
            give_name(temporary, destination)
        finally:
            temporary.unlink(missing_ok=True)


def _move_original(source, destination, digest):
    """Exclusive publication, verified before unlink; safe after interruption."""
    source, destination = Path(source), Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if not destination.exists():
        second_name(source, destination, digest)
    if file_sha256(destination) != digest or (source.exists() and file_sha256(source) != digest):
        raise ValueError('L’audio è cambiato mentre lo spostavo: è rimasto dov’era. Riprova quando non lo usa nessun altro programma.')
    if source != destination:
        source.unlink(missing_ok=True)


@locked
def finish(ws, item, manifest_path):
    """Export TXT, then archive original. Failure never invalidates valid ASR."""
    from .asr import validate_transcript, segments_digest, write_transcript_text
    if not allowed(ws, Path(item['path'])):
        return {}
    saved = json.loads(Path(manifest_path).read_text())
    if saved.get('status') != 'COMPLETED' or validate_transcript(saved, saved.get('audio_duration_seconds')) or saved.get('segments_sha256') != segments_digest(saved.get('segments')):
        raise ValueError('Questa trascrizione è rovinata e non si può usare: trascrivi di nuovo l’audio. Il file di prima è rimasto al suo posto.')
    private = not options(ws).get('folder')
    if private:
        # Explicit ASR completion verifies once, so later UI reads need only stat.
        source = Path(item['path'])
        before = source.stat()
        if file_sha256(source) != saved.get('audio_sha256'):
            return {}
        after = source.stat()
        if (before.st_mtime_ns, before.st_size) != (after.st_mtime_ns, after.st_size):
            return {}
        verification_path = ws.state_dir / 'recording-library/verified-audio.json'
        verifications = json.loads(verification_path.read_text()) if verification_path.exists() else {}
        verifications[item['id']] = {'audio_sha256': saved['audio_sha256'],
                                     'verified_audio': [after.st_mtime_ns, after.st_size]}
        atomic_json_write(verification_path, verifications)
        # Until a collection is chosen the TXT stays in the private one, and the audio where it is.
        if not folder(ws).resolve().is_relative_to(ws.root.resolve()):
            return {}
    sync(ws)
    current = records(ws).get(item['id'], item)
    current['transcript_json'] = str(manifest_path)
    current['archive_status'] = 'PENDING'
    save(ws, current)
    try:
        source = Path(current['path'])
        digest = saved['audio_sha256']
        pending = current.get('pending_destination')
        actual = Path(pending) if not source.exists() and pending else source
        if not actual.is_file() or file_sha256(actual) != digest:
            raise ValueError('Questa trascrizione è di un altro audio: trascrivi di nuovo la registrazione. Non ho cambiato nulla.')
        private_text = Path(manifest_path).with_suffix('.txt')
        if not private_text.is_file():
            write_transcript_text(private_text, saved)
        codes = {c['code'] for c in ws.configuration_store().load()['courses']}
        course = current.get('course_code') if current.get('course_code') in codes else 'Dubbi'
        if not re.fullmatch(r'[A-Z0-9]+|Dubbi', course):
            raise ValueError('Questo corso non c’è più: aggiorna la pagina e scegline un altro.')
        from .transcript_library import unique
        previous = current.get('export_text')
        name = current.get('transcript_name') or (Path(current['path']).stem + '.txt')
        target = folder(ws) / 'Trascrizioni' / course / name
        target.parent.mkdir(parents=True, exist_ok=True)
        # An existing TXT is the user's document, including their edits.
        prior = Path(previous) if previous else None
        content = prior.read_bytes() if prior and prior.is_file() else private_text.read_bytes()
        new_attempt = current.get('export_attempt_id') and current['export_attempt_id'] != saved.get('attempt_id')
        if new_attempt and content != private_text.read_bytes():
            content = private_text.read_bytes()
            prior = None  # Preserve the previous version, including edits.
            target = unique(target)
        if prior and prior != target and prior.is_file() and prior.is_relative_to(folder(ws) / 'Trascrizioni'):
            from .transcript_library import _move
            target = _move(prior, target)
        elif prior != target or not target.exists():
            if target.exists(): target = unique(target)
            with tempfile.NamedTemporaryFile(dir=target.parent, prefix='.mynotes-', delete=False) as out:
                temporary = Path(out.name); out.write(content); out.flush(); os.fsync(out.fileno())
            try:
                give_name(temporary, target)
            finally:
                temporary.unlink(missing_ok=True)
            if prior and prior != target and prior.is_file() and prior.is_relative_to(folder(ws) / 'Trascrizioni'):
                prior.unlink()
        current.update(export_text=str(target), transcript_name=target.name, export_sha256=file_sha256(target), export_attempt_id=saved.get('attempt_id'))
        save(ws, current)
        # Historical processed folders are already archived; retain their structure.
        if current.get('collection') != 'legacy' and not private and not students_own(source, roots(ws), our_folders(ws)):
            destination = Path(pending) if pending else folder(ws) / 'processate' / source.name
            if not pending and destination.exists() and destination != source:
                destination = unique(destination)
            current.update(pending_destination=str(destination), move_source=str(source), move_sha256=digest)
            save(ws, current)
            _move_original(source, destination, digest)
            current.update(path=str(destination), collection='processed', file_identity=[destination.stat().st_dev, destination.stat().st_ino])
        verified = Path(current['path']).stat()
        current.update(archive_status='COMPLETED', archive_error=None, audio_sha256=digest, duration=saved.get('audio_duration_seconds', current.get('duration')), verified_audio=[verified.st_mtime_ns, verified.st_size])
        save(ws, current)
        from .transcript_library import scan
        scan(ws, persist=True)
        return {'current_audio_path': current['path'], 'export_text': str(target), 'archive_status': 'COMPLETED'}
    except (OSError, ValueError, KeyError) as e:
        current.update(archive_status='PENDING', archive_error=said(e))
        save(ws, current)
        return {'archive_status': 'PENDING', 'archive_error': said(e), 'current_audio_path': current['path'], **({'export_text': current['export_text']} if current.get('export_text') and Path(current['export_text']).is_file() else {})}


def finish_audio(ws, audio, manifest_path):
    matches = [x for x in discover(ws) if x['path'] == str(Path(audio).resolve())]
    if len(matches) != 1:
        return {}
    return finish(ws, matches[0], manifest_path)


@locked
def set_folder(ws, path):
    from .capture import CaptureStore, configure, capture_status
    from .transcription_queue import status, _alive
    state = status(ws)
    native = capture_status(CaptureStore(ws))
    if native['running'] is not False and (native['runtime'].get('recording') or native['runtime'].get('exporting')):
        raise ValueError('Attendi la fine della registrazione prima di cambiare cartella')
    if any(j['status'] in {'RUNNING', 'CANCELLING'} and _alive(j.get('pid'), ws) for j in state['jobs']):
        raise ValueError('Attendi la fine delle trascrizioni prima di cambiare cartella')
    direct = ws.state_dir / 'asr-active.json'
    if direct.is_file():
        active = json.loads(direct.read_text())
        if active.get('status') == 'RUNNING' and _alive(active.get('pid'), ws):
            raise ValueError('Attendi la fine della trascrizione prima di cambiare cartella')
    path = Path(path).expanduser().resolve()
    if path == ws.root or path.is_relative_to(ws.root):
        raise ValueError('Questa cartella è di MyNotes: scegline una tua, per esempio in Documenti.')
    _writable(path)
    old_folder = folder(ws)
    try:
        list(old_folder.iterdir())
    except OSError:
        moving = []  # Renamed, or on a disk that is not connected: only the new folder can be read.
    else:
        sync(ws)
        bases, ours = roots(ws), our_folders(ws)
        moving = [x for x in discover(ws) if x['audio_available'] and x.get('collection') == 'inbox'
                  and Path(x['path']).parent != path and not students_own(Path(x['path']), bases, ours)]
    backup = None
    if moving or old_folder != path:
        import uuid
        backup = directory(ws) / 'migrations' / uuid.uuid4().hex
        backup.mkdir(parents=True, mode=0o700)
        for config in (ws.configuration_path, ws.config_dir / 'capture.json', directory(ws) / 'settings.json'):
            if config.exists(): shutil.copy2(config, backup / (config.parent.name + '-' + config.name))
        inventory = []
        for item in moving:
            original = Path(item['path']); digest = file_sha256(original)
            destination = backup / 'originals' / item['id'] / original.name
            destination.parent.mkdir(parents=True, mode=0o700)
            shutil.copy2(original, destination)
            if file_sha256(destination) != digest: raise ValueError('La copia dell’audio non è riuscita: controlla lo spazio sul disco e riprova. L’originale è al suo posto.')
            sidecar = Path(str(original) + '.capture.json')
            if sidecar.is_file(): shutil.copy2(sidecar, destination.parent / sidecar.name)
            inventory.append({'id': item['id'], 'path': str(original), 'sha256': digest, 'backup': str(destination)})
        atomic_json_write(backup / 'inventory.json', inventory)
    configure(CaptureStore(ws), {'outputDirectory': str(path)})
    atomic_json_write(directory(ws) / 'settings.json', {'folder': str(path)})
    for item in moving:
        source = Path(item['path']); digest = file_sha256(source)
        destination = path / source.name
        if destination.exists(): destination = path / (source.stem + '-' + item['id'] + source.suffix)
        if destination.exists(): raise ValueError('Nella cartella c’è già un altro audio con questo nome: rinominane uno, poi riprova. Non ho cancellato nulla.')
        item.update(pending_destination=str(destination), move_source=str(source), move_sha256=digest)
        save(ws, item)
        _move_original(source, destination, digest)
        item.update(path=str(destination), collection='inbox', pending_destination=None, file_identity=[destination.stat().st_dev, destination.stat().st_ino])
        save(ws, item)
        # Session metadata was persisted in the catalogue; remove only its copied historical sidecar.
        Path(str(source) + '.capture.json').unlink(missing_ok=True)
    if old_folder.resolve() != path:
        _follow(ws, old_folder.resolve(), path)
    sync(ws)
    _archive_transcribed(ws)
    return {'status': 'OK', 'folder': str(path), 'moved': len(moving), 'backup': str(backup) if backup else None}


def _writable(path):
    try:
        path.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryFile(dir=path, prefix='.mynotes-'):
            pass
    except OSError as error:
        from .note_files import missing_disk
        if absent := missing_disk(path):
            raise ValueError(f'{absent} Collegalo e riprova, oppure scegli un’altra cartella. Non è cambiato nulla.') from error
        raise ValueError(f'MyNotes non può scrivere nella cartella «{path.name}». Scegline un’altra, oppure controlla i permessi della cartella. Non è cambiato nulla.') from error


def _follow(ws, old, new):
    """The transcribed recordings and the TXT go with the collection, and stay the same lessons.

    What is already in the new folder, because the collection was renamed or moved by hand, only gets its new path.
    """
    from .transcript_library import _move, _references, index
    def place(known):
        path = Path(known['path'])
        return (path, new / path.relative_to(old)) if path.is_relative_to(old) else (path, None)
    def settle(known, target):
        known.update(path=str(target), file_identity=[target.stat().st_dev, target.stat().st_ino])
    for item in records(ws).values():
        source, target = place(item)
        if target and source.is_file() and item.get('collection') != 'inbox':
            target = target if not target.exists() else target.with_name(f"{target.stem}-{item['id']}{target.suffix}")
            item.update(pending_destination=str(target), move_source=str(source), move_sha256=file_sha256(source))
            save(ws, item)
            _move_original(source, target, item['move_sha256'])
        elif not target or source.exists() or not target.is_file():
            continue
        settle(item, target)
        save(ws, {**item, 'pending_destination': None})
    texts = index(ws)
    for item in texts.values():
        source, target = place(item)
        if target and source.is_file():
            target = _move(source, target)
        elif not target or not target.is_file():
            continue
        settle(item, target)
    if texts:
        atomic_json_write(directory(ws) / 'transcripts.json', texts)
    for item in texts.values():
        _references(ws, item)


def _archive_transcribed(ws):
    """What was transcribed before this folder was chosen gets its place in it, and the TXT if it has none.

    A TXT that already existed and was deleted stays deleted: that was the user's choice.
    """
    from .transcription_queue import asr_directory
    for item in records(ws).values():
        manifest, copy = Path(item.get('transcript_json') or asr_directory(ws, item) / 'transcript.json'), item.get('export_text')
        if not manifest.is_file() or copy and (item.get('collection') != 'inbox' or not Path(copy).is_file()):
            continue
        try:
            finish(ws, item, manifest)
        except (OSError, ValueError, KeyError):
            continue  # The private text stays as it was, and the library says what is wrong with it.


def older_texts(ws):
    """The transcriptions beside a lesson, not beside a recording: made by asking for the lesson by its number."""
    return ws.runs_dir.glob('[!_]*-L*/asr/transcript.json')


def keep_texts(ws):
    """Texts heard by a version that left them only beside the recording get their TXT, once.

    Without it they were lost with the audio. The recording is not read: its transcription says which audio it is of.
    """
    done = directory(ws) / 'kept-texts.json'
    settled = datetime.now().timestamp() - 60  # A transcription that ends now writes its own.
    try:
        kept = set(json.loads(done.read_text())) if done.exists() else set()
        waiting = [path for path in (*ws.runs_dir.glob('_recordings/*/asr/transcript.json'), *older_texts(ws))
                   if path.parts[-3] not in kept and path.stat().st_mtime < settled]
    except (OSError, ValueError):
        return
    if waiting:
        _keep_texts(ws, waiting, done, kept)


@locked
def _keep_texts(ws, waiting, done, kept):
    from .asr import segments_digest, validate_transcript, write_transcript_text
    from .audio_sources import _copy_stem, policy
    from .lesson_registry import _has_notes, lecture_key, load as lessons, save as save_lessons
    from .transcript_library import index, unique
    from .transcription_queue import asr_directory
    known, copies, imports = records(ws), index(ws), policy(ws)['imports']
    have = {row.get(key) for row in copies.values() for key in ('recording_id', 'lecture_id')} - {None}
    codes = {course['code'] for course in ws.configuration_store().load()['courses']}
    registry = lessons(ws)
    rows = registry['lessons'].values()
    owners = {key: row for row in rows for key in row['recording_ids']}
    named = {alias[7:]: row for row in sorted(rows, key=lambda row: not row['hidden']) for alias in row['aliases'] if alias.startswith('lesson:')}
    heard = None  # The recordings of today: an older version may have saved nothing about these.
    for path in waiting:
        identifier, recording = path.parts[-3], path.parts[-3]
        item, lesson = known.get(identifier, {}), owners.get(identifier, {})
        if path.parts[-4] != '_recordings':
            code, number = identifier.rsplit('-L', 1)
            if code not in codes or not number.isdigit():
                continue
            heard = discover(ws) if heard is None else heard
            item = next((row for row in heard if asr_directory(ws, row) == path.parent), {})
            recording = item.get('id')
            lesson = owners.get(recording) or named.get(identifier) or {'course': code, 'number': int(number), 'title': f'{code} L{number}'}
        try:
            saved = json.loads(path.read_text())
            valid = (saved.get('status') == 'COMPLETED' and not validate_transcript(saved, saved.get('audio_duration_seconds'))
                     and saved.get('segments_sha256') == segments_digest(saved.get('segments')))
            if not valid or item.get('export_text') or (recording or identifier) in have or lesson.get('hidden') or not (item or lesson):
                kept.add(identifier)
                continue
            course = lesson.get('course') or item.get('course_code')
            course = course if course in codes else None
            name = Path(item['path']).name if item else imports.get(identifier, {}).get('original_name') or f"{lesson['title']}.txt"
            target = unique(folder(ws) / 'Trascrizioni' / (course or 'Dubbi') / (_copy_stem(re.sub(NOT_IN_A_NAME, '-', name)) + '.txt'))
            target.parent.mkdir(parents=True, exist_ok=True)
            write_transcript_text(target, saved)
        except (OSError, ValueError, TypeError, KeyError):
            continue  # The collection is away or cannot be written: another time.
        stat, key = target.stat(), hashlib.sha256(str(target).encode()).hexdigest()[:32]
        number = lesson.get('number')
        copies[key] = {'id': key, 'path': str(target), 'recording_id': recording, 'transcript_json': str(path), 'export_sha256': file_sha256(target),
                       'file_identity': [stat.st_dev, stat.st_ino], 'course_code': course,
                       'lecture_id': f'{course}-L{number:02d}' if course and number else None,
                       'created_at': item.get('created_at') or datetime.fromtimestamp(path.stat().st_mtime, UTC).isoformat(),
                       'association_state': 'resolved' if course else 'unresolved',
                       **({} if recording else {'association_source': 'explicit' if 'aliases' in lesson else 'filename'})}
        if item:
            save(ws, {**item, 'transcript_json': str(path), 'export_text': str(target), 'transcript_name': target.name, 'transcript_id': key,
                      'export_sha256': file_sha256(target), 'export_attempt_id': saved.get('attempt_id')})
        kept.add(identifier)
        atomic_json_write(directory(ws) / 'transcripts.json', copies)
        earlier = [one for one in lesson.get('transcript_ids', []) if one in copies]
        if len(earlier) == 1 and not lesson.get('preferred_transcript') and lecture_key(lesson) and _has_notes(ws, lecture_key(lesson)):
            lesson['preferred_transcript'] = earlier[0]  # Its notes are written from this one: an update asks nothing about them.
            save_lessons(ws, registry)
    atomic_json_write(done, sorted(kept))


@locked
def relink(ws, identifier, path):
    """Give a recording back the file that the student moved or renamed: the same audio, in the folder of the recordings."""
    from .audio_sources import policy
    from .lesson_registry import load as load_lessons, named, save as save_lessons
    from .refusals import Refusal
    from .transcription_queue import database, status
    path, known, registry = Path(path).expanduser().resolve(), records(ws), load_lessons(ws)
    rows = registry['lessons']
    # Without its file a recording leaves the catalogue at the next tidy up; its lesson still has it.
    item = known.get(identifier) or {'id': identifier, 'storage_recording_id': identifier, 'original_path': str(path)}
    if identifier not in known and not any(identifier in row['recording_ids'] for row in rows.values()):
        raise ValueError('Questa registrazione non c’è più: aggiorna la pagina e scegline un’altra.')
    if item.get('path') and Path(item['path']).exists():
        raise ValueError('L’audio di questa registrazione è al suo posto: aggiorna la pagina.')
    if path.suffix.casefold() not in ws.configuration_store().load()['ingestion']['audio_extensions']:
        raise ValueError('Scegli un file audio supportato')
    stat = path.stat()
    if not path.is_file() or not allowed(ws, path):
        base = folder(ws)
        # The whole path only for a file in another folder of the same name.
        raise Refusal('OUTSIDE_COLLECTION', f'«{path.name}» non è nella cartella delle registrazioni, «{base if path.parent.name == base.name else base.name}». '
                                            'Spostalo lì e sceglilo di nuovo, oppure aggiungine una copia alla lezione.')
    # Put back in the folder, the file was already listed as a new recording: it is this one.
    twins = {x['id'] for x in known.values() if x['path'] == str(path)} - {identifier}
    if any(j['recording_id'] in {identifier, *twins} and j['status'] in {'RUNNING', 'QUEUED'} for j in status(ws)['jobs']):
        raise Refusal('RECORDING_IN_QUEUE', 'Questa registrazione è in coda per la trascrizione: toglila dalla coda, poi scegli il file.')
    listed = {key: row for key, row in rows.items() if twins & set(row['recording_ids'])}
    if used := next((row for row in listed.values() if row['number'] or row['transcript_ids'] or set(row['recording_ids']) - twins), None):
        raise Refusal('AUDIO_IN_USE', f'«{path.name}» è già {named(used)}: spostalo da quella lezione, poi riprova.')
    manifest = Path(item.get('transcript_json') or ws.runs_dir / '_recordings' / identifier / 'asr/transcript.json')
    expected = json.loads(manifest.read_text()).get('audio_sha256') if manifest.is_file() else item.get('audio_sha256')
    copied = policy(ws)['imports'].get(identifier, {}).get('copy')
    if expected and file_sha256(path) != expected or copied and copied[1] != stat.st_size:
        raise Refusal('OTHER_AUDIO', f'«{path.name}» non è l’audio di questa lezione: scegli il file giusto. Non ho cambiato nulla.')
    if expected:  # Just compared with its transcript: nothing to do again.
        item.update(audio_sha256=expected, verified_audio=[stat.st_mtime_ns, stat.st_size])
    item.update(path=str(path), file_identity=[stat.st_dev, stat.st_ino])
    if listed:
        save_lessons(ws, {**registry, 'lessons': {key: row for key, row in rows.items() if key not in listed}})
    with database(ws) as conn:
        conn.executemany('DELETE FROM recordings WHERE id=?', [(key,) for key in twins])
    save(ws, item)
    return {'status': 'OK'}
