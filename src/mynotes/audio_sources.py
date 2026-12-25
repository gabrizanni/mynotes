"""Durable source choices and transactional imports, independent of scan metadata."""
from __future__ import annotations

from collections import defaultdict
import hashlib
import json
import os
from pathlib import Path
import re
import uuid

from .utils import atomic_json_write, give_name
from .asr_outcome import DAMAGED
from .recording_library import locked


def policy(ws):
    path = ws.state_dir / 'recording-library/audio-sources.json'
    if not path.exists():
        return {'schemaVersion': 1, 'preferred': {}, 'excluded': [], 'imports': {}}
    value = json.loads(path.read_text())
    if value.get('schemaVersion') != 1:
        raise ValueError('Gli audio sono stati importati con una versione più nuova di MyNotes: aggiornalo, poi riprova.')
    return value


def save_policy(ws, value):
    atomic_json_write(ws.state_dir / 'recording-library/audio-sources.json', value)


def _copy_stem(name):
    return Path(name).stem.strip('. ').encode('utf-8')[:140].decode('utf-8', errors='ignore') or 'Audio'


def shown_title(title, recording_ids, imports):
    """The original file name, when `title` is exactly the name an import gave to its copy.

    Copies are called `<original>--<12 hex digits>` to avoid collisions; that code is not for the
    user. For display and for new lessons only: saved titles are never rewritten.
    """
    for identifier in recording_ids:
        name = imports.get(identifier, {}).get('original_name')
        if name and re.fullmatch(re.escape(_copy_stem(name)) + '--[0-9a-f]{12}', title):
            return Path(name).stem.strip() or title
    return title


def project(ws, items):
    """Read-only: never hash, hydrate, rename or persist during UI polling."""
    from .capture import CaptureStore
    from .lesson_registry import project_audio, removed_events, same_recording_day
    value, removed = policy(ws), removed_events(ws)
    events = CaptureStore(ws).source_events()
    by_lesson = defaultdict(list)
    by_event = {e['id']: e for e in events}
    for event in CaptureStore(ws).schedule()['events']:
        if event.get('courseCode') and event.get('lessonNumber'):
            by_lesson[f"{event['courseCode']}-L{event['lessonNumber']:02d}"].append(event)
    groups = defaultdict(list)
    for item in items:
        binding = value.get('bindings', {}).get(item['id'])
        if binding is not None:
            item.update({'association_source': 'explicit', 'association_state': 'resolved' if binding.get('course_code') else 'unresolved',
                         'association_conflict': None, **binding})
        imported = value['imports'].get(item['id'], {})
        if imported:
            for key in ('duration', 'origin', 'original_name', 'imported_from', 'recorded_at'):
                if key in imported: item[key] = imported[key]
            # A later explicit association always outranks import-time suggestions.
            if imported.get('event_id') and item.get('association_source') != 'explicit':
                event = by_event.get(imported['event_id'])
                if event:
                    item.update(event_id=event['id'], course_code=event.get('courseCode'),
                                lecture_id=f"{event['courseCode']}-L{event['lessonNumber']:02d}" if event.get('courseCode') and event.get('lessonNumber') else None,
                                timezone=event['timezone'])
        item.setdefault('original_name', Path(item['path']).name)
        item.setdefault('origin', 'MyNotes' if item.get('capture_status') else 'File esterno')
        matches = by_lesson.get(item.get('lecture_id'), [])
        matches = [event for event in matches if event['id'] not in removed] or matches  # Made again after it was removed.
        event_id = item.get('event_id')
        explicit = item.get('association_source') in {'explicit', 'calendar', 'capture'}
        if not event_id and len(matches) == 1:
            event = matches[0]
            if explicit or same_recording_day(item.get('recorded_at'), event['startsAt'], event.get('timezone')):
                event_id = event['id']
        if not event_id and matches:
            item['association_conflict'] = 'Verifica il giorno di registrazione e scegli la lezione.'
            item['lecture_id'] = None
        key = 'event:' + event_id if event_id else ('lesson:' + item['lecture_id'] if item.get('lecture_id') and len(matches) < 2 else 'audio:' + item['id'])
        item['lesson_key'] = key
        item['source_excluded'] = item['id'] in value['excluded']
    project_audio(ws, items)
    for item in items:
        groups[item['lesson_key']].append(item)
    for key, group in groups.items():
        candidates = [i for i in group if not i['source_excluded']]
        preferred = value['preferred'].get(key) or next((value['preferred'].get(i.get('legacy_lesson_key')) for i in group if value['preferred'].get(i.get('legacy_lesson_key'))), None)
        chosen = None if key in value.get('require_choice', []) else (preferred if preferred else candidates[0]['id'] if len(candidates) == 1 else None)
        confirmed = value.get('preferred_members', {}).get(key)
        if confirmed is not None and {item['id'] for item in group} - set(confirmed):
            chosen = None
        if len(candidates) == 1 < len(group):  # The student left the others out: this one is the choice.
            chosen = candidates[0]['id']
        available_ids = {i['id'] for i in candidates}
        needs_choice = bool(candidates and (chosen is None or chosen not in available_ids))
        for item in group:
            item.update(source_selected=item['id'] == chosen and not item['source_excluded'], source_selection_required=needs_choice,
                        source_count=len(group))
            if needs_choice and not item['source_excluded']:
                # They may be the two halves of the lesson: both can be transcribed, and the notes never use one in silence.
                item.setdefault('warnings', []).append({'code': 'SOURCE_SELECTION', 'message': 'Questa lezione ha più audio. Se sono parti della stessa '
                                                        'lezione trascrivili tutti e poi unisci i testi, altrimenti scegli quale usare.'})
            elif not item['source_selected']:
                reason = ('Audio escluso dalla trascrizione.' if item['source_excluded'] else
                          'Audio alternativo: viene utilizzata un’altra sorgente.')
                item['can_transcribe'] = False
                item.setdefault('blocking_reasons', []).append({'code': 'SOURCE_SELECTION', 'message': reason})
                item['actions'] = [a for a in item.get('actions', []) if a not in {'enqueue', 'retry', 'restart', 'recover'}]
    return items


def _items(ws):
    from .recording_library import discover, records
    known = records(ws)
    known.update({i['id']: i for i in discover(ws)})
    return project(ws, list(known.values()))


def _idle(ws, identifiers):
    from .transcription_queue import status, asr_directory, _alive
    from .recording_library import records
    for item in records(ws).values():
        if item['id'] not in identifiers: continue
        checkpoint = asr_directory(ws, item) / 'status.json'
        if checkpoint.exists():
            state = json.loads(checkpoint.read_text())
            if state.get('status') in {'RUNNING', 'CANCELLING'} and _alive(state.get('pid'), ws):
                raise ValueError('L’audio di questa lezione è in trascrizione: per spostarlo, rinominarlo o toglierlo aspetta che finisca, '
                                 'oppure interrompi la trascrizione. Titolo, corso e numero si possono cambiare anche adesso.')
    if any(j['recording_id'] in identifiers and j['status'] in {'QUEUED', 'RUNNING', 'CANCELLING'} for j in status(ws)['jobs']):
        raise ValueError('L’audio di questa lezione è in coda per la trascrizione: per spostarlo, rinominarlo o toglierlo '
                         'toglilo prima dalla coda. Titolo, corso e numero si possono cambiare anche adesso.')


@locked
def choose(ws, identifier, action):
    from .recording_library import allowed, sync
    sync(ws)
    items = _items(ws)
    item = next((i for i in items if i['id'] == identifier), None)
    if not item: raise ValueError('Questo audio non è più nella raccolta: aggiorna la pagina. Se il file ce l’hai ancora, aggiungilo di nuovo.')
    related = {i['id'] for i in items if i['lesson_key'] == item['lesson_key']}
    _idle(ws, related)
    value = policy(ws)
    was_excluded = identifier in value['excluded']
    if action == 'prefer-audio':
        if not Path(item['path']).is_file(): raise ValueError('Ripristina o importa l’audio prima di selezionarlo')
        value['preferred'][item['lesson_key']] = identifier
        value.setdefault('preferred_members', {})[item['lesson_key']] = sorted(related)
        value['require_choice'] = [k for k in value.get('require_choice', []) if k != item['lesson_key']]
        value['excluded'] = [i for i in value['excluded'] if i != identifier]
    elif action in {'exclude-audio', 'prepare-trash'}:
        if identifier not in value['excluded']: value['excluded'].append(identifier)
    elif action == 'restore-audio':
        value['excluded'] = [i for i in value['excluded'] if i != identifier]
        # It counts again: a choice made without it is over, and nothing of the lesson is left out in silence.
        for key in {item['lesson_key'], item.get('legacy_lesson_key')}:
            if value['preferred'].get(key) != identifier: value['preferred'].pop(key, None)
    else: raise ValueError('Questa azione non si può fare adesso: aggiorna la pagina e riprova. Non ho cambiato nulla.')
    if action == 'prepare-trash':
        path = Path(item['path'])
        if not path.is_file() or path.is_symlink() or not allowed(ws, path):
            raise ValueError('Questo audio non è tra quelli copiati in MyNotes: importalo, poi riprova.')
    save_policy(ws, value)
    return {'status': 'OK', 'recording_id': identifier, 'path': item['path'], 'was_excluded': was_excluded}


def untouched_copy(imports, identifier, stat):
    """A copy made by an import and not written since: it was complete when it got its name, whatever its date."""
    return imports.get(identifier, {}).get('copy') == [stat.st_mtime_ns, stat.st_size]


def beside_a_text(ws, results):
    """The numbers of the lessons that had a text already: a new audio waits there until the student transcribes it, then they choose or join."""
    from .lesson_registry import load
    new = {item['recording_id'] for item in results if not item['duplicate']}
    return sorted({row['number'] for row in load(ws)['lessons'].values() if row['number'] and row['transcript_ids'] and new & set(row['recording_ids'])})


def recognised(results, places=(), texts=()):
    """What an import did, in one sentence for the user. `places` are the lessons that already have the audio given again."""
    count, known = len(results), sum(item['duplicate'] for item in results)
    message = '1 audio riconosciuto nella raccolta.' if count == 1 else f'{count} audio riconosciuti nella raccolta.'
    if known:
        message += (' Era già presente: non è stato copiato di nuovo.' if count == 1 else
                    ' Uno era già presente e non è stato copiato di nuovo.' if known == 1 else
                    f' {known} erano già presenti e non sono stati copiati di nuovo.')
    if places:
        message += f' {"È" if known == 1 else "Sono"} in: {", ".join(places)}. Per usare un audio in un’altra lezione, apri quella dov’è ora e spostalo.'
    if texts:
        message += (f' La lezione {texts[0]} ha già un testo' if len(texts) == 1 else f' Le lezioni {", ".join(map(str, texts))} hanno già un testo')
        message += ': trascrivi il nuovo audio, poi scegli quale testo usare o uniscili.'
    return message


def elsewhere(ws, again):
    """The lessons that already have an audio given for another one: `again` has (recording, course asked, number asked)."""
    asked = {identifier: f'{course}-L{lesson:02d}' for identifier, course, lesson in again if course and lesson}
    found = {item['lecture_id'] for item in (_items(ws) if asked else ()) if item['id'] in asked and item.get('lecture_id') not in {None, asked[item['id']]}}
    return [f'lezione {int(number)} di {code}' for code, number in (lecture.rsplit('-L', 1) for lecture in sorted(found))]


def _picked(ws, source):
    """A file the user chose, after the checks that need no waiting."""
    from .path_links import is_link
    from .recording_library import local_audio
    path = Path(source).expanduser()
    if is_link(path): raise ValueError('Scegli un file audio locale, non un collegamento')
    if path.is_dir(): raise ValueError('Scegli un file audio, non una cartella')
    if not path.is_file():
        raise ValueError(f'File audio non trovato: {path.name}. ' + (
            'Controlla che non sia stato spostato o eliminato.' if path.is_absolute() else 'Indica il percorso completo del file.'))
    if path.suffix.casefold() not in ws.configuration_store().load()['ingestion']['audio_extensions']:
        raise ValueError(f'Formato audio non supportato: «{path.name}». Convertilo in M4A, MP3 o WAV, poi aggiungi quello.')
    if not local_audio(path): raise ValueError(f'Scarica il file dal cloud, poi aggiungilo di nuovo: «{path.name}» non è ancora su questo computer.')
    return path


def playable(ws, source):
    """A WAV of a recording, for a computer whose player does not know its format, as the AppImage with AAC. Only the last one is kept."""
    from .asr import normalize_audio
    path = _picked(ws, source)
    now = path.stat()
    folder = ws.state_dir / 'listening'
    copy = folder / f"{hashlib.sha256(f'{path.resolve()}|{now.st_mtime_ns}|{now.st_size}'.encode()).hexdigest()[:16]}.wav"
    if not copy.is_file():
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        writing = folder / f'{uuid.uuid4().hex}.wav'
        try:
            normalize_audio(path, writing)
            os.replace(writing, copy)
        except FileNotFoundError:
            if not copy.is_file(): raise  # Asked for twice at once: the other one is ready.
        finally:
            writing.unlink(missing_ok=True)
    for other in folder.iterdir():
        if other != copy: other.unlink(missing_ok=True)
    return copy


def settled(ws, sources):
    """The chosen files as they are once nobody writes them: one wait for all, before the library is locked."""
    from .ingestion import settle
    paths = [_picked(ws, source) for source in sources]
    try:
        return settle(paths, ws.configuration_store().load()['ingestion']['stable_seconds'])
    except FileNotFoundError as error:
        raise ValueError(f'File audio non trovato: {Path(error.filename).name}. Controlla che non sia stato spostato o eliminato.') from error


def _cut_short(container, stream, av):
    """True when an m4a says at the start how long it is, and its last seconds are not in the file. Reads only those seconds."""
    if 'mp4' not in container.format.name or not stream.duration:
        return False
    try:
        container.seek(max(0, stream.duration - int(10 / stream.time_base)), stream=stream)
        last = max((packet.pts for packet in container.demux(stream) if packet.size and packet.pts is not None), default=None)
        return last is None or (stream.duration - last) * stream.time_base > 1.5
    except av.error.FFmpegError:
        return True


def inspect_audio(ws, source, ready=None):
    from .ingestion import file_state
    path = _picked(ws, source)
    ready = settled(ws, [source]) if ready is None else ready
    if file_state(path) != ready[path]:
        raise ValueError(f'Il file è ancora in copia: {path.name} è cambiato durante la verifica. Aspetta che finisca e riprova.')
    import av
    try:
        with av.open(str(path)) as container:
            if not container.streams.audio: raise ValueError('Il file non contiene una traccia audio')
            stream = container.streams.audio[0]
            duration = float(container.duration / av.time_base) if container.duration else float(stream.duration * stream.time_base) if stream.duration else None
            recorded_at = container.metadata.get('creation_time')
            if recorded_at:
                from datetime import datetime
                try:
                    parsed = datetime.fromisoformat(recorded_at)
                    recorded_at = parsed.isoformat() if parsed.tzinfo is not None else None
                except ValueError:
                    recorded_at = None
            if duration and _cut_short(container, stream, av):
                raise ValueError(f'{path.name}: {DAMAGED}')
    except (av.error.FFmpegError, OSError) as exc:
        raise ValueError(f'{path.name}: {DAMAGED}') from exc
    stat = path.stat()
    return {'path': str(path.resolve()), 'name': path.name, 'duration': duration, 'recorded_at': recorded_at, 'size': stat.st_size,
            'mtime_ns': stat.st_mtime_ns, 'device': stat.st_dev, 'inode': stat.st_ino}


def import_audio(ws, paths, *, event_id=None, course=None, lesson=None, ready=None):
    if not isinstance(paths, list) or not paths or len(paths) > 100: raise ValueError('Scegli da 1 a 100 file audio')
    return _import_audio(ws, paths, settled(ws, paths) if ready is None else ready, event_id, course, lesson)


@locked
def _import_audio(ws, paths, ready, event_id, course, lesson):
    from .capture import CaptureStore
    from .recording_library import folder, discover, sync, temporary_copy, tidy
    from .utils import file_sha256
    store = CaptureStore(ws)
    if event_id and not any(e['id'] == event_id for e in store.source_events()): raise ValueError('Questa lezione non c’è più: aggiorna la pagina e scegline un’altra.')
    codes = {c['code'] for c in ws.configuration_store().load()['courses']}
    if course and (course not in codes or lesson is not None and (type(lesson) is not int or not 1 <= lesson <= 999)):
        raise ValueError('Scegli il corso e un numero di lezione da 1 a 999.')
    inputs = [inspect_audio(ws, p, ready) for p in paths]
    destination = folder(ws); destination.mkdir(parents=True, exist_ok=True)
    tidy(ws)
    value = policy(ws); existing = discover(ws); results = []
    hashes = {}
    # Hash only during an explicit import. Never trust an old hash after a file changes.
    candidate_sizes = {item['size'] for item in inputs}
    for item in existing:
        p = Path(item['path'])
        if item['audio_available'] and p.stat().st_size in candidate_sizes:
            hashes.setdefault(file_sha256(p), item)
    for source in inputs:
        path = Path(source['path'])
        before = path.stat()
        if (before.st_size, before.st_mtime_ns, before.st_ino, before.st_dev) != (source['size'], source['mtime_ns'], source['inode'], source['device']):
            raise ValueError('L’audio è cambiato durante la verifica. Riprova.')
        out = temporary_copy(destination, 'import')
        temporary = Path(out.name); published = None
        try:
            digest = hashlib.sha256()
            with out, path.open('rb') as original:
                for block in iter(lambda: original.read(1024 * 1024), b''):
                    digest.update(block); out.write(block)
                out.flush(); os.fsync(out.fileno())
            after = path.stat()
            if (after.st_size, after.st_mtime_ns, after.st_ino, after.st_dev) != (before.st_size, before.st_mtime_ns, before.st_ino, before.st_dev):
                raise ValueError('L’audio è cambiato durante la copia. L’originale è conservato.')
            os.utime(temporary, ns=(before.st_atime_ns, before.st_mtime_ns))
            sha = digest.hexdigest()
            if sha in hashes:
                item = hashes[sha]
                results.append({'recording_id': item['id'], 'duplicate': True, 'name': source['name']})
                # A duplicate never silently changes its existing association.
                continue
            published = destination / (_copy_stem(source['name']) + '--' + uuid.uuid4().hex[:12] + path.suffix.casefold())
            # The name appears only when the copy is complete, and never replaces another audio.
            give_name(temporary, published)
            identifier = hashlib.sha256(str(published.resolve()).encode()).hexdigest()[:32]
            copied = published.stat()
            metadata = {'copy': [copied.st_mtime_ns, copied.st_size], 'duration': source['duration'], 'origin': 'Importato', 'original_name': source['name'], 'imported_from': str(path), 'recorded_at': source['recorded_at']}
            if event_id: metadata['event_id'] = event_id
            value['imports'][identifier] = metadata
            if not event_id:
                value.setdefault('bindings', {})[identifier] = {'event_id': None, 'course_code': course, 'lecture_id': f'{course}-L{lesson:02d}' if course and lesson else None}
            save_policy(ws, value)
            if course:
                associate(ws, identifier, course=course, lesson=lesson)
                value = policy(ws)
            sync(ws)
            item = next(i for i in discover(ws) if i['id'] == identifier)
            hashes[sha] = item
            from .lesson_registry import snapshot, save as save_lessons
            registry = snapshot(ws)
            row = next(r for r in registry['lessons'].values() if identifier in r['recording_ids'])
            row['not_recorded'] = False
            if len(row['recording_ids']) > 1:
                choices = policy(ws)
                choices.setdefault('require_choice', []).append(row['id'])
                save_policy(ws, choices)
            save_lessons(ws, registry)
            value = policy(ws)
            results.append({'recording_id': identifier, 'duplicate': False, 'name': source['name']})
        except BaseException:
            # Once published, retain the complete copy even if metadata/sync fails.
            # It remains discoverable as an unassigned audio on the next scan.
            raise
        finally:
            temporary.unlink(missing_ok=True)
    duplicates = sum(item['duplicate'] for item in results)
    notes = [{'message': 'Un file era già presente: è stato riconosciuto senza creare copie o cambiare le associazioni.' if duplicates == 1 else
              f'{duplicates} file già presenti: sono stati riconosciuti senza creare copie o cambiare le associazioni.'}] if duplicates else []
    message = recognised(results, elsewhere(ws, [(item['recording_id'], course, lesson) for item in results if item['duplicate']]), beside_a_text(ws, results))
    return {'status': 'OK', 'imported': results, 'message': message, 'notices': notes}


@locked
def associate(ws, identifier, *, event_id=None, course=None, lesson=None):
    """Associate independent sources without claiming exclusive lesson ownership."""
    from .recording_library import sync
    from .capture import CaptureStore
    sync(ws)
    items = _items(ws)
    item = next((i for i in items if i['id'] == identifier), None)
    if not item: raise ValueError('Questo audio non è più nella raccolta: aggiorna la pagina. Se il file ce l’hai ancora, aggiungilo di nuovo.')
    events = CaptureStore(ws).source_events()
    if event_id:
        event = next((e for e in events if e['id'] == event_id), None)
        if not event: raise ValueError('Questa lezione non c’è più: aggiorna la pagina e scegline un’altra.')
        course, lesson = event.get('courseCode'), event.get('lessonNumber')
    codes = {c['code'] for c in ws.configuration_store().load()['courses']}
    if course is not None and course not in codes: raise ValueError('Scegli un corso configurato')
    if lesson is not None and (not course or type(lesson) is not int or not 1 <= lesson <= 999): raise ValueError('Il numero della lezione deve essere da 1 a 999.')
    lecture_id = f'{course}-L{lesson:02d}' if course and lesson is not None else None
    if not item.get('storage_recording_id') and item.get('lecture_id') != lecture_id:
        raise ValueError('Questa registrazione è di una versione precedente di MyNotes e resta nella sua lezione. Per usarla in un’altra, importa di nuovo il file.')
    from .lesson_registry import _idle as idle_lessons, lecture_key, snapshot
    idle_lessons(ws, [row for row in snapshot(ws)['lessons'].values() if identifier in row['recording_ids']
                      or event_id and event_id in row['event_ids'] or lecture_id and lecture_key(row) == lecture_id])
    bind(ws, identifier, course, lesson, event_id)
    sync(ws)
    return {'status': 'OK', 'message': 'Associazione salvata. Scegli la sorgente da trascrivere se la lezione ha più audio.'}


def bind(ws, identifier, course, lesson, event_id=None, **details):
    """Save an explicit association where the library and the lessons read it."""
    from .lesson_registry import rebind
    value = policy(ws)
    lecture_id = f'{course}-L{lesson:02d}' if course and lesson is not None else None
    value.setdefault('bindings', {})[identifier] = {'event_id': event_id, 'course_code': course, 'lecture_id': lecture_id, **details}
    save_policy(ws, value)
    rebind(ws, identifier, course, lesson, event_id)
