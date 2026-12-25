"""What each lesson is written from today: its transcript, slides and notebook, compared with those of its notes.

The plan only looks, a run also reads. Both ask here, so what the plan says is what the run does.
"""
from __future__ import annotations

from contextlib import suppress
import hashlib
import json
from pathlib import Path
import re
import tempfile
import unicodedata

from .extraction import fingerprint
from .refusals import said
from .utils import atomic_json_write, file_sha256, read_state

STOPS = {
    'MISSING_TRANSCRIPT': 'La lezione {number} non ha ancora una trascrizione. Trascrivi il suo audio, oppure aggiungi il testo che hai già.',
    'AMBIGUOUS_TRANSCRIPT': 'La lezione {number} ha più trascrizioni: {names}. Apri la lezione e scegli quale usare per gli appunti, oppure uniscile se sono parti della stessa lezione.',
    'SEVERAL_RECORDINGS': 'La lezione {number} ha più audio e nessuna trascrizione: {names}. Se sono parti della stessa lezione trascrivili tutti e poi unisci i testi, altrimenti scegli quale usare e trascrivi quello.',
    'UNBOUND_CACHED_TRANSCRIPT': 'La trascrizione della lezione {number} non corrisponde più al suo audio. Trascrivi di nuovo l’audio, oppure aggiungi il testo che hai già.',
}

PART_WARNINGS = {'part_left_out', 'part_corrected', 'file_missing', 'file_unreadable', 'same_lecture'}  # About the lesson as it is now, never remembered from an earlier job.


def _recording_transcript(workspace, lecture):
    """The text of a recording stays beside it; the TXT in the collection is a copy that may be missing."""
    from .capture import CaptureError
    from .capture_associations import linked_recording, validated_transcript
    try:
        recording = linked_recording(workspace, lecture)
        return bool(recording and recording.get('storage_recording_id') and validated_transcript(workspace, recording))
    except (CaptureError, OSError):
        return False


def discovered(workspace, lecture, configuration=None, absent=None):
    """(materials, notebook) that the course folders have now for this lesson."""
    from .lesson_registry import source_number
    from .sourcepack import course_for, slides_of
    from .workflow import parse_lecture_id
    code, number = parse_lecture_id(lecture)
    return slides_of(workspace, course_for(configuration or workspace.configuration_store().load(), code), source_number(workspace, code, number), absent)


def _same_notes(workspace, path, lecture, prior):
    """True when the notebook says about this lesson what it said then."""
    from .extraction import split_directives
    notes, directives = split_directives(_read(workspace, path, lesson_number=int(lecture.rsplit('-L', 1)[1])))
    return ([chunk['content'] for chunk in notes], directives) == (
        [row['content'] for row in prior['evidence'] if row.get('kind') == 'personal_note'], prior.get('directives', []))


def spoken_words(text):
    return re.findall(r'\w+|[^\w\s]', unicodedata.normalize('NFKC', text).casefold().translate({0xAD: None, 0xFFFE: None, 0xFEFF: None}))


def _pages(rows):
    """The words of each page, in any order: a deck exported again, with its pages moved or a word broken by a hyphen elsewhere, says the same."""
    pages = {}
    for row in rows:
        pages.setdefault(row.get('page'), []).extend(spoken_words(re.sub(r'(?<=\w)[-\u2010\u2011]\s*(?=\w)', '', row['content'])))
    return sorted(map(sorted, pages.values()))


def _said(prior, used):
    """The words this lesson was read from. Those of a recording are written as in its TXT, with times and speakers."""
    if used.suffix == '.json' and used.is_file():
        from .asr import write_transcript_text
        with tempfile.TemporaryDirectory() as directory:
            write_transcript_text(copy := Path(directory) / 'text.txt', json.loads(used.read_text(encoding='utf-8')))
            return spoken_words(copy.read_text(encoding='utf-8'))
    return spoken_words(' '.join(row['text'] for row in prior['evidence'] if row.get('kind') == 'transcript'))


def _read(workspace, path, **options):
    from .extraction import NeedsConverter, UnreadableSource
    from .sourcepack import _extract_prepared_source
    chunks, _, descriptor = _extract_prepared_source(workspace, path, **options)
    if descriptor.get('unreadable'):
        raise (NeedsConverter if descriptor['unreadable'] == 'old_format' else UnreadableSource)(path.name)
    return chunks


def _same_slides(workspace, path, before, prior):
    """'same', 'changed', or 'unsure' for pages without words: what is in a picture cannot be compared."""
    then = _pages(row for row in prior['evidence'] if row.get('source_file') == str(before))
    now = _pages(_read(workspace, path))
    return 'changed' if now != then else 'unsure' if [] in now else 'same'


class _Pack(dict):
    """What a lesson was read from. Only the names of its files are at hand; its words are read if something asks for them."""

    def __init__(self, path, header):
        super().__init__(header)
        self.path = path

    def __missing__(self, key):
        self.update(json.loads(self.path.read_text(encoding='utf-8')))
        return dict.__getitem__(self, key)


def _known(workspace, lecture, **more):
    """What was already found about the files of a lesson: `more` is added to it."""
    path = workspace.runs_dir / lecture / 'compared.json'
    try:
        known = json.loads(path.read_text())
    except (OSError, ValueError):
        known = {}
    if more:
        known.update(more)
        try:
            atomic_json_write(path, known)
        except OSError:
            pass  # It is found again next time.
    return known


def files_read(pack):
    """The files that a lesson was read from. None when its pack does not list them, because it is very old or damaged:
    nothing can be compared with it, and it is no proof that something changed."""
    rows = pack.get('sources') if isinstance(pack, dict) else None
    listed = isinstance(rows, list) and all(isinstance(row, dict) and isinstance(row.get('path'), str) and row.get('sha256') for row in rows)
    return rows if listed else None


def _prior(workspace, lecture, keep=True):
    """What the lesson was read from the last time; None when it never was, or when that is not known any more: it is read again, for free."""
    path = workspace.runs_dir / lecture / 'source_pack.json'
    if not path.is_file():
        return None
    now = _stat(path)
    header = _known(workspace, lecture).get('pack', {})
    if header.get('of') != now:
        if files_read(pack := read_state(path)) is None:
            return None
        header = {'of': now, **{key: pack.get(key) for key in ('sources', 'availability', 'lesson_sources_revision')}}
        if keep:
            _known(workspace, lecture, pack=header)
    if files_read(header) is None or not isinstance(header['availability'], dict):
        return None
    return _Pack(path, {key: value for key, value in header.items() if key != 'of'})


def _stat(path):
    return [path.stat().st_mtime_ns, path.stat().st_size]


def _compared(workspace, lecture, then, now, look, saved=False):
    """What `look` finds between two versions of a file, kept for these two: a plan never reads the same slides twice.

    `saved` asks only for what was found before, and answers 'unchecked' otherwise.
    """
    known = _known(workspace, lecture)
    if f'{then}-{now}' in known:
        return known[f'{then}-{now}']
    if saved:
        return 'unchecked'
    from .extraction import NeedsConverter, UnreadableSource
    try:
        found = look()
    except Exception as error:  # Still being copied, or a reader that is not there now: the next look may go well.
        if not isinstance(error, UnreadableSource) or isinstance(error, NeedsConverter):
            return 'unreadable'
        found = 'unreadable'
    return _known(workspace, lecture, **{f'{then}-{now}': found})[f'{then}-{now}']


def _change(path, change, name=None, **more):
    return {'path': str(path), 'name': name or path.name, 'change': change, **more}


def _files(workspace, lecture, prior, saved=False, configuration=None):
    """(materials, notebook, what is new, changed or gone, what cannot be compared) for a lesson that was read already.

    A file that was renamed, saved again or marked by the student is the same file: its words count. The programme, and
    the pages of a notebook about other lessons, change nothing here. A doubt is not a change: nobody pays for a doubt.
    With `saved` no file is opened: one that was not compared yet is a doubt too.
    """
    from .sourcepack import SourcePackError
    try:
        found, notebook = discovered(workspace, lecture, configuration)
    except (SourcePackError, OSError):
        found, notebook = [], None  # Reading the lesson again says what is wrong.
    before = [(Path(row['path']), row['sha256'], row.get('role', 'lecture_material')) for row in prior['sources']]
    seen = _known(workspace, lecture).get('files', {})
    looked = dict(seen)
    def digest(path):
        """The fingerprint of a file, or None when it is not known and nothing may be opened."""
        now = _stat(path)
        if saved:
            row = next((row for row in prior['sources'] if row['path'] == str(path)), {})
            return row['sha256'] if [row.get('modified_ns'), row.get('size')] == now else seen[str(path)][1] if seen.get(str(path), [None])[0] == now else None
        looked[str(path)] = [now, fingerprint(path)]
        return looked[str(path)][1]
    hashes = {sha for path, sha, _ in before if path.is_file()}
    fresh, materials, files, lost, doubts, mine = {}, [], [], [], [], None
    syllabus = {path for path in found if notebook != path and _is_syllabus(configuration or workspace.configuration_store().load(), lecture, path)}
    for path in found:
        if path not in {row[0] for row in before}:
            sha = digest(path)
            if sha is not None and sha not in hashes: fresh[sha] = path
            elif sha is None and path not in syllabus: doubts.append(_change(path, 'unchecked'))
    def verdict(path, sha, then, digest):
        return _compared(workspace, lecture, digest, sha, lambda: _same_slides(workspace, path, then, prior), saved)
    for path, sha, role in before:
        if role in {'lecture_material', 'syllabus'}:
            if path.is_file():
                materials.append(path)
                if role == 'lecture_material' and (now := digest(path)) != sha:
                    found_out = verdict(path, now, path, sha) if now else 'unchecked'
                    if found_out == 'changed': files.append(_change(path, 'changed'))
                    elif found_out != 'same': doubts.append(_change(path, found_out))
            elif sha in fresh:
                materials.append(fresh.pop(sha))
            else:
                lost.append((path, sha))
        elif role == 'personal_notes':
            mine = path
    for now, path in list(fresh.items()):  # Saved with another name, or a copy with the student's marks beside the original.
        for then, sha in [*lost, *((p, h) for p, h, role in before if role == 'lecture_material' and p.is_file())]:
            found_out = verdict(path, now, then, sha)
            if found_out in {'same', 'unsure', 'unchecked'}:
                del fresh[now]
                if found_out != 'same': doubts.append(_change(path, found_out))
                if found_out != 'same' or (then, sha) in lost: materials.append(path)
                lost = [row for row in lost if row != (then, sha)]
                break
    lost = [_change(path, 'gone') for path, _ in lost]
    for now, path in fresh.items():
        materials.append(path)
        if path not in syllabus and _compared(workspace, lecture, '', now, lambda: bool(_read(workspace, path)) or 'same', saved) == 'unreadable':
            doubts.append(_change(path, 'unreadable'))  # It adds nothing to the notes: nobody pays for it.
        elif path not in syllabus:
            files.append(_change(path, 'new'))
    kept = mine if mine and mine.is_file() else notebook
    if kept:
        then, now = next((sha for path, sha, _ in before if path == mine), ''), digest(kept)
        if now != then:
            same = _compared(workspace, lecture, then, now, lambda: _same_notes(workspace, kept, lecture, prior), saved)
            if same is False: files.append(_change(kept, 'changed' if mine == kept else 'new'))
            elif same is not True: doubts.append(_change(kept, same))
    elif mine:
        lost.append(_change(mine, 'gone'))
    if looked != seen:
        _known(workspace, lecture, files=looked)
    return materials, kept, files, lost, doubts


def _is_syllabus(configuration, lecture, path):
    from .sourcepack import course_for
    value = course_for(configuration, lecture.rsplit('-L', 1)[0])['folders'].get('syllabus')
    return bool(value) and Path(value) == path


def _outside(pack):
    """(text these notes were read from, its name) as a file that can enter the collection."""
    rows = {source.get('role'): Path(source['path']) for source in reversed(pack['sources'])}
    if text := rows.get('imported_transcript'):
        return (text, text.name) if text.suffix != '.json' else (text.with_suffix('.txt'), 'Trascrizione.txt')
    return pack.path.parent / 'asr/transcript.txt', rows['recording'].stem + '.txt'


def collect(workspace, lecture):
    """Bring in the collection the text of a lesson that was written from elsewhere, beside the others it has; its name."""
    from .transcript_library import import_transcript
    text, name = _outside(_prior(workspace, lecture))
    if text.is_file():
        code, number = lecture.rsplit('-L', 1)
        import_transcript(workspace, text, course=code, lesson=int(number), replace=True, prefer=False, name=name)
    return name


def prepare(workspace, lectures, *, contiguous=False, inspect=False, resuming=False, again=False, saved=False, unsure=None, transcripts=None):
    """Prepare from existing text only. A notes request never implicitly starts ASR.

    Answers the lessons at which the request stops, and {lesson: its new, changed or gone files} for those read before;
    `unsure` receives {lesson: files that may have changed}. With `inspect` no lesson is written. A job that is resumed already has its text: another one that arrived later
    does not change it. `again` reads every file once more, as `regenerate` asks; `saved` opens no slides and no audio, for a list that is read all the time.
    """
    from .audio_sources import policy, shown_title
    from .ingestion import parse_recording_name
    from .lesson_registry import lecture_key, lesson_texts, load as lesson_registry, source_revision
    from .recording_library import folder, records
    from .sourcepack import build_source_pack
    from .transcript_library import heard_from, scan
    configuration, choices = workspace.configuration_store().load(), policy(workspace)
    everything = list(lesson_registry(workspace)['lessons'].values())
    rows = {lecture_key(row): row for row in everything if not row['hidden']}
    removed = {key for row in everything if row['hidden'] for key in row['transcript_ids']}  # A lesson taken away keeps its text.
    recordings, home, away = records(workspace), folder(workspace) / 'Trascrizioni', None
    ours = {item.get('transcript_json') for item in recordings.values()}
    try:
        transcripts = scan(workspace) if transcripts is None else transcripts
    except ValueError as error:  # The collection is away: what was already read still works.
        transcripts, away = [], error
    pending, changed = [], {}
    def stop(lecture, reason, texts=(), names=(), sentence=None):
        names = ', '.join(f'«{name}»' for name in [*names, *(shown_title(Path(row['path']).stem, [row.get('recording_id')], choices['imports']) for row in texts)])
        pending.append({'lecture_id': lecture, 'reason': reason, 'message': STOPS[sentence or reason].format(number=int(lecture.rsplit('-L', 1)[1]), names=names),
                        **({'paths': [row['path'] for row in texts]} if texts else {}), 'provider_invoked': False, 'asr_started': False})
    def same_audio(used, match):
        heard = recordings.get(match.get('recording_id'), {}).get('transcript_json') or match.get('transcript_json')
        return str(used) == heard or used.suffix == '.json' and used.is_file() and heard_from(heard) is not None and heard_from(used) == heard_from(heard)
    def says(lecture, prior, used, path, match=None):
        """True when this file has the words of these notes: another name, place, format or encoding is the same text."""
        digest = file_sha256(path)
        read = [source['sha256'] for source in prior['sources'] if source.get('role') == 'imported_transcript']
        if (digest in read or match and same_audio(used, match) and match.get('export_sha256') in {None, digest}
                or used.is_file() and used != path and file_sha256(used) == digest):
            return True
        from .transcript_text import read_transcript
        then = read[0] if read else file_sha256(used)
        return _compared(workspace, lecture, then, digest, lambda: spoken_words(read_transcript(path)) == _said(prior, used))
    for lecture in lectures:
        if contiguous and pending: break
        prior = _prior(workspace, lecture)
        if away and not prior: raise away
        code, number = lecture.rsplit('-L', 1)
        resumed = bool(resuming and prior) and not now_of(workspace, lecture, prior)  # A text that went to another lesson is not paid for here.
        matches = lesson_texts(rows.get(lecture), [row for row in transcripts if row.get('lecture_id') == lecture or (
            not row.get('lecture_id') and row['id'] not in removed and parse_recording_name(Path(row['path']), configuration) == (code, int(number))
            and row.get('course_code') in {None, code})], choices)
        if resumed:
            matches = []
        if len(matches) > 1:
            stop(lecture, 'AMBIGUOUS_TRANSCRIPT', matches)
            continue
        sources = prior.get('sources', []) if prior else []
        cached = workspace.runs_dir / lecture / 'asr/transcript.json'
        heard_here = [Path(s['path']) for s in sources if s.get('role') == 'recording']
        used = next((Path(s['path']) for s in sources if s.get('role') == 'imported_transcript'), cached if heard_here and cached.is_file() else None)
        given = Path(matches[0]['path']) if matches else used if used and used.suffix != '.json' and used.is_file() else None
        spoken = says(lecture, prior, used, given, matches[0] if matches else None) if prior and used and given else None
        replaced = bool(prior and matches) and spoken in (False, None) and used != given
        decided = bool(matches) and rows.get(lecture, {}).get('preferred_transcript', '') == matches[0].get('id')
        corrected = replaced and used and same_audio(used, matches[0])  # The student edited the TXT of the same recording.
        if replaced and not (decided or corrected) and used and used.is_file() and str(used) not in ours and not used.is_relative_to(home):
            # Notes written from a file outside the collection, and now another text: both are shown, neither is chosen.
            name = _outside(prior)[1] if inspect else collect(workspace, lecture)
            stop(lecture, 'AMBIGUOUS_TRANSCRIPT', matches, [Path(name).stem])
            continue
        materials, notebook, files, lost, doubts = _files(workspace, lecture, prior, saved, configuration) if prior and not resumed else ([], None, [], [], [])
        if spoken == 'unreadable':
            doubts.append(_change(given, spoken))
        if replaced:
            text = Path(matches[0]['path'])
            files.insert(0, _change(text, 'changed' if corrected else 'new', shown_title(text.stem, [matches[0].get('recording_id')], choices['imports']) + text.suffix, role='transcript'))
        # A doubt about a lesson without notes is settled by reading it again, which costs nothing.
        intact = not doubts and all(Path(s['path']).is_file() and (Path(s['path']) in materials or [s.get('modified_ns'), s.get('size')] == _stat(Path(s['path']))
                                                                   or not saved and fingerprint(Path(s['path'])) == s['sha256']) for s in sources)
        if used == given and spoken is False:
            files.insert(0, _change(used, 'changed', role='transcript'))
        # The text went to another lesson, or was deleted: found now, not after paying for the notes.
        relinked = replaced or bool(prior and not matches and not resumed) and (
            prior.get('lesson_sources_revision') != source_revision(workspace, lecture) or now_of(workspace, lecture, prior, transcripts) is not None)
        if files:
            changed[lecture] = files + lost
        elif doubts and unsure is not None:
            unsure[lecture] = doubts
        if prior and not (relinked or files or again) and (intact or lost):
            continue
        if saved or prior and lost and not (relinked or files):
            continue  # A file that was moved: its text and images were already read, and preparing again would lose them.
        transcript = used if used and used != cached and used.is_file() and not relinked else None
        if transcript is None:
            if matches: transcript = Path(matches[0]['path'])
            elif prior and not relinked and used and not used.is_file():
                if files: stop(lecture, 'MISSING_TRANSCRIPT')
                continue
        bound_audio = None
        if transcript is None or transcript.resolve() == cached.resolve():
            # A cached normalized transcript can be reused, without running an
            # engine, only while its original audio identity is still proven.
            # Prefer explicitly selected/user TXT sources above.
            if cached.is_file():
                payload = json.loads(cached.read_text(encoding='utf-8'))
                candidate = heard_here[0] if len(heard_here) == 1 else Path(payload.get('audio_path') or '')
                digest = payload.get('audio_sha256')
                heard = {key for key, item in recordings.items() if item.get('path') == str(candidate) or digest and item.get('audio_sha256') == digest}
                elsewhere = any(heard.intersection(row['recording_ids']) for row in everything) and not heard.intersection(rows.get(lecture, {}).get('recording_ids', []))
                known = {s['sha256'] for s in sources if s.get('role') == 'recording'} or {payload.get('audio_sha256')}
                if elsewhere:  # Heard under this number, but the recording is of another lesson now.
                    pass
                elif (len(heard_here) <= 1 and payload.get('status') == 'COMPLETED' and payload.get('lecture_id') == lecture
                        and payload.get('audio_sha256') in ({file_sha256(candidate)} if candidate.is_file() else known)):
                    transcript, bound_audio = cached, candidate if candidate.is_file() else None
                else:
                    stop(lecture, 'UNBOUND_CACHED_TRANSCRIPT')
                    continue
        if transcript is None and not _recording_transcript(workspace, lecture):
            if prior and intact and not relinked and not files:
                continue  # Nothing to add, and the text would be lost: what was read stays.
            if not prior or relinked or prior['availability'].get('transcript'):
                audio = [recordings[key] for key in rows.get(lecture, {}).get('recording_ids', []) if key in recordings and key not in choices['excluded']]
                stop(lecture, 'MISSING_TRANSCRIPT', names=[shown_title(item.get('title') or Path(item['path']).stem, [item['id']], choices['imports']) for item in audio],
                     sentence='SEVERAL_RECORDINGS' if len(audio) > 1 else None)
                continue
        if inspect:
            continue
        build_source_pack(workspace, lecture, audio=bound_audio, transcript_path=transcript, materials=materials, personal_notes=notebook,
                          web_snapshots=[Path(s['path']) for s in sources if s.get('role') == 'web_snapshot' and Path(s['path']).is_file()])
    return pending, changed


def now_of(workspace, lecture, pack, transcripts=None):
    """The other lesson that has the text of these notes now. Corrected, renamed or deleted, it is still of this one: None."""
    from .lesson_registry import lecture_key, load as lesson_registry
    from .transcript_library import scan
    source = next((row for row in files_read(pack) or [] if row.get('role') == 'imported_transcript'), None)
    if source is None:
        return None
    path = Path(source['path'])
    first = hashlib.sha256(str(path).encode()).hexdigest()[:32]  # The id of a text that was moved after these notes.
    try:
        texts = {row['id'] for row in (scan(workspace) if transcripts is None else transcripts) if row['path'] == str(path) or row['id'] == first or row.get('transcript_json') == str(path)}
    except ValueError:  # The collection is away.
        return None
    owners = [row for row in lesson_registry(workspace)['lessons'].values() if texts.intersection(row['transcript_ids'])
              or path.suffix == '.json' and path.parts[-3] in row['recording_ids']]
    return None if any(lecture_key(row) == lecture and not row['hidden'] for row in owners) else next(iter(owners), None)


def written_for(workspace, lecture, row):
    """True when the notes under this number were prepared after this lesson took it."""
    pack = _prior(workspace, lecture)
    return pack is not None and (pack['lesson_sources_revision'] == row.get('sources_revision')
                                 or any(source.get('role') == 'imported_transcript' for source in pack['sources']) and not now_of(workspace, lecture, pack))


def file_warnings(workspace, lectures):
    """Warnings for the files of these lessons that are not there, or do not open: the notes do without them.

    Notes that were written with a file keep it, wherever it is now: nothing is said about those.
    """
    from .lesson_registry import source_number
    from .sourcepack import SourcePackError, course_for, unread_materials
    from .workflow import parse_lecture_id
    warnings, settings = [], workspace.configuration_store().load()
    for lecture in lectures:
        absent, prior = [], _prior(workspace, lecture, keep=False)
        try:
            discovered(workspace, lecture, settings, absent=absent)
            code, number = parse_lecture_id(lecture)
            other = [path.name for path in unread_materials(course_for(settings, code), source_number(workspace, code, number))]
        except (SourcePackError, OSError):
            continue
        read = [Path(source['path']) for source in (prior or {}).get('sources', [])]
        gone = [path for path in dict.fromkeys(absent) if not any(path == one or path in one.parents for one in read)]
        missing = ', '.join(f'«{path.name}» ({path.parent})' for path in gone)
        shut = lambda why: [Path(source['path']).name for source in (prior or {}).get('sources', []) if source.get('unreadable') == why
                                     and Path(source['path']).is_file() and fingerprint(Path(source['path'])) == source['sha256']]
        listed = lambda names: ', '.join(f'«{name}»' for name in names)
        closed, old, away = shut('damaged'), shut('old_format'), shut('closed')
        if missing:
            warnings.append({'lecture_id': lecture, 'code': 'file_missing', 'names': [path.name for path in gone], 'reason': (
                f'Non trovo {missing}, o non posso aprirlo: forse è ancora nel cloud o su un disco scollegato, oppure è stato spostato o rinominato. Gli appunti della lezione {number} '
                'ne fanno a meno. Se ti serve, rimettilo dov’era oppure scegli di nuovo la cartella nelle impostazioni del corso.')})
        if closed:
            warnings.append({'lecture_id': lecture, 'code': 'file_unreadable', 'names': closed, 'why': 'damaged', 'reason': (
                f'{listed(closed)}: il file non si apre, è rovinato, vuoto o protetto da password. Gli appunti della lezione {number} ne fanno a meno. '
                'Se lo sostituisci con uno che si apre, puoi chiederli di nuovo.')})
        if away:
            warnings.append({'lecture_id': lecture, 'code': 'file_unreadable', 'names': away, 'why': 'closed', 'reason': (
                f'{listed(away)}: il computer non mi lascia aprire il file, forse perché è ancora nel cloud o mancano i permessi. Gli appunti della lezione {number} '
                'ne fanno a meno. Aprilo una volta per controllare, poi puoi chiederli di nuovo.')})
        if old:
            warnings.append({'lecture_id': lecture, 'code': 'file_unreadable', 'names': old, 'why': 'old_format', 'reason': (
                f'{listed(old)}: è nel vecchio formato di PowerPoint, che MyNotes apre solo con LibreOffice. Gli appunti della lezione {number} ne fanno a meno. '
                'Salva la presentazione come .pptx o PDF nella stessa cartella, poi puoi chiederli di nuovo.')})
        if other:
            warnings.append({'lecture_id': lecture, 'code': 'file_unreadable', 'names': other, 'why': 'other_format', 'reason': (
                f'{listed(other)}: MyNotes non apre questo formato. Gli appunti della lezione {number} ne fanno a meno. '
                'Esporta il file in PDF nella stessa cartella, poi puoi chiederli di nuovo.')})
    return warnings


def left_out(workspace, lectures):
    """Warnings for the lessons whose notes use only some of what the student has: half a lesson is never written in silence.

    A recording that the student excluded is not a part, nor is a text when the student said which one to use.
    """
    from .audio_sources import policy, shown_title
    from .lesson_registry import lecture_key, lesson_texts, snapshot
    from .recording_library import discover
    from .transcript_library import scan
    try:
        texts, heard = {row['id']: row for row in scan(workspace)}, {row['id']: row for row in discover(workspace)}
        rows = {lecture_key(row): row for row in snapshot(workspace, list(heard.values()), list(texts.values()))['lessons'].values() if not row['hidden']}
    except ValueError:  # The collection is away, and says so by itself.
        return file_warnings(workspace, lectures)
    choices = policy(workspace)
    warnings, title = file_warnings(workspace, lectures), lambda name, recording: shown_title(name, [recording], choices["imports"])
    for lecture in lectures:
        row = rows.get(lecture)
        if row is None:
            continue
        mine = [texts[key] for key in row['transcript_ids'] if key in texts]
        chosen, number = lesson_texts(row, mine, choices), int(lecture.rsplit('-L', 1)[1])
        prior = _prior(workspace, lecture) if not chosen else None
        spoken = {source['sha256']: Path(source['path']).stem for source in prior['sources'] if source.get('role') == 'recording'} if prior else {}
        if len(chosen) != 1 and not spoken:
            continue
        used = chosen[0] if chosen else None
        parts = {used['id'], *used.get('parts', {})} if used else set()
        inside = {texts[key].get('recording_id') for key in parts if key in texts} | {key for key in row['recording_ids'] if heard.get(key, {}).get('audio_sha256') in spoken}
        written = {text['recording_id'] for text in mine if text.get('recording_id')}
        decided = used and row.get('preferred_transcript') == used['id']
        out = [key for key in row['recording_ids'] if key in heard and key not in inside and key not in choices['excluded'] and not (key in written and decided)]
        name = title(used['title'], used.get('recording_id')) if used else next(iter(spoken.values()))
        if out:
            names = {key: title(heard[key]['title'], key) for key in out}
            apart = ', '.join(f'«{names[key]}»' + ('' if key in written else ' (non ancora trascritto)') for key in out)
            warnings.append({'lecture_id': lecture, 'code': 'part_left_out', 'recordings': out, 'names': [*names.values()], 'reason': (
                f'Gli appunti della lezione {number} usano solo «{name}»: resta fuori {apart}. Se è un’altra parte della lezione, '
                + ('unisci i testi' if set(out) <= written else 'riammettilo, trascrivilo e poi unisci i testi' if set(choices['preferred'].values()) & set(row['recording_ids'])
                   else 'trascrivilo e poi unisci i testi') + '; se non serve, escludilo.')})
        old = [texts[key]['title'] for key, sha in (used or {}).get('parts', {}).items() if key in texts and file_sha256(Path(texts[key]['path'])) != sha]
        if old:
            warnings.append({'lecture_id': lecture, 'code': 'part_corrected', 'reason': (
                f'Hai corretto {", ".join(f"«{name}»" for name in old)} dopo aver unito le trascrizioni della lezione {number}: '
                'gli appunti usano ancora il testo unito di prima. Uniscile di nuovo per usare la correzione.')})
    return warnings


def compare_unread(workspace):
    """Compare, once, the files that the list only knows to be other than those of the notes. It opens slides: call it in the background.

    After an update nearly every lesson has some, because an earlier version did not write down all that it saw, and the
    student was asked to check lessons where nothing had changed. A file that is still in the cloud is left to the plan.
    """
    from .published_lessons import published_lessons
    from .recording_library import local_audio
    from .sourcepack import SourcePackError
    unsure = {}
    try:
        prepare(workspace, sorted(published_lessons(workspace)), inspect=True, saved=True, unsure=unsure)
    except ValueError:  # The collection is away.
        return
    for lecture, doubts in unsure.items():
        if all(row['change'] != 'unchecked' or local_audio(Path(row['path'])) for row in doubts):
            with suppress(OSError, ValueError, SourcePackError):  # The plan says what is wrong with it.
                prepare(workspace, [lecture], inspect=True)


def outdated(workspace, lectures, transcripts=None):
    """{lesson: {notes_outdated, notes_to_check}} for lessons in a Word, from what is already known: the judgement of the plan.

    A lesson adopted from an existing Word has no files to compare, and is never called outdated.
    """
    from . import notes_scope
    from .lesson_registry import named
    unsure, rows = {}, {}
    if not lectures:
        return rows
    _, changed = prepare(workspace, lectures, inspect=True, saved=True, unsure=unsure, transcripts=transcripts)
    have = {row.get('lecture_id') for row in transcripts or ()}
    for lecture in lectures:
        pack, found = workspace.runs_dir / lecture / 'source_pack.json', None
        if pack.is_file():
            if changed.get(lecture):
                found = notes_scope.rewrite(workspace, lecture, 'sources_changed', changed[lecture])
            elif lecture not in have and (other := now_of(workspace, lecture, _prior(workspace, lecture), transcripts)):
                found = {'reason': f'Gli appunti nel Word sono scritti da un testo che ora è {named(other)}. Aggiungi la trascrizione giusta e chiedili di nuovo.'}
            elif _stat(pack)[0] > _written(workspace, lecture):  # Read again, and then not written.
                found = next((row for row in notes_scope.scope(workspace, [lecture])[1] if row['code'] == 'sources_changed'), None)
        rows[lecture] = {'notes_outdated': found and {'reason': found['reason'], 'files': found.get('files', [])},
                         'notes_to_check': not found and any(row['change'] == 'unchecked' for row in unsure.get(lecture, []))}
    return rows


def _written(workspace, lecture):
    try:
        return _stat(workspace.runs_dir / lecture / 'lecture_notes.candidate.json')[0]
    except OSError:
        return 0


def request(workspace, course, numbers, *, instructions=None, regenerate=False, resume=None, selection=None, contiguous=False, plan_only=False):
    """Everything a notes request settles before the agent: (lessons at which it stops, what it leaves out or writes again).

    The second is for `run_notes`, and None for a request that names its lessons on purpose. A finished lesson is
    compared before anything is read again, and then left as it is: the answer is the same with `plan_only`.
    """
    from . import notes_scope
    lectures = every = [f'{course.upper()}-L{number:02d}' for number in numbers]
    if not plan_only:
        from .course_update import recover_interrupted
        from .workflow import settle_database
        settle_database(workspace.database_path)
        recover_interrupted(workspace, course.upper())  # The records say what is in the Word: settle them first.
    scope, stops, changed, unsure = None, [], {}, {}
    if plan_only or not (resume or regenerate):
        stops, changed = prepare(workspace, lectures, contiguous=contiguous, inspect=True, resuming=bool(resume), unsure=unsure)
    if not resume and not regenerate and selection is None:
        # Neither its text nor what it was read from is there any more: finished notes stay, and stop no other lesson.
        alone = {row['lecture_id'] for row in stops if row['reason'] == 'MISSING_TRANSCRIPT' and not (instructions or '').strip()
                 and _prior(workspace, row['lecture_id']) is None and notes_scope.finished(workspace, row['lecture_id'])}
        stops, lectures = [row for row in stops if row['lecture_id'] not in alone], [lecture for lecture in lectures if lecture not in alone]
        stopped = {row['lecture_id'] for row in stops}
        changed = {**dict.fromkeys(stopped, []), **changed}
        # An answer that is paid for is delivered with the text it was written from: that text is not read again now.
        paid = {lecture for lecture in changed if notes_scope.saved_work(workspace, [lecture], changed=changed)}
        stops, stopped = [row for row in stops if row['lecture_id'] not in paid], stopped - paid
        done, again = notes_scope.scope(workspace, [lecture for lecture in lectures if lecture not in stopped], instructions, changed, lectures)
        done = [lecture for lecture in every if lecture in alone or lecture in done]
        scope = {'done': done, 'again': again + notes_scope.renumbered(workspace, sorted(stopped), lectures),
                 'changed': changed,
                 'not_compared': [notes_scope.not_compared(lecture, unsure[lecture]) for lecture in done if lecture in unsure]}
        lectures = [lecture for lecture in lectures if lecture not in done and lecture not in paid]
    if resume and notes_scope.answered(workspace, resume):  # The same, when it is asked by name.
        lectures = [lecture for lecture in lectures if not notes_scope.reads_the_same(workspace, lecture, resume)]
    if not plan_only:
        stops, _ = prepare(workspace, lectures, contiguous=contiguous, resuming=bool(resume), again=regenerate)
    return stops, scope


def unread(workspace, lectures, stops):
    """Rows for the plan: lessons that a run would read first, or stop at, with the files it finds for them."""
    from .sourcepack import SourcePackError
    stops, rows = {row['lecture_id']: row for row in stops}, []
    for lecture in dict.fromkeys([*lectures, *stops]):
        number = int(lecture.rsplit('-L', 1)[1])
        row = {'lecture_id': lecture, 'code': 'NOT_READ_YET', 'reason': f'Le fonti della lezione {number} saranno lette quando scrivi gli appunti.'}
        if stop := stops.get(lecture):
            row.update(code=stop['reason'], reason=stop['message'], **({'paths': stop['paths']} if 'paths' in stop else {}))
        try:
            materials, notebook = discovered(workspace, lecture)
            row.update(materials=list(map(str, materials)), personal_notes=str(notebook) if notebook else None)
        except (SourcePackError, OSError) as error:
            row.update(materials=[], personal_notes=None, problem=said(error))
        rows.append(row)
    return rows
