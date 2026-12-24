"""What a request still has to write: not a lesson that is in the Word already, not one whose answer is saved.

Nothing here writes or calls an agent. A request that does not say `regenerate` pays only for what is missing,
and says what it left out, what it writes again and why: the apps show it before and after.
"""
from __future__ import annotations

from functools import lru_cache
import json
from pathlib import Path

from . import batch
from .file_lock import held
from .note_files import opens_as_word
from .notes_outcome import WHOLE, answer_saved, stop
from .published_lessons import published_lessons, recorded_lessons
from .utils import file_sha256, set_aside
from .whole_lesson import CODE, said
from .workflow import WorkflowError

AGAIN = {
    'sources_changed': 'I file di questa lezione sono cambiati da quando è nel Word: viene riscritta con quelli di adesso.',
    'sources_unknown': 'Questa lezione è nel Word, ma MyNotes non sa da quali file è stata scritta: viene riscritta.',
    'not_ours': 'Questa lezione è già nel Word del corso, ma MyNotes non può distinguere il suo testo dal tuo: '
                'lì resta com’è, e la versione nuova va nel Word della singola lezione.',
    'instructions_changed': 'Questa lezione è già nel Word: viene riscritta con le istruzioni nuove.',
}


def _candidate(workspace, lecture):
    try:
        return json.loads((workspace.runs_dir / lecture / 'lecture_notes.candidate.json').read_text())
    except (OSError, ValueError):
        return {}


def writer(workspace, lecture):
    """The job that wrote the notes this lesson has now."""
    return _candidate(workspace, lecture).get('batch_id')


def _same_sources(workspace, lecture, batch_id, pack_hash=None):
    """True when the lesson still says what it said to that job: files moved, prepared again or marked by the student say the same."""
    path = workspace.runs_dir / lecture / 'source_pack.json'
    try:
        pack = json.loads(path.read_text())
        if pack_hash == file_sha256(path):
            return True
        then = batch.load_batch_manifest(workspace, batch_id)['sources'].get(lecture, {})
        files = {source['sha256'] for source in pack['sources']}
        if then.get('sha256') == file_sha256(path) or files and files == set(then.get('sources', {}).values()):
            return True
        now = {batch._mark(row) for row in pack['evidence']}
        return bool(now) and any(now <= set(json.loads(marks.read_text()).values()) for marks in
                                 (workspace.runs_dir / '_batches' / batch_id).glob('generation-checkpoints/*/evidence-marks.json'))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, WorkflowError):
        return False


def _still_there(word, lecture):
    """False when the student deleted the lesson from the Word by hand. A Word that is missing says nothing."""
    if word is None or not opens_as_word(word):
        return True
    from .publication import PublicationError, _boundaries
    try:
        return _boundaries(_document(word, Path(word).stat().st_mtime_ns), lecture) is not None
    except (PublicationError, OSError, ValueError, KeyError):
        return True  # Unreadable or ambiguous: the update itself says so.


@lru_cache(1)
def _document(word, _changed):
    from docx import Document
    return Document(word)


def scope(workspace, lectures, instructions=None):
    """The requested lessons that are done, and those that are done but will be written again, with the reason."""
    published, recorded, done, again = published_lessons(workspace), recorded_lessons(workspace), [], []
    for lecture in lectures:
        if lecture in published and _still_there(published[lecture][1], lecture):
            notes = _candidate(workspace, lecture)
            if (_same_sources(workspace, lecture, notes.get('batch_id'), notes.get('source_pack_hash'))
                    and (lecture in recorded or delivered(workspace, notes.get('batch_id')))):
                done.append(lecture)
            else:
                again.append((lecture, 'sources_changed' if notes else 'sources_unknown'))
    if done == lectures and (instructions or '').strip():
        # Asking again for finished lessons with instructions none of them had can only mean that they must change.
        if all((_candidate(workspace, l).get('request_options') or {}).get('instructions') != instructions.strip() for l in done):
            done, again = [], [(lecture, 'instructions_changed') for lecture in lectures]
    return done, [{'lecture_id': lecture, 'code': code, 'reason': AGAIN[code] if _ours(workspace, lecture) else AGAIN['not_ours']}
                  for lecture, code in again]


def _ours(workspace, lecture):
    """False when nothing proves what MyNotes wrote for a lesson: its text in the Word is then the student's and stays."""
    from .course_update import own_text
    try:
        return own_text(workspace, lecture.rsplit('-L', 1)[0], lecture) is not None
    except (OSError, ValueError, RuntimeError):
        return False


def kept_as_it_is(workspace, lectures):
    """The lessons whose text in the Word will not be replaced, not even by a new writing."""
    published = published_lessons(workspace)
    return [{'lecture_id': lecture, 'code': 'sources_unknown', 'reason': AGAIN['not_ours']} for lecture in lectures
            if lecture in published and _still_there(published[lecture][1], lecture) and not _ours(workspace, lecture)]


def incomplete(workspace, lectures):
    """The lessons whose notes stop halfway. Never asked again by itself: the student decides, and it costs a request."""
    found = [(lecture, said(_candidate(workspace, lecture).get('notes') or {})) for lecture in lectures]
    return [{'lecture_id': lecture, 'code': CODE, 'reason': f'{reason} {WHOLE}', 'next': 'regenerate', 'cost': 'one_request'}
            for lecture, reason in found if reason]


def other_request(job, provider=None, quality=None, instructions=None, image_limit=None):
    """True when what is asked now names a model, instructions or images that this job did not have."""
    model, style = job['requested_model'], job['style']
    return (provider not in (None, model['provider']) or quality not in (None, model['quality'])
            or (instructions or '').strip() not in ('', style.get('lesson_instructions', ''))
            or image_limit not in (None, style.get('image_limit')))


def saved_work(workspace, lectures, *wanted):
    """The newest job that is writing some of these lessons now, or whose paid answer has them as they are today."""
    from .lesson_registry import assert_generation_allowed
    from .workflow import parse_lecture_id
    roots = sorted((workspace.runs_dir / '_batches').glob('*/notes-run.json'), key=lambda path: path.stat().st_mtime_ns, reverse=True)
    for root in (path.parent for path in roots):
        try:
            job = batch.load_batch_manifest(workspace, root.name)
            covered = [l for l in job['lectures'] if l in lectures and l not in job.get('unwritten', {})]
            if not covered or job.get('progressive_protocol') != 3:
                continue
            saved, running = answer_saved(root, job['style']), held(root / '.notes.lock')
            if not running:
                if not saved or not all(_same_sources(workspace, l, root.name) for l in covered):
                    continue
                for lecture in job['lectures']:  # One of them may have been deleted since.
                    assert_generation_allowed(workspace, *parse_lecture_id(lecture))
                    if not (workspace.runs_dir / lecture / 'source_pack.json').is_file():
                        raise WorkflowError(f'{lecture} is not there')
            return {'batch_id': root.name, 'lectures': job['lectures'], 'answer_saved': saved,
                    **({'other_request': True} if not running and other_request(job, *wanted) else {})}
        except (WorkflowError, OSError, ValueError, KeyError, TypeError):
            continue
    return None


def job_state(path):
    """What a job wrote about itself. Damaged, it is set aside: the saved answer and the Word are looked at again."""
    try:
        return batch._read(path) if path.is_file() else {}
    except WorkflowError:
        set_aside(path)
        return {}


def delivered(workspace, batch_id):
    """True when that job finished: a later try with other instructions may have reopened it and stopped."""
    path = workspace.runs_dir / '_batches' / str(batch_id) / 'notes-run.json'
    return job_state(path).get('status') in {'COMPLETED', 'COMPLETED_WITH_WARNINGS'}


def all_done(workspace, code, lectures):
    """The result of a request whose lessons were all delivered, each by its own job."""
    published, files, warnings = published_lessons(workspace), [], []
    names = {lecture: writer(workspace, lecture) for lecture in lectures}
    for name in sorted(filter(None, set(names.values()))):
        path = workspace.runs_dir / '_batches' / name / 'notes-run.json'
        state = job_state(path)
        mine = {lecture for lecture in lectures if names[lecture] == name}
        files += [row for row in state.get('delivery', {}).get('files', []) if row.get('lecture_id') in mine]
        warnings += [row for row in state.get('warnings', []) if row.get('lecture_id') in mine]
    missing = [lecture for lecture in lectures if published[lecture][1] is None]
    last = names[(missing or lectures)[-1]]
    return {'batch_id': last, 'course_code': code, 'lectures': lectures, 'reused': True, 'provider_invoked': False, 'warnings': warnings,
            'status': 'COURSE_WORD_MISSING' if missing else 'COMPLETED_WITH_WARNINGS' if warnings else 'COMPLETED', 'delivery': {'files': files},
            'publication': {'status': 'SKIPPED', 'lectures': lectures, 'output': published[lectures[-1]][1], 'reason': 'already_published'},
            **({'stop': stop(workspace, last, 'course_word_missing')} if missing else {})}
