"""Persistent lesson identities and local lifecycle; no provider calls.

Projection is read-only. Explicit commands reconcile legacy sources under the
library lock and save a versioned registry with a recoverable previous copy.
"""
from __future__ import annotations

from copy import deepcopy
from datetime import datetime, timedelta, UTC
from functools import lru_cache
from pathlib import Path
import json
import hashlib
import uuid
from zoneinfo import ZoneInfo

from .recording_library import locked
from .refusals import Refusal
from .utils import atomic_json_write, read_bytes


def path(ws):
    return ws.state_dir / 'recording-library/lessons.json'


def load(ws):
    try:
        value = json.loads(path(ws).read_text())
    except FileNotFoundError:
        return {'schemaVersion': 1, 'lessons': {}}
    if value.get('schemaVersion') != 1:
        raise ValueError('Le lezioni sono state salvate da una versione più nuova di MyNotes: aggiornalo, poi riprova.')
    return value


def save(ws, value):
    previous = load(ws)
    if previous == value:
        return
    if path(ws).exists():
        backup = path(ws).parent / 'lesson-history' / (uuid.uuid4().hex + '.json')
        atomic_json_write(backup, previous)
    atomic_json_write(path(ws), value)


def settle_older_reviews(ws):
    """Up to 0.4.1 every lesson with a text that got a number asked for a review: no notes could be asked for it, even when
    none had ever been written. Said once for each: `review_course` marks those already looked at."""
    from .published_lessons import published_lessons
    from .recording_library import at_leisure
    def older(value):
        return [row for row in value['lessons'].values() if row.get('revision_required') and 'review_course' not in row]
    if b'"review_original"' not in (read_bytes(path(ws)) or b'') or not older(load(ws)):
        return
    with at_leisure(ws) as free:
        if not free:
            return
        value, published = load(ws), published_lessons(ws)
        for row in older(value):
            before = {alias[7:] for alias in row['aliases'] if alias.startswith('lesson:')}
            if any(lecture in published or (ws.runs_dir / lecture / 'lecture_notes.candidate.json').is_file() for lecture in before | {lecture_key(row)} - {None}):
                old = next((lecture for lecture in sorted(before) if int(lecture.rsplit('-L', 1)[1]) == row.get('review_original')), None)
                row['review_course'] = old.rsplit('-L', 1)[0] if old else row['course']
            else:
                row['revision_required'] = False
                row.pop('review_original', None)
        save(ws, value)


def _legacy_key(item):
    return item.get('legacy_lesson_key') or item.get('lesson_key') or ('event:' + item['event_id'] if item.get('event_id') else
        'lesson:' + item['lecture_id'] if item.get('lecture_id') else 'audio:' + item['id'])


def lecture_key(row):
    if row.get('course') and row.get('number'):
        return f"{row['course']}-L{row['number']:02d}"
    return None


# Times and titles edited in a lesson, and their names in the calendar.
OVERRIDES = {'title_override': 'title', 'date_override': 'startsAt', 'end_override': 'endsAt', 'timezone_override': 'timezone'}


def answers_for(rows):
    """The lecture each lesson answers for: a removed one loses its number to the lesson that has it now."""
    taken = {lecture_key(row) for row in rows if not row['hidden']}
    return lambda row: None if row['hidden'] and lecture_key(row) in taken else lecture_key(row)


def _follows_calendar(row):
    """A saved lesson that only repeats its event: nothing was chosen, recorded or written for it."""
    key = next(iter(row['aliases']), '')
    alias = [f'lesson:{lecture_key(row)}'] if len(row['aliases']) > 1 else []
    return key.startswith('event:') and row == {**_new_row(key, row['course'], row['number'], row['title'], row['date']),
                                                'aliases': [key, *alias], 'event_ids': [key.removeprefix('event:')]}


def _event_rows(rows):
    """The lesson of each calendar occurrence; after a merge, the visible one."""
    return {key: row for row in sorted(rows, key=lambda row: not row['hidden']) for key in row['event_ids']}


def removed_events(ws):
    """The calendar occurrences of the lessons the student removed: their number is free again."""
    return {key for key, row in _event_rows(load(ws)['lessons'].values()).items() if row['hidden']}


def take_overrides(value, calendar):
    """Remove times and titles from the lessons of these occurrences, and return them: Capture keeps them.

    A lesson without an occurrence has no other place for them and keeps its own.
    """
    taken = {}
    for row in sorted(value['lessons'].values(), key=lambda row: not row['hidden']):
        known = [key for key in row['event_ids'] if key in calendar]
        edit = {name: row.pop(field) for field, name in OVERRIDES.items() if known and row.get(field)}
        for key in known if edit else []:
            taken[key] = {**taken.get(key, {}), **edit}
    return taken


def _same_instant(first, second):
    try:
        return datetime.fromisoformat(first) == datetime.fromisoformat(second)
    except (TypeError, ValueError):
        return False


def same_recording_day(recorded_at, starts_at, timezone):
    try:
        zone = ZoneInfo(timezone or 'UTC')
        recorded = datetime.fromisoformat(recorded_at)
        starts = datetime.fromisoformat(starts_at)
        return recorded.tzinfo is not None and starts.tzinfo is not None and recorded.astimezone(zone).date() == starts.astimezone(zone).date()
    except (ValueError, TypeError, KeyError):
        return False


def _new_row(key, course, number, title, date):
    return {'id': 'lesson-' + uuid.uuid5(uuid.NAMESPACE_URL, key).hex, 'aliases': [key], 'course': course, 'number': number,
            'title': title, 'date': date, 'recording_ids': [], 'transcript_ids': [], 'event_ids': [],
            'not_recorded': False, 'hidden': False, 'revision_required': False}


def _notes_row(lecture, date):
    """A lesson known only from its notes: written from a text file, or adopted with an existing Word."""
    code, number = lecture.rsplit('-L', 1)
    return _new_row('lesson:' + lecture, code, int(number), f'Lezione {int(number)}', date)


def snapshot(ws, audio=None, transcripts=None, published=None):
    from .capture import CaptureStore
    from .audio_sources import policy, project, shown_title
    from .recording_library import discover
    from .transcript_library import scan
    store = CaptureStore(ws)
    imports = policy(ws)['imports']
    from .capture_associations import project_events as association_events
    # The effective schedule includes local date/title/timezone overrides.
    # Keep source identity and association provenance, but display the same
    # saved occurrence as the editor and native recorder.
    effective = {event['id']: event for event in store.schedule()['events']}
    events = store.source_events()
    for event in events:
        if event['id'] in effective and effective[event['id']]['lessonNumber'] is None:
            event['lessonNumber'] = None  # Another lesson has its number.
    events = association_events(store, events)
    for event in events:
        saved = effective.get(event['id'], {})
        event.update({key: saved[key] for key in ('startsAt', 'endsAt', 'timezone', 'title') if key in saved})
    if audio is None:
        audio = project(ws, discover(ws))
    if transcripts is None:
        transcripts = scan(ws)
    value = deepcopy(load(ws))
    # Worked out again below: a saved copy would hide the calendar's lesson with the same number, or its new number.
    calendar = {event['id'] for event in events}
    value['lessons'] = rows = {key: row for key, row in value['lessons'].items()
                               if (not lecture_key(row) or row != _notes_row(lecture_key(row), row['date']))
                               and not (_follows_calendar(row) and calendar.issuperset(row['event_ids']))}
    by_alias = {alias: row for row in rows.values() for alias in row['aliases']}
    by_alias.update({'event:' + key: row for key, row in _event_rows(rows.values()).items()})
    by_audio = {key: row for row in rows.values() for key in row['recording_ids']}
    by_text = {key: row for row in rows.values() for key in row['transcript_ids']}
    def ensure(key, course=None, number=None, title='', date=None):
        row = by_alias.get(key)
        if row is None:
            row = _new_row(key, course, number, title, date)
            rows[row['id']] = row; by_alias[key] = row
        return row
    event_lectures = {}
    for event in events:
        code, number = event.get('courseCode'), event.get('lessonNumber')
        if code and number:
            event_lectures.setdefault(f'{code}-L{number:02d}', []).append(event)
        row = ensure('event:' + event['id'], code, number, event['title'], event['startsAt'])
        row['title'] = event['title']
        if not _same_instant(row['date'], event['startsAt']): row['date'] = event['startsAt']
        if event['id'] not in row['event_ids']: row['event_ids'].append(event['id'])
    # Link a unique legacy lecture alias to its calendar lesson; ambiguity stays separate.
    for lecture, matches in event_lectures.items():
        if len(matches) == 1:
            row = by_alias['event:' + matches[0]['id']]
            alias = 'lesson:' + lecture
            if alias not in by_alias:
                row['aliases'].append(alias); by_alias[alias] = row
    for item in audio:
        key = _legacy_key(item)
        row = by_audio.get(item['id']) or by_alias.get(key)
        lecture = item.get('lecture_id')
        if row and item['id'] not in by_audio and key.startswith('lesson:') and lecture_key(row) != key[7:]:
            row = None
            key = 'audio:' + item['id']
        if row is None and lecture and not key.startswith('audio:'):
            matches = [r for r in rows.values() if not r['hidden'] and lecture_key(r) == lecture]
            if len(matches) == 1: row = matches[0]
        if row is None:
            if key.startswith('audio:'):
                lecture = None
            number = int(lecture.rsplit('-L', 1)[1]) if lecture else None
            row = ensure(key, item.get('course_code'), number, shown_title(item['title'], [item['id']], imports),
                         item.get('recorded_at') or item.get('created_at'))
        if item['id'] not in row['recording_ids']: row['recording_ids'].append(item['id'])
        by_audio[item['id']] = row
    for item in transcripts:
        row = by_audio.get(item.get('recording_id')) or by_text.get(item['id'])
        lecture = item.get('lecture_id')
        if row is None:
            matches = [r for r in rows.values() if lecture and not r['hidden'] and lecture_key(r) == lecture]
            row = matches[0] if len(matches) == 1 and item.get('association_source') in {'explicit', 'filename'} else None
        if row is None:
            number = int(lecture.rsplit('-L', 1)[1]) if lecture and not matches and item.get('association_source') == 'filename' else None
            row = ensure('text:' + item['id'], item.get('course_code'), number,
                         shown_title(item['title'], [item.get('recording_id')], imports), item.get('created_at'))
        if item['id'] not in row['transcript_ids']: row['transcript_ids'].append(item['id'])
    if published is None:
        from .published_lessons import published_lessons
        published = published_lessons(ws)
    alone = published.keys() - {lecture_key(row) for row in rows.values()} - {alias[7:] for alias in by_alias if alias.startswith('lesson:')}
    courses = {course['code'] for course in ws.configuration_store().load()['courses']} if alone else ()
    for row in (_notes_row(lecture, published[lecture][0]) for lecture in sorted(alone)):
        if row['course'] in courses:
            rows[row['id']] = row
    return value


def project_audio(ws, audio):
    # Never call snapshot here: snapshot uses the legacy audio projection.
    rows = load(ws)['lessons'].values()
    lecture_of = answers_for(rows)
    bindings = {key: row for row in rows for key in row['recording_ids']}
    aliases = {a: row for row in rows for a in row['aliases'] if a.startswith('lesson:')}
    for item in audio:
        row = bindings.get(item['id'])
        if not row:
            historical = aliases.get(item['lesson_key'])
            if historical and lecture_key(historical) != item['lesson_key'][7:]:
                item['association_conflict'] = 'Il numero nel nome appartiene a un collegamento storico. Scegli la lezione.'
                item['lecture_id'] = None
                item['lesson_key'] = 'audio:' + item['id']
            item['legacy_lesson_key'] = item['lesson_key']
            item['lesson_key'] = 'lesson-' + uuid.uuid5(uuid.NAMESPACE_URL, item['lesson_key']).hex
            continue
        item['legacy_lesson_key'] = item['lesson_key']
        item['lesson_key'] = row['id']
        item['course_code'] = row['course']
        item['lecture_id'] = lecture_of(row)
        item['event_id'] = next(iter(row['event_ids']), None)
        if row['hidden'] or row['not_recorded'] or row.get('cancelled') or row.get('pending_trash'):
            item['can_transcribe'] = False
            item['actions'] = [a for a in item.get('actions', []) if a not in {'enqueue', 'retry', 'restart', 'recover'}]
            item.setdefault('blocking_reasons', []).append({'code': 'LESSON_STATE', 'message': 'Questa lezione è stata tolta, annullata o segnata come non registrata.'})
    return audio


def project_events(ws, events):
    rows = load(ws)['lessons'].values()
    bindings = _event_rows(rows)
    retired = {key for row in rows for key in row.get('retired_event_ids', [])}
    for event in events:
        if event['id'] in retired:
            event.update(eligibility='CANCELLED', reason='Occorrenza riunita localmente', reasonCode='LOCAL_EXCLUSION')
            continue
        row = bindings.get(event['id'])
        if not row or _follows_calendar(row): continue
        event.update(courseCode=row['course'], lessonNumber=row['number'])
        if row['hidden'] or row.get('cancelled'):
            event.update(eligibility='CANCELLED', reason='Lezione rimossa localmente', reasonCode='LOCAL_EXCLUSION')
    return events


def _notes_lectures(ws, rows, published):
    """{lesson: the lecture whose notes it has}. A renumbered one has those of its old number until it is reviewed.

    The same notes are never given to two lessons, unless both really have that number.
    """
    from .notes_sources import written_for
    claims = {}
    for row in rows:
        review = row.get('revision_required')
        old = {'course': row.get('review_course', row['course']), 'number': row.get('review_original')} if review else {}
        weight = 3 if row['hidden'] else 0 if not review else 1 if old['number'] else 2
        claims[row['id']] = lecture_key(old) or lecture_key(row), weight
    strongest = {}
    for lecture, weight in claims.values():
        strongest[lecture] = min(weight, strongest.get(lecture, weight))
    for lecture in [lecture for lecture, weight in strongest.items() if weight == 0 and lecture in published and (lecture, 1) in claims.values()]:
        # A lesson has now the number of one that waits for its review: the notes are its own only if it was written since.
        if not written_for(ws, lecture, next(row for row in rows if claims[row['id']] == (lecture, 0))):
            strongest[lecture] = 1
    return {identifier: lecture for identifier, (lecture, weight) in claims.items() if weight == strongest[lecture]}


def named(row):
    """A lesson in a sentence, after “è”: never the code of a run."""
    if row['hidden']:
        return 'di una lezione tolta dal corso'
    return f'della lezione {row["number"]} di {row["course"]}' if row['course'] and row['number'] else f'della lezione «{row["title"]}», ancora senza numero'


def listing(ws, audio=None, transcripts=None):
    from .audio_sources import policy, project, shown_title
    from .notes_scope import declined
    from .notes_sources import outdated
    from .published_lessons import published_lessons
    from .recording_library import discover
    from .transcript_library import scan
    published = published_lessons(ws)
    transcripts = scan(ws) if transcripts is None else transcripts
    audio = project(ws, discover(ws)) if audio is None else audio
    present = {item['id'] for item in audio}
    rows = list(snapshot(ws, audio, transcripts, published)['lessons'].values())
    sources, lectures = policy(ws), _notes_lectures(ws, rows, published)
    # A lesson whose number is still to be confirmed already asks for the student; its notes have the old one.
    judged = outdated(ws, [lectures[row['id']] for row in rows if not row['revision_required'] and not row['hidden'] and lectures.get(row['id']) in published], transcripts)
    imports = sources['imports']
    @lru_cache(None)
    def restorable(code):
        from .course_restore import can_restore  # The Word libraries, only for a Word that is missing.
        return can_restore(ws, code)
    for row in rows:  # Lessons saved by earlier versions carry the name of the copied file.
        if not row.get('title_override'):
            row['title'] = shown_title(row['title'], row['recording_ids'], imports)
        notes = published.get(lectures.get(row['id']))
        updated, word = notes or (None, None)
        row.update(judged.get(lectures.get(row['id']) if not row['revision_required'] else None, {'notes_outdated': None, 'notes_to_check': False}))
        row.update(in_course_word=notes is not None, notes_updated_at=updated, course_word=word,
                   notes_declined=declined(ws, lectures.get(row['id'])),
                   audio_missing=bool(row['recording_ids']) and not present.intersection(row['recording_ids']),
                   can_restore_word=notes is not None and word is None and restorable(lectures[row['id']].rsplit('-L', 1)[0]))
        # Two texts for one lesson: the apps ask which one is right, as after a new number.
        if len(lesson_texts(row, [text for text in transcripts if text['id'] in row['transcript_ids']], sources)) > 1:
            row['revision_required'] = True
    return rows


def _idle(ws, rows, *, allow_renames=False, allow_queued=False):
    if not allow_renames and any(row.get('pending_renames') for row in rows):
        raise ValueError('I file di questa lezione stanno ancora cambiando nome: aspetta che finisca, poi riprova.')
    from .audio_sources import _idle as idle_audio
    from .capture import CaptureStore
    from .capture_dashboard import _assert_editable
    if not allow_queued:
        idle_audio(ws, {key for row in rows for key in row['recording_ids']})
    store = CaptureStore(ws)
    for row in rows:
        for event in row['event_ids']: _assert_editable(store, event)
    from . import file_lock
    for state_file in ws.runs_dir.glob('_batches/*/notes-run.json'):
        try: state = json.loads(state_file.read_text())
        except (OSError, ValueError): continue
        if any(str(lecture).split('-L')[0] in {r['course'] for r in rows} for lecture in state.get('lectures', [])):
            lease = state_file.parent / '.notes.lock'
            if lease.exists():
                with lease.open('r') as handle:
                    try: file_lock.flock(handle, file_lock.LOCK_SH | file_lock.LOCK_NB)
                    except BlockingIOError: raise ValueError('Generazione attiva: attendi la fine del lavoro')
    # Generation workers hold this same course's batch journal while running.
    # Inspect status files below instead of assuming UI idleness means no work.
    for row in rows:
        if row['course'] and row['number']:
            run = ws.runs_dir / f"{row['course']}-L{row['number']:02d}"
            lease = run / '.generation.lock'
            if lease.exists():
                with lease.open('r') as handle:
                    try: file_lock.flock(handle, file_lock.LOCK_SH | file_lock.LOCK_NB)
                    except BlockingIOError: raise ValueError('Generazione o pubblicazione attiva: attendi la fine del lavoro')
            for status_file in run.glob('**/status.json') if run.exists() else []:
                try: state = json.loads(status_file.read_text())
                except (OSError, ValueError): continue
                from .transcription_queue import _alive
                if state.get('status') in {'RUNNING', 'CANCELLING'} and _alive(state.get('pid'), ws):
                    raise ValueError('Questa lezione è in lavorazione: fermala o aspetta che finisca, poi modificala.')


def _publish(ws, value):
    """Save the lessons, then the calendar that shows them."""
    from .capture import CaptureStore, read_json
    from .capture_dashboard import local_changes
    store = CaptureStore(ws)
    if not store.schedule_path.exists():
        return save(ws, value)
    with store.lock():
        changes, target = local_changes(store, value), store.directory / 'overrides.json'
        if changes['events'] != read_json(target, {'events': {}})['events']:
            store.save(target, changes)
        save(ws, value)
        config = store.config()
        store.save_schedule(store.source_events(), config, overrides=changes)
        store.save_config(config)


def release_overrides(ws):
    """Move to Capture what earlier versions saved in the lessons, before anything newer is written there."""
    from .capture import CaptureStore
    if take_overrides(load(ws), {event['id'] for event in CaptureStore(ws).source_events()}):
        locked(lambda ws: _publish(ws, load(ws)))(ws)


def _has_notes(ws, lecture):
    from .published_lessons import published_lessons
    return (ws.runs_dir / lecture / 'lecture_notes.candidate.json').is_file() or lecture in published_lessons(ws)


def _revision(ws, old, row):
    before, after = lecture_key(old), lecture_key(row)
    if before == after:
        return
    row['sources_revision'] = uuid.uuid4().hex
    if before:
        alias = 'lesson:' + before
        if alias not in row['aliases']:
            row['aliases'].append(alias)
        row.setdefault('source_number', old['number'])
    if row.get('revision_required') and (row.get('review_course', old['course']), row.get('review_original')) == (row['course'], row['number']):
        row['revision_required'] = False
        row.pop('review_original', None)
        row.pop('review_course', None)
    # Only notes that were written can be under the wrong number: any other lesson just changes.
    elif row.get('revision_required') or before and _has_notes(ws, before):
        row.setdefault('review_original', old['number'])
        row.setdefault('review_course', old['course'])
        row['revision_required'] = True


def _refresh_title(old, row):
    title = old['title']
    if old.get('title_override') or not row['number']:
        return
    if title.casefold() in {f"lezione {old['number']}", f"{old['course']} {old['number']}".casefold(), (lecture_key(old) or '').casefold()}:
        row.update(title=f"Lezione {row['number']}", title_override=f"Lezione {row['number']}")


def _token(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def rename_candidates(ws, row):
    from .recording_library import discover
    from .transcript_library import scan
    managed = set(inventory(ws, row))
    audio = [item for item in discover(ws) if item['id'] in row['recording_ids'] and item['path'] in managed]
    texts = [item for item in scan(ws) if item['id'] in row['transcript_ids'] and item['path'] in managed]
    result = []
    for kind, items in [('audio', audio), ('text', texts)]:
        for position, item in enumerate(items, start=1):
            source = Path(item['path'])
            target = source.with_name(f"{lecture_key(row)}-{position}{source.suffix}")
            if source != target:
                result.append({'kind': kind, 'id': item['id'], 'path': str(source), 'target': str(target)})
    return result


@locked
def resume_renames(ws, identifier):
    from .recording_library import records, save as save_audio, _move_original
    from .transcript_library import index, _references
    from .utils import file_sha256
    value = load(ws)
    row = value['lessons'][identifier]
    _idle(ws, [row], allow_renames=True)
    for move in list(row.get('pending_renames', [])):
        source, target = Path(move['path']), Path(move['target'])
        digest = move['sha256']
        if source.exists() and target.exists() and source.stat().st_ino != target.stat().st_ino:
            raise ValueError('C’è già un file con questo nome: spostalo o cambiagli nome, poi riprova.')
        if not source.exists() and (not target.exists() or file_sha256(target) != digest):
            raise ValueError('Un file da rinominare non c’è più: aggiorna la pagina e riprova.')
        if move['kind'] == 'audio':
            item = records(ws).get(move['id'])
            if item is None:
                raise ValueError('Questa registrazione non c’è più: aggiorna la pagina e scegline un’altra.')
            item['pending_destination'] = str(target)
            save_audio(ws, item)
        if source.exists():
            _move_original(source, target, digest)
        if move['kind'] == 'audio':
            item.update(path=str(target), file_identity=[target.stat().st_dev, target.stat().st_ino])
            item.pop('pending_destination', None)
            save_audio(ws, item)
        else:
            known = index(ws)
            item = known[move['id']]
            item.update(path=str(target), title=target.stem, file_identity=[target.stat().st_dev, target.stat().st_ino])
            known[item['id']] = item
            atomic_json_write(path(ws).parent / 'transcripts.json', known)
            _references(ws, item)
        row['pending_renames'].remove(move)
        save(ws, value)
    return {'status': 'OK', 'message': 'Rinomina completata.'}


def _moment(value):
    try:
        return datetime.fromisoformat(value)
    except (ValueError, TypeError) as error:
        raise ValueError(f'Non capisco la data «{value}». Sceglila di nuovo dal calendario. Non ho cambiato nulla.') from error


@locked
def update_lesson(ws, payload):
    value = snapshot(ws)
    rows = value['lessons']
    identifier = payload.get('id')
    creating = payload.get('action') == 'create'
    row = deepcopy(rows.get(identifier))
    if creating:
        identifier = payload.get('new_id') or 'lesson-' + uuid.uuid4().hex
        row = {'id': identifier, 'aliases': [], 'course': None, 'number': None,
               'title': '', 'date': None, 'recording_ids': [], 'transcript_ids': [],
               'event_ids': [], 'not_recorded': False, 'hidden': False,
               'revision_required': False, 'manual': True}
    if row is None or row['hidden']:
        raise ValueError('Questa lezione non c’è più: aggiorna la pagina e scegline un’altra.')
    before = deepcopy(row)
    patch = payload.get('patch', {})
    if not isinstance(patch, dict) or set(patch) - {'course', 'number', 'title', 'date', 'end', 'timezone'}:
        raise ValueError('Questa azione non si può fare adesso: aggiorna la pagina e riprova. Non ho cambiato nulla.')
    course = patch.get('course', row['course'])
    number = patch.get('number', row['number'])
    codes = {course['code'] for course in ws.configuration_store().load()['courses']}
    if course not in codes or type(number) is not int or not 1 <= number <= 999:
        raise ValueError('Scegli un corso e un numero da 1 a 999')
    row.update(course=course, number=number)
    _refresh_title(before, row)
    if 'title' in patch:
        title = patch['title'].strip() if isinstance(patch['title'], str) else ''
        if not title or len(title) > 300 or any(ord(char) < 32 for char in title):
            raise ValueError('Inserisci un titolo da 1 a 300 caratteri')
        row.update(title=title, title_override=title)
    for field, override in [('date', 'date_override'), ('end', 'end_override'), ('timezone', 'timezone_override')]:
        if field in patch:
            row[override] = patch[field]
    if row.get('date_override'):
        row['date'] = row['date_override']
        starts = _moment(row['date'])
        if starts.tzinfo is None:
            raise ValueError(f'Alla data «{row["date"]}» manca l’ora con il fuso orario. Sceglila di nuovo dal calendario. Non ho cambiato nulla.')
    if row.get('end_override'):
        end = _moment(row['end_override'])
        if end.tzinfo is None or not row['date'] or end <= datetime.fromisoformat(row['date']):
            raise ValueError('La fine deve essere successiva all’inizio')
        if row['event_ids'] and end - datetime.fromisoformat(row['date']) > timedelta(hours=12):
            raise ValueError('Una lezione del calendario può durare al massimo 12 ore')
    if row.get('timezone_override'):
        try:
            ZoneInfo(row['timezone_override'])
        except (ValueError, TypeError, OSError, KeyError) as error:  # ZoneInfoNotFoundError is a KeyError.
            raise ValueError(f'Non conosco il fuso orario «{row["timezone_override"]}». Scrivilo come Europe/Rome, oppure lascia quello che c’era. Non ho cambiato nulla.') from error
    conflicts = [other for other in rows.values() if other['id'] != identifier and not other['hidden']
                 and other['course'] == course and other['number'] == number]
    mode = payload.get('conflict', 'stop')
    affected = [before]
    if conflicts:
        other = conflicts[0]
        if len(conflicts) != 1 or mode not in {'swap', 'merge'}:
            return {'status': 'CONFLICT', 'conflicts': conflicts, 'message': 'Numero occupato: confronta le lezioni.'}
        _idle(ws, [other], allow_queued=True)
        affected.append(deepcopy(other))
        if mode == 'swap':
            if before['course'] != course or before['number'] is None:
                raise ValueError('Lo scambio richiede due lezioni numerate dello stesso corso')
            other['number'] = before['number']
            _revision(ws, affected[-1], other)
            _refresh_title(affected[-1], other)
        else:
            if row['event_ids'] and other['event_ids']:
                row.setdefault('retired_event_ids', []).extend(other['event_ids'])
            else:
                row['event_ids'] = list(dict.fromkeys(row['event_ids'] + other['event_ids']))
            for field in ('recording_ids', 'transcript_ids'):
                row[field] = list(dict.fromkeys(row[field] + other[field]))
                other[field] = []
            other.update(hidden=True, merged_into=identifier)
    # The text of a recording finds its lesson when it is ready: only the file being read has to keep its name.
    _idle(ws, [before, row], allow_queued=not payload.get('rename_paths'))
    token = _token([snapshot(ws), payload.get('patch'), mode])
    if payload.get('preview'):
        return {'status': 'OK', 'token': token, 'new_id': identifier, 'before': before, 'after': row, 'affected': affected,
                'renames': rename_candidates(ws, row)}
    if payload.get('token') != token:
        raise ValueError('Nel frattempo i file sono cambiati: riapri questa finestra e riprova. Non ho cambiato nulla.')
    _revision(ws, before, row)
    selected = payload.get('rename_paths', [])
    candidates = rename_candidates(ws, row)
    if not isinstance(selected, list) or set(selected) - {move['path'] for move in candidates}:
        raise ValueError('Nel frattempo i file sono cambiati: scegli di nuovo quelli da rinominare.')
    from .utils import file_sha256
    row['pending_renames'] = [{**move, 'sha256': file_sha256(Path(move['path']))} for move in candidates if move['path'] in selected]
    if any(Path(move['target']).exists() for move in row['pending_renames']):
        raise ValueError('C’è già un file con uno di questi nomi: scegli altri file, oppure cambia nome a quello.')
    if row['pending_renames']:
        from .recording_library import sync
        sync(ws)
    rows[identifier] = row
    _publish(ws, value)
    if row['pending_renames']:
        resume_renames(ws, identifier)
    return {'status': 'OK', 'id': identifier, 'message': 'Lezione aggiornata.'}


def selected_transcript(ws, row):
    from .transcript_library import scan
    texts = [text for text in scan(ws) if text['id'] in row['transcript_ids']]
    preferred = row.get('preferred_transcript')
    if preferred:
        return next((text for text in texts if text['id'] == preferred), None)
    return texts[0] if len(texts) == 1 else None


@locked
def adopt_text(ws, new, earlier):
    """A recording was heard again: `new` takes the place of the texts it had, unless the student chose one of another source."""
    value = snapshot(ws)
    for row in value['lessons'].values():
        chosen, its = row.get('preferred_transcript'), {new, *earlier}
        if new in row['transcript_ids'] and (chosen in its or not chosen and its.issuperset(row['transcript_ids'])):
            row['preferred_transcript'] = new
            save(ws, value)


def lesson_texts(row, texts, sources):
    """Which of these transcripts of one lesson the notes use: more than one means that the student has to choose.

    The student chooses a TXT in the lesson; choosing or excluding a recording settles it among recordings.
    Two copies of the same words are one text.
    """
    from .transcript_library import different
    chosen = [text for text in texts if row and row.get('preferred_transcript', '') == text.get('id')]
    if chosen or len(texts) < 2:
        return chosen or texts
    texts = [text for text in texts if text.get('recording_id') not in sources['excluded']] or texts
    heard = [text for text in texts if text.get('recording_id') in sources['preferred'].values()]
    return heard if len(heard) == 1 and all(text.get('recording_id') for text in texts) else different(texts)


def source_revision(ws, lecture):
    rows = list(load(ws)['lessons'].values())
    matches = [row for row in rows if not row['hidden'] and lecture_key(row) == lecture]
    if len(matches) == 1:
        # Results made for a removed lesson are not this one's, even under the same number.
        removed = sorted(row['id'] for row in rows if row['hidden'] and (lecture_key(row) == lecture or 'lesson:' + lecture in row['aliases']))
        return matches[0].get('sources_revision') or (_token(removed) if removed else None)
    historical = [row for row in rows if 'lesson:' + lecture in row['aliases'] and row.get('sources_revision')]
    return _token([row['sources_revision'] for row in historical]) if historical else None


@locked
def renumber(ws, changes, *, preview=False, expected=None):
    if not isinstance(changes, list) or not changes or len(changes) > 999:
        raise ValueError('Indica le lezioni da rinumerare')
    value = snapshot(ws); rows = value['lessons']; seen = set(); result = []; originals = []
    for change in changes:
        identifier, number = change.get('id'), change.get('number')
        if identifier not in rows or identifier in seen or type(number) is not int or not 1 <= number <= 999:
            raise ValueError('Il numero della lezione deve essere da 1 a 999.')
        row = rows[identifier]
        if 'before' in change and change['before'] != row['number']: raise ValueError('Nel frattempo i numeri delle lezioni sono cambiati: riapri questa finestra e riprova. Non ho cambiato nulla.')
        if row['hidden'] or not row['course']: raise ValueError('Per cambiare numero a questa lezione prima ripristinala e scegli il suo corso.')
        seen.add(identifier)
        originals.append(deepcopy(row))
        result.append({'id': identifier, 'before': row['number'], 'after': number})
        row['number'] = number
    claims = {}
    for row in rows.values():
        if row['hidden'] or row['number'] is None or not row['course']: continue
        key = (row['course'], row['number'])
        if key in claims and (row['id'] in seen or claims[key] in seen): raise ValueError(f"Lezione {row['number']} già occupata nel corso {row['course']}. Sposta gli audio nella lezione esistente oppure includila nella rinumerazione.")
        claims.setdefault(key, row['id'])
    _idle(ws, [*originals, *[rows[key] for key in seen]], allow_queued=True)
    token = _token([originals, result])
    if not preview:
        if expected is not None and expected != token:
            raise ValueError('Nel frattempo i file sono cambiati: riapri questa finestra e riprova. Non ho cambiato nulla.')
        for old in originals:
            row = rows[old['id']]
            _revision(ws, old, row)
            _refresh_title(old, row)
        _publish(ws, value)
    return {'status': 'OK', 'changes': result, 'token': token, 'message': 'Numerazione verificata.' if preview else 'Numerazione aggiornata.'}


@locked
def move_audio(ws, recording, target, *, preview=False, expected=None):
    value = snapshot(ws); rows = value['lessons']
    if target is not None and (target not in rows or rows[target]['hidden'] or rows[target].get('cancelled')):
        raise ValueError('La lezione che hai scelto non c’è più: aggiorna la pagina e scegline un’altra.')
    sources = [row for row in rows.values() if recording in row['recording_ids']]
    if not sources: raise ValueError('Questo audio non è più nella raccolta: aggiorna la pagina. Se il file ce l’hai ancora, aggiungilo di nuovo.')
    from .transcript_library import scan
    texts = [t for t in scan(ws) if t.get('recording_id') == recording]
    destination = rows.get(target)
    _idle(ws, [*sources, *([destination] if destination else [])])
    token = _token([sources, destination, texts])
    if preview:
        return {'status': 'OK', 'token': token, 'transcripts': [t['title'] for t in texts]}
    if expected is not None and expected != token:
        raise ValueError('Nel frattempo i file sono cambiati: riapri questa finestra e riprova. Non ho cambiato nulla.')
    if destination in sources:
        return {'status': 'OK', 'message': 'L’audio è già collegato a questa lezione.'}
    if destination is None:
        key = 'audio:' + recording
        identifier = 'lesson-' + uuid.uuid5(uuid.NAMESPACE_URL, key).hex
        from .audio_sources import policy, shown_title
        from .recording_library import discover
        # On its own it has the name and the day of its file, not those of the lesson it leaves.
        item = next((item for item in discover(ws) if item['id'] == recording), {})
        destination = rows.get(identifier) or {
            'id': identifier, 'aliases': [key], 'title': shown_title(item.get('title') or sources[0]['title'], [recording], policy(ws)['imports']),
            'date': item.get('recorded_at') or item.get('created_at') or sources[0]['date'], 'recording_ids': [], 'transcript_ids': [], 'event_ids': [],
            'not_recorded': False, 'hidden': False, 'revision_required': False, 'course': None, 'number': None,
        }
        destination.update(hidden=False, course=None, number=None)
        rows[identifier] = destination
        if destination in sources:
            save(ws, value)
            return {'status': 'OK', 'message': 'Audio scollegato. Lo trovi tra i file da associare.'}
    _transfer(ws, value, sources, destination, {recording}, {t['id'] for t in texts})
    return {'status': 'OK', 'message': 'Registrazione aggiornata.'}


def _transfer(ws, value, sources, destination, recordings, texts):
    """Move recordings and transcripts out of `sources` and save; other sources stay where they are."""
    for row in sources:
        row['recording_ids'] = [key for key in row['recording_ids'] if key not in recordings]
        row['transcript_ids'] = [key for key in row['transcript_ids'] if key not in texts]
        row['sources_revision'] = uuid.uuid4().hex
        if row.get('preferred_transcript') in texts:
            row.pop('preferred_transcript')
        if not row['recording_ids'] and not row['transcript_ids'] and not row['event_ids'] and not row.get('manual'):
            row['hidden'] = True
    destination['recording_ids'] = list(dict.fromkeys([*destination['recording_ids'], *sorted(recordings)]))
    destination['transcript_ids'] = list(dict.fromkeys([*destination['transcript_ids'], *sorted(texts)]))
    destination['sources_revision'] = uuid.uuid4().hex
    if not recordings:
        return save(ws, value)
    destination['not_recorded'] = False
    save(ws, value)
    from .audio_sources import policy, save_policy
    choices = policy(ws)
    for row in [*sources, destination]:
        key = row['id']
        if key == destination['id'] or choices['preferred'].get(key) in recordings:
            choices['preferred'].pop(key, None)
        required = choices.setdefault('require_choice', [])
        if key == destination['id'] and len(row['recording_ids']) > 1 and key not in required:
            required.append(key)
        if len(row['recording_ids']) <= 1 and key in required:
            required.remove(key)
    save_policy(ws, choices)


def inventory(ws, row):
    from .recording_library import records, allowed, folder, discover
    from .transcript_library import scan
    from .audio_sources import policy as source_policy
    imports = source_policy(ws)['imports']
    known = records(ws); known.update({i['id']: i for i in discover(ws)}); candidates = []
    for key in row['recording_ids']:
        item = known.get(key, {})
        for field in ('path', 'export_text'):
            # Files copied by import and generated transcripts are managed;
            # audio discovered in a user folder remains the user's original.
            if field == 'path' and key not in imports and not item.get('capture_status'):
                continue
            if item.get(field): candidates.append(Path(item[field]))
    candidates += [Path(t['path']) for t in scan(ws) if t['id'] in row['transcript_ids']]
    # Only catalogued managed files; never originals, Word notebooks or arbitrary folders.
    base = folder(ws).resolve(); files = []
    for candidate in dict.fromkeys(candidates):
        if candidate.is_symlink() or not candidate.is_file(): continue
        resolved = candidate.resolve()
        if allowed(ws, candidate) or resolved.is_relative_to(base / 'Trascrizioni'):
            shared = any(candidate == Path(item.get(field, '/nonexistent')) for key, item in known.items()
                         if key not in row['recording_ids'] for field in ('path', 'export_text'))
            if not shared: files.append(str(candidate))
    rows = load(ws)['lessons'].values()
    owned_runs = [ws.runs_dir / '_recordings' / key for key in row['recording_ids']]
    aliases = [a.removeprefix('lesson:') for a in row['aliases'] if a.startswith('lesson:')]
    for lecture in aliases:
        if not any(other['id'] != row['id'] and ('lesson:' + lecture in other['aliases'] or lecture_key(other) == lecture) for other in rows):
            owned_runs.append(ws.runs_dir / lecture)
    for run in owned_runs:
        if not run.exists() or run.is_symlink(): continue
        for item in run.rglob('*'):
            if item.is_file() and not item.is_symlink() and not any(parent.is_symlink() for parent in item.parents) and item.resolve().is_relative_to(ws.runs_dir.resolve()):
                files.append(str(item))
    return sorted(set(files))


@locked
def action(ws, payload):
    value = snapshot(ws); rows = value['lessons']; identifier = payload.get('id'); action = payload.get('action')
    if identifier not in rows: raise ValueError('Questa lezione non c’è più: aggiorna la pagina e scegline un’altra.')
    row = rows[identifier]
    if action == 'inventory': return {'status': 'OK', 'files': row.get('pending_trash') or inventory(ws, row)}
    if action == 'cancel-file-trash':
        requested = payload.get('path')
        if (not isinstance(requested, str) or row.get('pending_trash_mode') != 'file'
                or row.get('pending_trash') != [requested] or not Path(requested).is_file()):
            raise ValueError('Verifica lo stato del file prima di annullare lo spostamento nel Cestino')
        row.pop('pending_trash')
        row.pop('pending_trash_mode')
        save(ws, value)
        return {'status': 'OK', 'message': 'Spostamento annullato. Il file è ancora nella raccolta.'}
    _idle(ws, [row], allow_queued=action not in {'delete', 'delete-file'})
    if action in {'prefer-transcript', 'review-sources'}:
        transcript = payload.get('transcript')
        recording_review = action == 'review-sources' and payload.get('recording') in row['recording_ids']
        if transcript not in row['transcript_ids'] and not recording_review:
            raise ValueError('Scegli una trascrizione di questa lezione')
        from .transcript_library import scan
        if not recording_review and not any(text['id'] == transcript for text in scan(ws)):
            raise ValueError('Questa trascrizione non c’è più: aggiorna la pagina e scegline un’altra.')
        if transcript:
            row['preferred_transcript'] = transcript
        row['sources_revision'] = uuid.uuid4().hex
        if action == 'review-sources':
            row['revision_required'] = False
            row.pop('review_original', None)
            row.pop('review_course', None)
    elif action == 'move-transcript':
        transcript = payload.get('transcript')
        target = rows.get(payload.get('target'))
        from .transcript_library import scan
        text = next((text for text in scan(ws) if text['id'] == transcript), None)
        if text is None or text.get('recording_id') or target is None or target['hidden'] or transcript not in row['transcript_ids']:
            raise ValueError('Scegli un testo che non è già di un’altra lezione, e la lezione a cui darlo.')
        _idle(ws, [target])
        row['transcript_ids'].remove(transcript)
        target['transcript_ids'] = list(dict.fromkeys(target['transcript_ids'] + [transcript]))
        if row.get('preferred_transcript') == transcript:
            row.pop('preferred_transcript')
        row['sources_revision'] = uuid.uuid4().hex
        target['sources_revision'] = uuid.uuid4().hex
    elif action in {'cancelled', 'uncancelled'}:
        row['cancelled'] = action == 'cancelled'
    elif action == 'not-recorded':
        from .recording_library import records
        from .recording_library import discover
        known = records(ws); known.update({i['id']: i for i in discover(ws)})
        if any(Path(known.get(key, {}).get('path', '/nonexistent')).is_file() for key in row['recording_ids']):
            raise ValueError('La lezione ha un audio. Rimuovilo prima di segnarla non registrata.')
        if not row.get('date') or datetime.fromisoformat(row['date'].replace('Z', '+00:00')) > datetime.now(UTC):
            raise ValueError('Puoi segnare non registrata soltanto una lezione passata')
        row['not_recorded'] = True
    elif action == 'recorded': row['not_recorded'] = False
    elif action == 'delete-file':
        requested = payload.get('path')
        if row.get('pending_trash'): raise ValueError('C’è un’eliminazione in corso: aspetta che finisca, poi riprova.')
        if requested not in inventory(ws, row): raise ValueError('Questo file non c’è più, oppure serve anche a un’altra lezione: aggiorna la pagina.')
        row['pending_trash'] = [requested]
        row['pending_trash_mode'] = 'file'
    elif action == 'hide': row['hidden'] = True
    elif action == 'restore':
        if row.get('pending_trash'): raise ValueError('I file di questa lezione si stanno ancora eliminando: aspetta che finisca, poi ripristinala.')
        if row['course'] and row['number'] and any(not other['hidden'] and other['id'] != row['id'] and (other['course'], other['number']) == (row['course'], row['number']) for other in rows.values()):
            raise ValueError('Un’altra lezione ha già questo numero: cambia il suo, poi ripristina questa.')
        row['hidden'] = False
    elif action == 'delete':
        files = row.get('pending_trash') or inventory(ws, row)
        expected = payload.get('files')
        if expected != files: raise ValueError('Nel frattempo i file sono cambiati: riapri questa finestra prima di eliminare. Non ho cancellato nulla.')
        if row.get('pending_trash_mode') != 'file':
            row['hidden'] = True
            row['pending_trash_mode'] = 'lesson'
        row['pending_trash'] = files
    else: raise ValueError('Questa azione non si può fare adesso: aggiorna la pagina e riprova. Non ho cambiato nulla.')
    from .recording_library import sync
    sync(ws)
    _publish(ws, value)
    return {'status': 'OK', 'files': row.get('pending_trash', []), 'message': 'Stato della lezione aggiornato.'}


@locked
def trash_completed(ws, identifier, completed):
    value = load(ws); row = value['lessons'][identifier]
    row['pending_trash'] = [p for p in row.get('pending_trash', []) if p not in completed]
    if not row['pending_trash']: row.pop('pending_trash_mode', None)
    save(ws, value)
    return {'status': 'OK', 'remaining': row['pending_trash']}


def profile(ws, code):
    from .memory import snapshot as preference_snapshot

    settings = ws.configuration_store().load()
    course = next((c for c in settings['courses'] if c['code'] == code), None)
    if not course: raise ValueError('Questo corso non c’è più: aggiorna la pagina e scegline un altro.')
    return {'status': 'OK', 'course': course,
            'notes': preference_snapshot(settings, scope='course', area='notes', course=code)}


def import_items(ws, items):
    from .audio_sources import settled
    if not isinstance(items, list) or not 1 <= len(items) <= 100:
        raise ValueError('Scegli da 1 a 100 file audio')
    return _import_items(ws, items, settled(ws, [item['path'] for item in items]))


@locked
def _import_items(ws, items, ready):
    from .audio_sources import beside_a_text, elsewhere, import_audio, inspect_audio, recognised
    from .capture import CaptureStore
    codes = {c['code'] for c in ws.configuration_store().load()['courses']}
    events = {e['id'] for e in CaptureStore(ws).source_events()}
    value = snapshot(ws)
    for item in items:
        inspect_audio(ws, item['path'], ready)
        if item.get('recorded_at'):
            if datetime.fromisoformat(item['recorded_at']).tzinfo is None:
                raise ValueError('Conferma la data con il suo fuso orario')
        if item.get('target'):
            target = value['lessons'].get(item['target'])
            if not target or target['hidden']: raise ValueError('La lezione che hai scelto non c’è più: aggiorna la pagina e scegline un’altra.')
            _idle(ws, [target])
        if item.get('event_id') and item['event_id'] not in events: raise ValueError('Questa lezione non c’è più: aggiorna la pagina e scegline un’altra.')
        if item.get('course') and item['course'] not in codes: raise ValueError('Questo corso non c’è più: aggiorna la pagina e scegline un altro.')
        number = item.get('lesson')
        if number is not None and (not item.get('course') or type(number) is not int or not 1 <= number <= 999):
            raise ValueError('Il numero della lezione deve essere da 1 a 999.')
    results, again = [], []
    for item in items:
        target = value['lessons'].get(item.get('target'))
        event_id = item.get('event_id')
        if target: event_id = target['event_ids'][0] if target['event_ids'] else None
        result = import_audio(ws, [item['path']], event_id=event_id,
                              course=target['course'] if target else item.get('course'),
                              lesson=target['number'] if target else item.get('lesson'), ready=ready)
        for imported in result['imported']:
            if target and (not imported['duplicate'] or item.get('move_duplicate') is True):
                current = snapshot(ws)
                row = next(r for r in current['lessons'].values() if imported['recording_id'] in r['recording_ids'])
                if row['id'] != target['id']: move_audio(ws, imported['recording_id'], target['id'])
            if item.get('recorded_at') and not imported['duplicate']:
                from .audio_sources import policy, save_policy
                choices = policy(ws)
                choices['imports'][imported['recording_id']]['recorded_at'] = item['recorded_at']
                save_policy(ws, choices)
            results.append(imported)
            if imported['duplicate']:
                again.append((imported['recording_id'], *((target['course'], target['number']) if target else (item.get('course'), item.get('lesson')))))
    return {'status': 'OK', 'imported': results, 'message': recognised(results, elsewhere(ws, again), beside_a_text(ws, results))}


def assert_generation_allowed(ws, code, number):
    rows = load(ws)['lessons'].values()
    lecture = f'{code}-L{number:02d}'
    taken = any(not row['hidden'] and lecture_key(row) == lecture for row in rows)
    for row in rows:
        active = lecture_key(row) == lecture
        if row['hidden']:
            if active and not taken:  # Else its number belongs to another lesson now, which answers for itself.
                raise Refusal('LESSON_REMOVED', f'La lezione {number} è stata tolta dal corso. Per scriverne gli appunti ripristinala '
                              'dalle lezioni rimosse, oppure dai questo numero a un’altra lezione. Il Word non è stato toccato.')
        elif row['revision_required'] and active:
            old = row.get('review_original')
            before = f' Prima era la {old}.' if old and old != number else ''
            raise Refusal('LESSON_NEEDS_REVIEW', f'La lezione {number} è cambiata dopo gli ultimi appunti.{before} Aprila, conferma da quale '
                          'trascrizione scrivere e chiedi di nuovo gli appunti. Il Word non è stato toccato.')
        elif row['revision_required'] and not taken and 'lesson:' + lecture in row['aliases']:
            now = f'la {row["number"]}' if row['course'] == code else f'la {row["number"]} di {row["course"]}'
            raise Refusal('LESSON_RENUMBERED', f'La lezione {number} ora è {now}: aprila, conferma da quale trascrizione scrivere '
                          'e chiedi gli appunti con il numero nuovo. Il Word non è stato toccato.')


def former_lectures(ws, lecture):
    """{number this lesson had: True when another lesson has it now}. Notes under a free one are only its own."""
    rows = [row for row in load(ws)['lessons'].values() if not row['hidden']]
    row = next((row for row in rows if lecture_key(row) == lecture), None)
    if row is None:
        return {}
    taken = {lecture_key(other) for other in rows}
    others = {alias for other in rows if other is not row for alias in other['aliases']}
    return {alias[7:]: alias[7:] in taken for alias in row['aliases']
            if alias.startswith('lesson:') and alias != 'lesson:' + lecture and alias not in others}


def identities(ws, lectures):
    """{lecture: what its lesson keeps when its number changes}, for the numbers that a lesson has."""
    return {lecture_key(row): {'id': row['id'], 'sources': [*row['recording_ids'], *row['transcript_ids']]}
            for row in snapshot(ws)['lessons'].values() if not row['hidden'] and lecture_key(row) in lectures}


def another_lesson(ws, lecture, kept):
    """True when the notes that `identities` said were of `kept` are not, or may not be, of the lesson that has this number now."""
    rows = list(snapshot(ws)['lessons'].values())
    now = next((row for row in rows if not row['hidden'] and lecture_key(row) == lecture), {})
    if kept:
        owners = [row['id'] for row in rows if not row['hidden'] and {*kept['sources']} & {*row['recording_ids'], *row['transcript_ids']}]
        if not owners and all(row['id'] != kept['id'] for row in rows):
            return False  # The file of a lesson with no recording was renamed: a removed lesson is still in the registry.
        return bool(now or owners) and now.get('id') not in (owners or [kept['id']])
    # Notes of an earlier version do not say it: they are its own if this number never changed hands. A recording assigned by hand changes none.
    return any(alias.startswith('lesson:') and alias != 'lesson:' + lecture for alias in now.get('aliases', ())) or any(
        row is not now and ('lesson:' + lecture in row['aliases'] or lecture_key(row) == lecture) for row in rows)


def inspect_imports(ws, paths):
    from .audio_sources import inspect_audio, settled
    from .recording_library import discover
    from .utils import file_sha256
    ready = settled(ws, paths)
    files = [inspect_audio(ws, p, ready) for p in paths]
    existing = discover(ws); by_hash = {}; names = set()
    sizes = {f['size'] for f in files}
    for item in existing:
        p = Path(item['path']); names.add(p.name)
        names.add(item.get('original_name', p.name))
        if item['audio_available'] and p.stat().st_size in sizes:
            by_hash[file_sha256(p)] = item['id']
    for item in files:
        digest = file_sha256(Path(item['path']))
        item['duplicate'] = digest in by_hash
        item['name_collision'] = item['name'] in names
        by_hash[digest] = 'incoming'; names.add(item['name'])
    return files


def rebind(ws, source, course, number, event_id=None, *, deleted=None):
    """Give an explicitly associated recording or transcript to its lesson in the saved registry.

    The saved registry outranks every other association: one that skips it has no effect.
    Callers check for active work before they write anything. `deleted` is a recording that no longer exists.
    """
    if not path(ws).exists(): return
    value = snapshot(ws); rows = value['lessons']
    current = next((r for r in rows.values() if source in {*r['recording_ids'], *r['transcript_ids']}), None)
    if not current: return
    visible = [r for r in rows.values() if not r['hidden']]
    target = (next((r for r in visible if event_id and event_id in r['event_ids']), None)
              or next((r for r in visible if course and number and (r['course'], r['number']) == (course, number)), None))
    if target is current: return save(ws, value)
    is_audio = source in current['recording_ids']
    from .transcript_library import scan
    texts = {t['id'] for t in scan(ws) if source in {t['id'], t.get('recording_id')}}
    alone = not set(current['recording_ids']) - {source, deleted} and not set(current['transcript_ids']) - texts
    if not target and alone and not current['event_ids']:
        _classify(ws, current, course, number)
        save(ws, value); return
    if not target:
        target = {'id': 'lesson-' + uuid.uuid4().hex, 'aliases': [], 'course': course, 'number': number,
                  'title': current['title'], 'date': current['date'],
                  'recording_ids': [], 'transcript_ids': [], 'event_ids': [event_id] if event_id else [],
                  'not_recorded': False, 'hidden': False, 'revision_required': False}
        rows[target['id']] = target
    _transfer(ws, value, [current], target, {source} if is_audio else set(), texts)


@locked
def give_course(ws, course, base):
    """The recordings of a folder that the student said is all of this course, already in the registry without one: a new file needs nothing saved."""
    if not path(ws).exists(): return
    from .ingestion import folder_courses, recording_folders, recording_name_association
    from .recording_library import discover
    settings = ws.configuration_store().load()
    homes = folder_courses(recording_folders(base.resolve(), True), settings, course)
    said = {}
    for item in discover(ws):
        home = homes.get(Path(item['path']).parent)
        if home and not item.get('course_code'):
            code, number = recording_name_association(Path(item['path']), settings, home=home)
            if code == course:
                said[item['id']] = number
    value = snapshot(ws); rows = [row for row in value['lessons'].values() if not row['hidden']]
    taken = {lecture_key(row) for row in rows}
    for row in rows:
        if row['course'] or row['event_ids'] or len(row['recording_ids']) != 1 or row['recording_ids'][0] not in said:
            continue
        number = said[row['recording_ids'][0]]
        lecture = f'{course}-L{number:02d}' if number else None
        _classify(ws, row, course, None if lecture in taken else number)
        taken.add(lecture)
    save(ws, value)


def rebind_event(ws, event_id, course, number):
    """Set the course and number of a calendar lesson in the saved registry."""
    if not path(ws).exists(): return
    value = snapshot(ws)
    _classify(ws, next(r for r in value['lessons'].values() if event_id in r['event_ids'] and not r['hidden']), course, number)
    save(ws, value)


def _classify(ws, row, course, number):
    old = deepcopy(row)
    row.update(course=course, number=number)
    _revision(ws, old, row)


def source_number(ws, code, number):
    """Keep original material labels usable after an explicit renumber."""
    row = next((r for r in load(ws)['lessons'].values() if not r['hidden'] and r['course'] == code and r['number'] == number), {})
    return row.get('source_number') or number
