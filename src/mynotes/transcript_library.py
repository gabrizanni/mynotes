"""User TXT files are the source of truth, independently of original audio."""
from __future__ import annotations

from datetime import datetime, UTC
import hashlib
import json
from pathlib import Path
import re

from .utils import DEVICE, NOT_IN_A_NAME, WINDOWS, atomic_json_write, file_sha256
from .recording_library import assert_reachable, directory, folder, keep_texts, locked, older_texts, records, save, second_name


def index(ws):
    try:
        return json.loads((directory(ws) / 'transcripts.json').read_text())
    except FileNotFoundError:
        return {}


def not_read(ws):
    """The texts that the student put by hand in the collection and that only an import reads: the folder shows the TXT alone."""
    from .recording_library import options
    from .transcript_text import FORMATS
    base = folder(ws)
    try:
        files = [*((base / 'Trascrizioni').rglob('*') if (base / 'Trascrizioni').is_dir() else ()),
                 *(path for path in (base.iterdir() if options(ws).get('folder') else ()) if path.suffix.casefold() in {'.srt', '.vtt'})]
        return sorted(path.name for path in files if path.suffix.casefold() in FORMATS - {'.txt'} and not path.name.startswith(('.', '~$')) and path.is_file())
    except OSError:
        return []


def scan(ws, *, persist=False):
    from .course_names import read
    from .recording_library import options
    base = folder(ws)
    # Do not prune private metadata when a volume/cloud directory is unavailable.
    if not base.exists() and not options(ws).get('folder'):
        if next(older_texts(ws), None) is None and not (ws.runs_dir / '_recordings').is_dir(): return []
        base.mkdir(parents=True, exist_ok=True)
    assert_reachable(base)
    keep_texts(ws)
    home = base / 'Trascrizioni'
    known = index(ws)
    paths = {v['path']: v for v in known.values()}
    inodes = {tuple(v['file_identity']): v for v in known.values() if v.get('file_identity')}
    from .capture import CaptureStore
    from .capture_associations import registry
    links = registry(CaptureStore(ws))['recordings']
    audio = {r.get('export_text'): r for r in records(ws).values() if r.get('export_text')}
    configuration = ws.configuration_store().load()
    courses = {c['code'] for c in configuration['courses']}
    found = {}
    def walk(parent, deep=True):
        for p in parent.iterdir():
            if p.is_symlink() or p.name.startswith('.'):
                continue
            if p.is_dir():
                if deep: yield from walk(p)
            elif p.is_file() and p.suffix.casefold() == '.txt':
                yield p
    # A TXT dropped in the chosen folder itself is one of its files too, still without a course.
    texts = [*(walk(home) if home.exists() else ()), *(walk(base, deep=False) if options(ws).get('folder') else ())]
    for p in sorted(texts):
        stat = p.stat()
        old = paths.get(str(p)) or {}
        moved = inodes.get((stat.st_dev, stat.st_ino))
        if not old and moved and not Path(moved['path']).exists():
            old = moved
        recording = audio.get(str(p), {})
        identifier = old.get('id') or hashlib.sha256(str(p).encode()).hexdigest()[:32]
        code = p.relative_to(home).parts[0] if p.is_relative_to(home) else None
        code = code if code in courses else None
        item = {**old, 'id': identifier, 'path': str(p), 'title': p.stem,
                'course_code': code, 'status': 'COMPLETED',
                'file_identity': [stat.st_dev, stat.st_ino],
                'created_at': old.get('created_at') or datetime.fromtimestamp(stat.st_mtime, UTC).isoformat(),
                'recording_id': old.get('recording_id') or recording.get('id'),
                'transcript_json': old.get('transcript_json') or recording.get('transcript_json'),
                'export_sha256': recording.get('export_sha256') or old.get('export_sha256'),
                'lecture_id': old.get('lecture_id') or recording.get('lecture_id'),
                'association_state': links.get(old.get('recording_id') or recording.get('id'), {}).get('associationState', old.get('association_state', recording.get('association_state', 'unresolved')))}
        # Linked filename inference is refreshed from the current audio;
        # standalone/explicit TXT assignments keep their own identity.
        if recording and not links.get(recording['id']) and old.get('association_source') != 'explicit':
            item['lecture_id'] = recording.get('lecture_id') if recording.get('course_code') == code else None
            item['association_source'] = recording.get('association_source', 'filename')
        elif code and not item['recording_id'] and item.get('association_source') != 'explicit':
            named = read(p.stem, configuration, home=code)
            item.update(lecture_id=f'{code}-L{named.lesson:02d}' if named.lesson and named.course == code else None, association_source='filename')
        link = links.get(item.get('recording_id'))
        if link:
            number = link.get('lessonNumber')
            item['lecture_id'] = f"{code}-L{number:02d}" if code == link.get('courseCode') and type(number) is int and 1 <= number <= 999 else None
            item['association_source'] = 'explicit'
        if code is None:
            item.update(lecture_id=None, association_state='unresolved')
        elif old.get('course_code') and old['course_code'] != code:
            item.update(lecture_id=None, association_state='resolved')
        found[identifier] = item
    from .lesson_registry import answers_for, load as lesson_registry
    lessons = lesson_registry(ws)['lessons'].values()
    owners = {key: row for row in lessons for key in row['transcript_ids']}
    lecture_of = answers_for(lessons)
    for item in found.values():
        owner = owners.get(item['id'])
        if owner:
            item.update(course_code=owner['course'], lecture_id=lecture_of(owner))
    if persist:
        atomic_json_write(directory(ws) / 'transcripts.json', found)
        for item in found.values():
            _references(ws, item)
    return list(found.values())


def _references(ws, item):
    """Keep native/agent links current after Finder moves or renames."""
    from .source_routes import remember_transcript_folder
    remember_transcript_folder(ws, item)
    from .transcription_queue import database, root
    identifier = item.get('recording_id')
    if not identifier or not (root(ws) / 'queue.sqlite3').exists():
        return
    recording = records(ws).get(identifier)
    if recording and recording.get('export_text') != item['path'] and Path(recording.get('export_text') or '/nonexistent').is_file():
        return
    if recording:
        recording.update(export_text=item['path'], transcript_name=Path(item['path']).name,
                         transcript_id=item['id'])
        save(ws, recording)
    with database(ws) as conn:
        for row in conn.execute('SELECT id,result FROM jobs WHERE recording_id=? AND result IS NOT NULL', (identifier,)).fetchall():
            result = json.loads(row['result'])
            if result.get('export_text') != item['path']:
                result['export_text'] = item['path']
                conn.execute('UPDATE jobs SET result=? WHERE id=?', (json.dumps(result), row['id']))


def unique(path):
    candidate, number = Path(path), 2
    while candidate.exists():
        candidate = path.with_name(f'{path.stem} ({number}){path.suffix}')
        number += 1
    return candidate


def _move(source, target):
    if source == target:
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    # Exclusive publication; never overwrite an edited file or a same-name TXT.
    while True:
        target = unique(target)
        try:
            second_name(source, target, file_sha256(source))
            break
        except FileExistsError:
            continue
    source.unlink()
    return target


@locked
def rename(ws, identifier, name):
    value = name.strip()
    if value.casefold().endswith('.txt'):
        value = value[:-4]
    if WINDOWS and (re.search(NOT_IN_A_NAME, value) or DEVICE.fullmatch(value)):
        raise ValueError('Windows non accetta questo nome: scegline uno senza < > : " / \\ | ? *')
    if not value or value in {'.', '..'} or len(value) > 180 or any(ord(c) < 32 or c in '/\\:' for c in value) or value.startswith('.'):
        raise ValueError('Scegli un nome di file valido, senza barre o caratteri di controllo')
    items = {x['id']: x for x in scan(ws, persist=True)}
    if identifier not in items:
        raise ValueError('Non trovo più questa trascrizione nella raccolta: aggiorna la pagina. Se il file ce l’hai ancora, aggiungilo di nuovo.')
    item = items[identifier]
    source = Path(item['path'])
    target = _move(source, source.with_name(value + '.txt'))
    item.update(path=str(target), title=target.stem)
    items[identifier] = item
    atomic_json_write(directory(ws) / 'transcripts.json', items)
    _references(ws, item)
    return {'status': 'OK', 'transcript': item}


@locked
def assign(ws, assignments):
    items = {x['id']: x for x in scan(ws, persist=True)}
    courses = {c['code'] for c in ws.configuration_store().load()['courses']}
    for row in assignments:
        if not isinstance(row, dict) or set(row) - {'transcriptID','courseCode','lessonNumber','associationState','reason','alternatives'}:
            raise ValueError('Questa azione non si può fare adesso: aggiorna la pagina e riprova. Non ho cambiato nulla.')
        if row.get('transcriptID') not in items or row.get('courseCode') not in courses:
            raise ValueError('Scegli una trascrizione esistente e un corso configurato')
        if row.get('lessonNumber') is not None and (type(row['lessonNumber']) is not int or not 1 <= row['lessonNumber'] <= 999):
            raise ValueError('Il numero della lezione deve essere da 1 a 999.')
        if row.get('associationState', 'resolved') not in {'resolved', 'estimated'}:
            raise ValueError('Scegli il corso e un numero di lezione da 1 a 999.')
        if not isinstance(row.get('alternatives', []), list) or any(c not in courses for c in row.get('alternatives', [])):
            raise ValueError('Questa azione non si può fare adesso: aggiorna la pagina e riprova. Non ho cambiato nulla.')
        if row.get('associationState') == 'estimated' and not row.get('reason'):
            raise ValueError('Scrivi perché questa trascrizione è di quella lezione, poi salva.')
    from .capture import CaptureStore
    from .capture_associations import assign_recordings, registry
    from .lesson_registry import load as lesson_registry, rebind
    from .recording_library import discover
    changes, notices = {}, []
    lessons = {key: row for row in lesson_registry(ws)['lessons'].values() for key in row['transcript_ids']}
    for row in assignments:
        item, code, number = items[row['transcriptID']], row['courseCode'], row.get('lessonNumber')
        lecture = f'{code}-L{number:02d}' if number is not None else None
        lesson = lessons.get(item['id'], {'course': None, 'number': None, 'hidden': False})
        chosen = item.get('association_state') == 'resolved' or lesson['course'] and (lesson['course'], lesson['number']) != (code, None)
        if row.get('associationState') == 'estimated' and chosen:
            if (item['course_code'], item['lecture_id']) != (code, lecture):
                notices.append('La scelta già salvata per questa trascrizione resta: una stima non la sostituisce.')
            continue
        if lesson['hidden']:
            raise ValueError('Questa lezione è stata rimossa dall’app. Ripristinala, poi scegli il corso.')
        if lecture and (any(x['id'] != item['id'] and x.get('lecture_id') == lecture for x in items.values())
                        or any((c['courseCode'], c['lessonNumber']) == (code, number) for c in changes.values())):
            message = f'La lezione {number} di {code} ha già una trascrizione. Scegli un altro numero, oppure apri quella lezione e aggiungi lì questo TXT.'
            if row.get('associationState') != 'estimated':
                raise ValueError(message)
            notices.append(message)
            number = None  # Both files remain independent sources.
        changes[item['id']] = {'courseCode': code, 'lessonNumber': number, 'associationState': row.get('associationState', 'resolved'),
                               'reason': row.get('reason'), 'alternatives': row.get('alternatives', [])}
    # A transcript follows its recording while the audio or its calendar lesson exists.
    store = CaptureStore(ws)
    alive = {r['id'] for r in discover(ws)} | {e['recordingID'] for e in store.source_events() if e.get('recordingID')}
    linked = {key: items[key]['recording_id'] for key in changes if items[key].get('recording_id') in alive}
    if linked:
        result = assign_recordings(ws, [{**changes[key], 'recordingID': recording} for key, recording in linked.items()])
        if result['status'] == 'DEFERRED':
            return result
        notices += filter(None, [result.get('message')])
        for key, recording in linked.items():
            if recording in result['recordingIDs']:
                changes[key]['lessonNumber'] = registry(store)['recordings'][recording]['lessonNumber']
            else:
                del changes[key]
        items = {x['id']: x for x in scan(ws, persist=True)}
    for key, change in changes.items():
        item, code, number = items[key], change['courseCode'], change['lessonNumber']
        source = Path(item['path'])
        target = _move(source, folder(ws) / 'Trascrizioni' / code / source.name)
        item.update(path=str(target), course_code=code, lecture_id=f'{code}-L{number:02d}' if number is not None else None,
                    association_source='explicit', association_state=change['associationState'],
                    association_reason=change['reason'], association_alternatives=change['alternatives'])
        _references(ws, item)
        if item.get('recording_id') and key not in linked:
            links = registry(store)
            links['recordings'][item['recording_id']] = change
            atomic_json_write(store.directory / 'associations.json', links)
    atomic_json_write(directory(ws) / 'transcripts.json', items)
    for key, change in changes.items():
        if key not in linked:
            rebind(ws, key, change['courseCode'], change['lessonNumber'], deleted=items[key].get('recording_id'))
    shown = {x['id']: x for x in scan(ws)}
    if any((shown[key]['course_code'], shown[key]['lecture_id']) != (items[key]['course_code'], items[key]['lecture_id']) for key in changes):
        raise ValueError('L’associazione non è stata applicata. Apri la lezione e scegli corso e numero da «Modifica lezione».')
    return {'status': 'CONFLICT' if notices else 'ASSIGNED', 'transcriptIDs': list(changes), **({'message': ' '.join(dict.fromkeys(notices))} if notices else {})}


def _is_utf8(content):
    try:
        return b'\0' not in content and not content.startswith(b'\xef\xbb\xbf') and bool(content.decode('utf-8'))
    except UnicodeDecodeError:
        return False


def heard_from(transcript_json):
    """The fingerprint of the audio this text was heard from, kept with the transcription: it outlives the audio."""
    try:
        return json.loads(Path(transcript_json).read_text()).get('audio_sha256') if transcript_json else None
    except (OSError, ValueError):
        return None


def _of_lesson(ws, lecture):
    from .lesson_registry import lecture_key, snapshot
    row = next((row for row in snapshot(ws)['lessons'].values() if not row['hidden'] and lecture_key(row) == lecture), None)
    return row, [item for item in scan(ws) if row and item['id'] in row['transcript_ids']]


def from_audio(ws, lecture, digest):
    """The text of this lesson that was heard from this very audio, and whether the student chose it."""
    row, texts = _of_lesson(ws, lecture)
    text = next((item for item in texts if heard_from(item.get('transcript_json')) == digest), None)
    return text and {**text, 'lesson_id': row['id'], 'chosen': row.get('preferred_transcript') == text['id']}


def occupied(ws, course, lesson, name, *, but=None):
    """What a lesson already has, when something else is given to it: an answer for the student, or None.

    `but` is the fingerprint of the audio that is given: its own text, and notes that come only from it, are not something else.
    """
    from .audio_sources import policy, shown_title
    from .published_lessons import published_lessons
    lecture = f'{course}-L{lesson:02d}'
    known = _of_lesson(ws, lecture)[1]
    texts = [item for item in known if not but or heard_from(item.get('transcript_json')) != but]
    written = lecture in published_lessons(ws)
    if not texts and (known or not written):
        return None
    what = 'ha già i suoi appunti nel Word del corso'
    if texts:
        what = f'ha già una trascrizione, «{shown_title(texts[0]["title"], [texts[0].get("recording_id")], policy(ws)["imports"])}»'
    return {'status': 'CONFLICT', 'code': 'LESSON_HAS_TRANSCRIPT', 'lecture_id': lecture, 'existing': texts, 'in_course_word': written,
            'message': f'La lezione {lesson} {what}. Non ho aggiunto nulla: scegli un altro numero, oppure conferma che vuoi usare «{name}» al suo posto, o come seguito se è un’altra parte della lezione. Quello che c’è resta conservato.'}


def different(texts):
    """These transcripts without those that only repeat the words of an earlier one."""
    from .notes_sources import spoken_words
    from .transcript_text import read_transcript
    kept, seen = [], []
    for item in texts:
        try:
            said = spoken_words(read_transcript(Path(item['path'])))
        except ValueError:  # Empty or damaged: the student has to see it.
            said = None
        if said is None or said not in seen:
            kept.append(item)
            seen.append(said)
    return kept


def join_transcripts(ws, identifier, chosen=None):
    """One text from the parts of a lesson, in the given order or in that of the recordings: the notes use it, the parts stay."""
    from .audio_sources import policy, shown_title
    from .lesson_registry import _idle, lecture_key, save as save_lessons, snapshot
    from .notes_sources import collect, prepare
    from .transcript_text import read_transcript
    row = snapshot(ws)['lessons'].get(identifier)
    if row is None or row['hidden'] or not row['course'] or not row['number']:
        raise ValueError('Per unire le trascrizioni la lezione deve avere un corso e un numero.')
    lecture = lecture_key(row)
    if chosen is None and any(stop['reason'] == 'AMBIGUOUS_TRANSCRIPT' for stop in prepare(ws, [lecture], inspect=True)[0]) and len(row['transcript_ids']) < 2:
        collect(ws, lecture)  # The other part is known only to the notes.
        row = snapshot(ws)['lessons'][identifier]
    texts, heard = {item['id']: item for item in scan(ws) if item['id'] in row['transcript_ids']}, records(ws)
    if chosen is None:  # A text that was joined before is not a part of itself.
        chosen = sorted((key for key, item in texts.items() if not item.get('parts')), key=lambda key: _spoken_at(texts[key], heard))
        if not all(_spoken_at(texts[key], heard)[0] for key in chosen):
            chosen.sort(key=lambda key: _spoken_at(texts[key], heard)[1])
        chosen = [item['id'] for item in different([texts[key] for key in chosen])]
    if len(set(chosen)) < 2 or len(set(chosen)) != len(chosen) or not set(chosen) <= set(texts):
        raise ValueError('Per unirle servono almeno due trascrizioni diverse di questa lezione.')
    _idle(ws, [row], allow_queued=True)
    pages, titles, imports = [], [], policy(ws)['imports']
    for key in chosen:
        item, text = texts[key], read_transcript(Path(texts[key]['path']))
        if item.get('parts') and not pages:  # Another part after a joined text: what the student corrected there stays.
            pages, titles = [text], list(item['parts_titles'])
            continue
        titles.append(shown_title(item['title'], [item.get('recording_id')], imports))
        pages.append(f'Parte {len(titles)}\n\n{text}')
    done = _import_text(ws, f'Lezione {row["number"]} unita.txt', None, '\n\n'.join(pages), row['course'], row['number'], True, True)
    joined, known, value = done['transcript']['id'], index(ws), snapshot(ws)
    known[joined].update(parts={key: file_sha256(Path(texts[key]['path'])) for key in chosen}, parts_titles=titles)
    atomic_json_write(directory(ws) / 'transcripts.json', known)
    value['lessons'][identifier]['preferred_transcript'] = joined
    save_lessons(ws, value)
    return {'status': 'OK', 'transcript': known[joined], 'parts': titles, 'duplicate': done['duplicate'],
            'message': f'Le trascrizioni della lezione {row["number"]} sono unite in quest’ordine: {", ".join(f"«{title}»" for title in titles)}. '
                       'Gli appunti usano il testo unito; quelli di partenza restano nella raccolta.'}


def _spoken_at(item, heard):
    """(when the recording began or '', its name as a person sorts it: 2 before 10)."""
    return (str(heard.get(item.get('recording_id'), {}).get('recorded_at') or ''),
            [(not part.isdigit(), int(part) if part.isdigit() else 0, part.casefold()) for part in re.split(r'(\d+)', item['title'])])


def import_transcript(ws, path, *, course=None, lesson=None, replace=False, prefer=True, name=None, join=False):
    """Copy the text of a file from anywhere into the collection, as the transcript of a lesson.

    The original stays where it is. A lesson that already has another text, or notes, is never
    changed in silence: the answer is CONFLICT, and `replace` is the student's choice of this one,
    `join` of both, the new one as the next part.
    """
    from .transcript_text import read_transcript
    source = Path(path).expanduser()
    text = read_transcript(source)
    if course and course.upper() not in {row['code'] for row in ws.configuration_store().load()['courses']}:
        raise ValueError('Questo corso non c’è più. Scegli un corso dall’elenco, oppure creane uno nuovo.')
    if lesson is not None and (not course or type(lesson) is not int or not 1 <= lesson <= 999):
        raise ValueError('Scegli il corso e un numero di lezione da 1 a 999.')
    if not join or not lesson:
        return _import_text(ws, name or source.name, source, text, course.upper() if course else None, lesson, replace, prefer)
    from .audio_sources import policy
    from .lesson_registry import lesson_texts
    row, texts = _of_lesson(ws, f'{course.upper()}-L{lesson:02d}')
    before = lesson_texts(row, texts, policy(ws))
    if len(before) > 1:
        raise ValueError(f'La lezione {lesson} ha già più trascrizioni: scegli quale usare, oppure uniscile, e poi aggiungi questa.')
    done = _import_text(ws, name or source.name, source, text, course.upper(), lesson, True, False)
    if not before or before[0]['id'] == done['transcript']['id']:
        return done
    row, _ = _of_lesson(ws, done['lecture_id'])
    return {**done, **join_transcripts(ws, row['id'], [before[0]['id'], done['transcript']['id']])}


def _same_text(item, text):
    from .transcript_text import read_transcript
    try:
        return read_transcript(Path(item['path'])) == text
    except ValueError:  # An empty or damaged file of the lesson is not this text, and is no reason to refuse it.
        return False


@locked
def _import_text(ws, name, source, text, course, lesson, replace, prefer):
    from .audio_sources import _copy_stem
    from .course_names import read
    from .lesson_registry import _classify, _idle, _transfer, lecture_key, save as save_lessons, snapshot
    if course and not lesson:  # The number in the name is a hint, good only for a lesson that has nothing yet.
        named = read(Path(name).stem, ws.configuration_store().load(), home=course)
        if named.lesson and named.course == course and (not occupied(ws, course, named.lesson, name)
                                                        or any(_same_text(item, text) for item in _of_lesson(ws, f'{course}-L{named.lesson:02d}')[1])):
            lesson = named.lesson
    lecture = f'{course}-L{lesson:02d}' if lesson else None
    target = next((row for row in snapshot(ws)['lessons'].values() if lecture and not row['hidden'] and lecture_key(row) == lecture), None)
    same = next((item for item in scan(ws, persist=True) if target and item['id'] in target['transcript_ids'] and _same_text(item, text)), None)
    taken = occupied(ws, course, lesson, name) if lecture and same is None else None
    if taken and not replace:
        return taken
    if target:
        _idle(ws, [target], allow_queued=True)
    if same is None:
        copy = unique(folder(ws) / 'Trascrizioni' / (course or 'Dubbi') / (_copy_stem(name) + '.txt'))
        copy.parent.mkdir(parents=True, exist_ok=True)
        content = source.read_bytes() if source else b''
        with copy.open('xb') as handle:
            handle.write(content if source and source.suffix.casefold() == '.txt' and _is_utf8(content) else (text + '\n').encode())
        identifier = next(item['id'] for item in scan(ws, persist=True) if item['path'] == str(copy))
        # Said before any lesson is looked for: by its name alone the file would enter another one.
        known = index(ws)
        known[identifier].update(lecture_id=lecture, association_source='explicit')
        atomic_json_write(directory(ws) / 'transcripts.json', known)
    else:
        identifier = same['id']
    value = snapshot(ws)
    current = next(row for row in value['lessons'].values() if identifier in row['transcript_ids'])
    if lecture:
        target = value['lessons'].get(target['id']) if target else None
        if target is None:
            target = current
            _classify(ws, target, course, lesson)
        elif target is not current:
            _transfer(ws, value, [current], target, set(), {identifier})
        # The student has just said which text is the right one for this number.
        if prefer and taken:
            target['preferred_transcript'] = identifier
        target.update(revision_required=False)
        target.pop('review_original', None)
        target.pop('review_course', None)
    save_lessons(ws, value)
    item = next(item for item in scan(ws, persist=True) if item['id'] == identifier)
    where = f'nella lezione {lesson}' if lecture else 'nella raccolta, tra i file da associare a una lezione'
    return {'status': 'OK', 'transcript': item, 'lecture_id': lecture, 'duplicate': same is not None,
            'message': f'«{name}» era già {where}.' if same else f'«{name}» è {where}. L’originale resta dov’era.'}
