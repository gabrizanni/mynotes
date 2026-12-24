"""What each lesson is written from today: its transcript, slides and notebook, compared with those of its notes.

The plan only looks, a run also reads. Both ask here, so what the plan says is what the run does.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import tempfile
import unicodedata

from .utils import atomic_json_write, file_sha256, read_state

STOPS = {
    'MISSING_TRANSCRIPT': 'La lezione {number} non ha ancora una trascrizione. Trascrivi il suo audio, oppure aggiungi il testo che hai già.',
    'AMBIGUOUS_TRANSCRIPT': 'La lezione {number} ha più trascrizioni: {names}. Apri la lezione e scegli quale usare per gli appunti.',
    'UNBOUND_CACHED_TRANSCRIPT': 'La trascrizione della lezione {number} non corrisponde più al suo audio. Trascrivi di nuovo l’audio, oppure aggiungi il testo che hai già.',
}


def _recording_transcript(workspace, lecture):
    """The text of a recording stays beside it; the TXT in the collection is a copy that may be missing."""
    from .capture import CaptureError
    from .capture_associations import linked_recording, validated_transcript
    try:
        recording = linked_recording(workspace, lecture)
        return bool(recording and recording.get('storage_recording_id') and validated_transcript(workspace, recording))
    except (CaptureError, OSError):
        return False


def discovered(workspace, lecture):
    """(materials, notebook) that the course folders have now for this lesson."""
    from .lesson_registry import source_number
    from .sourcepack import course_for, discover_materials
    from .workflow import parse_lecture_id
    code, number = parse_lecture_id(lecture)
    return discover_materials(course_for(workspace.configuration_store().load(), code), source_number(workspace, code, number))


def _same_notes(workspace, path, lecture, prior):
    """True when the notebook says about this lesson what it said then."""
    from .extraction import split_directives
    from .sourcepack import _extract_prepared_source
    chunks, _, _ = _extract_prepared_source(workspace, path, lesson_number=int(lecture.rsplit('-L', 1)[1]))
    notes, directives = split_directives(chunks)
    return ([chunk['content'] for chunk in notes], directives) == (
        [row['content'] for row in prior['evidence'] if row.get('kind') == 'personal_note'], prior.get('directives', []))


def _words(text):
    return re.findall(r'\w+|[^\w\s]', unicodedata.normalize('NFKC', text).casefold().translate({0xAD: None, 0xFFFE: None, 0xFEFF: None}))


def _pages(rows):
    """The words of each page, in any order: a deck exported again, or with its pages moved, says the same."""
    pages = {}
    for row in rows:
        pages.setdefault(row.get('page'), []).extend(_words(row['content']))
    return sorted(map(sorted, pages.values()))


def _said(prior, used):
    """The words this lesson was read from. Those of a recording are written as in its TXT, with times and speakers."""
    if used.suffix == '.json' and used.is_file():
        from .asr import write_transcript_text
        with tempfile.TemporaryDirectory() as directory:
            write_transcript_text(copy := Path(directory) / 'text.txt', json.loads(used.read_text(encoding='utf-8')))
            return _words(copy.read_text(encoding='utf-8'))
    return _words(' '.join(row['text'] for row in prior['evidence'] if row.get('kind') == 'transcript'))


def _same_slides(workspace, path, before, prior):
    """'same', 'changed', or 'unsure' for pages without words: what is in a picture cannot be compared."""
    from .sourcepack import _extract_prepared_source
    then = _pages(row for row in prior['evidence'] if row.get('source_file') == str(before))
    now = _pages(_extract_prepared_source(workspace, path)[0])
    return 'changed' if now != then else 'unsure' if [] in now else 'same'


def _compared(workspace, lecture, then, now, look):
    """What `look` finds between two versions of a file, kept for these two: a plan never reads the same slides twice."""
    path = workspace.runs_dir / lecture / 'compared.json'
    try:
        known = json.loads(path.read_text())
    except (OSError, ValueError):
        known = {}
    if f'{then}-{now}' not in known:
        try:
            known[f'{then}-{now}'] = look()
        except Exception:  # Damaged, protected or still being copied: any reader has its own error.
            return 'unreadable'
        atomic_json_write(path, known)
    return known[f'{then}-{now}']


def _change(path, change, name=None):
    return {'path': str(path), 'name': name or path.name, 'change': change}


def _files(workspace, lecture, prior):
    """(materials, notebook, what is new, changed or gone, what cannot be compared) for a lesson that was read already.

    A file that was renamed, saved again or marked by the student is the same file: its words count. The programme, and
    the pages of a notebook about other lessons, change nothing here. A doubt is not a change: nobody pays for a doubt.
    """
    from .sourcepack import SourcePackError
    try:
        found, notebook = discovered(workspace, lecture)
    except (SourcePackError, OSError):
        found, notebook = [], None  # Reading the lesson again says what is wrong.
    before = [(Path(row['path']), row['sha256'], row.get('role', 'lecture_material')) for row in prior['sources']]
    hashes = {sha for path, sha, _ in before if path.is_file()}
    fresh = {file_sha256(path): path for path in found if path not in {row[0] for row in before}}
    fresh = {sha: path for sha, path in fresh.items() if sha not in hashes}
    materials, files, lost, doubts, mine = [], [], [], [], None
    def verdict(path, sha, then, digest):
        return _compared(workspace, lecture, digest, sha, lambda: _same_slides(workspace, path, then, prior))
    for path, sha, role in before:
        if role in {'lecture_material', 'syllabus'}:
            if path.is_file():
                materials.append(path)
                if role == 'lecture_material' and (now := file_sha256(path)) != sha:
                    found_out = verdict(path, now, path, sha)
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
            if found_out in {'same', 'unsure'}:
                del fresh[now]
                if found_out == 'unsure': doubts.append(_change(path, 'unsure'))
                if found_out == 'unsure' or (then, sha) in lost: materials.append(path)
                lost = [row for row in lost if row != (then, sha)]
                break
    lost = [_change(path, 'gone') for path, _ in lost]
    syllabus = {path for path in found if notebook != path and _is_syllabus(workspace, lecture, path)}
    for path in fresh.values():
        materials.append(path)
        if path not in syllabus:
            files.append(_change(path, 'new'))
    kept = mine if mine and mine.is_file() else notebook
    if kept:
        then, now = next((sha for path, sha, _ in before if path == mine), ''), file_sha256(kept)
        if now != then:
            same = _compared(workspace, lecture, then, now, lambda: _same_notes(workspace, kept, lecture, prior))
            if same is False: files.append(_change(kept, 'changed' if mine == kept else 'new'))
            elif same == 'unreadable': doubts.append(_change(kept, same))
    elif mine:
        lost.append(_change(mine, 'gone'))
    return materials, kept, files, lost, doubts


def _is_syllabus(workspace, lecture, path):
    from .sourcepack import course_for
    value = course_for(workspace.configuration_store().load(), lecture.rsplit('-L', 1)[0])['folders'].get('syllabus')
    return bool(value) and Path(value) == path


def prepare(workspace, lectures, *, contiguous=False, inspect=False, resuming=False, again=False, only_text=False, unsure=None):
    """Prepare from existing text only. A notes request never implicitly starts ASR.

    Answers the lessons at which the request stops, and {lesson: its new, changed or gone files} for those read before;
    `unsure` receives {lesson: files that may have changed}. With `inspect` no lesson is written. A job that is resumed already has its text: another one that arrived later
    does not change it. `again` reads every file once more, as `regenerate` asks; `only_text` leaves slides and notebook out.
    """
    from .audio_sources import policy, shown_title
    from .ingestion import parse_recording_name
    from .lesson_registry import lecture_key, lesson_texts, load as lesson_registry, source_revision
    from .recording_library import folder, records
    from .sourcepack import build_source_pack
    from .transcript_library import heard_from, import_transcript, scan
    configuration, choices = workspace.configuration_store().load(), policy(workspace)
    rows = {lecture_key(row): row for row in lesson_registry(workspace)['lessons'].values() if not row['hidden']}
    recordings, home, away = records(workspace), folder(workspace) / 'Trascrizioni', None
    ours = {item.get('transcript_json') for item in recordings.values()}
    try:
        transcripts = scan(workspace)
    except ValueError as error:  # The collection is away: what was already read still works.
        transcripts, away = [], error
    pending, changed = [], {}
    def stop(lecture, reason, texts=(), names=()):
        names = ', '.join(f'«{name}»' for name in [*names, *(shown_title(Path(row['path']).stem, [row.get('recording_id')], choices['imports']) for row in texts)])
        pending.append({'lecture_id': lecture, 'reason': reason, 'message': STOPS[reason].format(number=int(lecture.rsplit('-L', 1)[1]), names=names),
                        **({'paths': [row['path'] for row in texts]} if texts else {}), 'provider_invoked': False, 'asr_started': False})
    def same_audio(used, match):
        heard = recordings.get(match.get('recording_id'), {}).get('transcript_json') or match.get('transcript_json')
        return str(used) == heard or used.suffix == '.json' and used.is_file() and heard_from(heard) is not None and heard_from(used) == heard_from(heard)
    def says(lecture, prior, used, path, match=None):
        """True when this file has the words of these notes: another name, place, format or encoding is the same text."""
        digest = file_sha256(path)
        if (digest in {source['sha256'] for source in prior['sources'] if source.get('role') == 'imported_transcript'}
                or used.is_file() and used != path and file_sha256(used) == digest
                or match and same_audio(used, match) and match.get('export_sha256') in {None, digest}):
            return True
        from .transcript_text import read_transcript
        then = file_sha256(used) if used.suffix == '.json' and used.is_file() else hashlib.sha256(' '.join(_said(prior, used)).encode()).hexdigest()
        return _compared(workspace, lecture, then, digest, lambda: _words(read_transcript(path)) == _said(prior, used))
    for lecture in lectures:
        if contiguous and pending: break
        path = workspace.runs_dir / lecture / 'source_pack.json'
        prior = read_state(path)  # A damaged one is prepared again: it costs nothing.
        if away and not prior: raise away
        code, number = lecture.rsplit('-L', 1)
        matches = lesson_texts(rows.get(lecture), [row for row in transcripts if row.get('lecture_id') == lecture or (
            not row.get('lecture_id') and parse_recording_name(Path(row['path']), configuration) == (code, int(number))
            and row.get('course_code') in {None, code})], choices)
        if resuming and prior:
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
            heard = next((path.stem for path in heard_here), 'Trascrizione')
            text, name = (used, used.name) if used.suffix != '.json' else (used.with_suffix('.txt'), heard + '.txt')
            if not inspect and text.is_file():
                import_transcript(workspace, text, course=code, lesson=int(number), replace=True, prefer=False, name=name)
            stop(lecture, 'AMBIGUOUS_TRANSCRIPT', matches, [Path(name).stem])
            continue
        materials, notebook, files, lost, doubts = _files(workspace, lecture, prior) if prior and not (resuming or only_text) else ([], None, [], [], [])
        if spoken == 'unreadable':
            doubts.append(_change(given, spoken))
        if replaced:
            text = Path(matches[0]['path'])
            files.insert(0, _change(text, 'changed' if corrected else 'new', shown_title(text.stem, [matches[0].get('recording_id')], choices['imports']) + text.suffix))
        # A doubt about a lesson without notes is settled by reading it again, which costs nothing.
        intact = not doubts and all(Path(s['path']).is_file() and (file_sha256(Path(s['path'])) == s['sha256'] or Path(s['path']) in materials) for s in sources)
        if used == given and spoken is False:
            files.insert(0, _change(used, 'changed'))
        # The text went to another lesson, or was deleted: found now, not after paying for the notes.
        relinked = replaced or bool(prior and not matches and not resuming) and prior.get('lesson_sources_revision') != source_revision(workspace, lecture)
        if files:
            changed[lecture] = files + lost
        elif doubts and unsure is not None:
            unsure[lecture] = doubts
        if prior and not (relinked or files or again) and (intact or lost):
            continue
        if prior and lost and not (relinked or files):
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
                known = {s['sha256'] for s in sources if s.get('role') == 'recording'} or {payload.get('audio_sha256')}
                if (len(heard_here) <= 1 and payload.get('status') == 'COMPLETED' and payload.get('lecture_id') == lecture
                        and payload.get('audio_sha256') in ({file_sha256(candidate)} if candidate.is_file() else known)):
                    transcript, bound_audio = cached, candidate if candidate.is_file() else None
                else:
                    stop(lecture, 'UNBOUND_CACHED_TRANSCRIPT')
                    continue
        if transcript is None and not _recording_transcript(workspace, lecture):
            if prior and intact and not relinked and not files:
                continue  # Nothing to add, and the text would be lost: what was read stays.
            if not prior or relinked or prior['availability'].get('transcript'):
                stop(lecture, 'MISSING_TRANSCRIPT')
                continue
        if inspect:
            continue
        build_source_pack(workspace, lecture, audio=bound_audio, transcript_path=transcript, materials=materials, personal_notes=notebook,
                          web_snapshots=[Path(s['path']) for s in sources if s.get('role') == 'web_snapshot' and Path(s['path']).is_file()])
    return pending, changed


def still_its_own(workspace, lecture, pack):
    """True when these notes were read from the text this lesson has now, however often it was moved, renamed or confirmed."""
    from .lesson_registry import source_revision
    if pack.get('lesson_sources_revision') == source_revision(workspace, lecture):
        return True
    pending, changed = prepare(workspace, [lecture], inspect=True, only_text=True)
    return not pending and not changed


def request(workspace, course, numbers, *, instructions=None, regenerate=False, resume=None, selection=None, contiguous=False, plan_only=False):
    """Everything a notes request settles before the agent: (lessons at which it stops, what it leaves out or writes again).

    The second is for `run_notes`, and None for a request that names its lessons on purpose. A finished lesson is
    compared before anything is read again, and then left as it is: the answer is the same with `plan_only`.
    """
    from . import notes_scope
    lectures = [f'{course.upper()}-L{number:02d}' for number in numbers]
    scope, stops, changed, unsure = None, [], {}, {}
    if plan_only or not (resume or regenerate):
        stops, changed = prepare(workspace, lectures, contiguous=contiguous, inspect=True, resuming=bool(resume), unsure=unsure)
    if not resume and not regenerate and selection is None:
        if not plan_only:
            from .course_update import recover_interrupted
            recover_interrupted(workspace, course.upper())  # The records say what is in the Word: settle them first.
        stopped = {row['lecture_id'] for row in stops}
        done, again = notes_scope.scope(workspace, [lecture for lecture in lectures if lecture not in stopped], instructions, changed)
        scope = {'done': done, 'again': again,
                 'changed': {**dict.fromkeys(stopped, []), **changed},
                 'not_compared': [notes_scope.not_compared(lecture, unsure[lecture]) for lecture in done if lecture in unsure]}
        lectures = [lecture for lecture in lectures if lecture not in done]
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
            row.update(materials=[], personal_notes=None, problem=str(error))
        rows.append(row)
    return rows
