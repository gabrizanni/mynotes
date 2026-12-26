"""What a request still has to write: not a lesson that is in the Word already, not one whose answer is saved.

Nothing here writes or calls an agent. A request that does not say `regenerate` pays only for what is missing,
and says what it left out, what it writes again and why: the apps show it before and after.
"""
from __future__ import annotations

from copy import deepcopy
from functools import lru_cache
import json
from pathlib import Path

from . import batch
from .file_lock import held
from .note_files import opens_as_word
from .notes_outcome import WHOLE, answer_saved, stop
from .published_lessons import published_lessons, recorded_lessons
from .refusals import Refusal
from .utils import atomic_json_write, file_sha256, file_stamp, read_state, set_aside
from .whole_lesson import CODE, said
from .workflow import WorkflowError

AGAIN = {
    'sources_changed': 'Gli appunti nel Word sono scritti prima che cambiassero i file di questa lezione{files}. Se li chiedi di nuovo vengono riscritti con quelli di adesso.',
    'text_corrected': 'Gli appunti nel Word sono scritti prima della tua correzione a {files}. Se li chiedi di nuovo vengono riscritti con il testo di adesso.',
    'sources_unknown': 'Questa lezione è nel Word, ma MyNotes non sa da quali file è stata scritta: viene riscritta.',
    'not_ours': 'Questa lezione è già nel Word del corso, ma MyNotes non può distinguere il suo testo dal tuo: '
                'lì resta com’è, e la versione nuova va nel Word della singola lezione.',
    'instructions_changed': 'Questa lezione è già nel Word: viene riscritta con le istruzioni nuove.',
}
BEFORE = ('Gli appunti di questa lezione sono già pagati e pronti, ma scritti prima {what}. Vanno nel Word così, senza costi. '
          'Se poi li vuoi con i file di adesso, chiedili di nuovo: costa una richiesta all’assistente AI.')


def _candidate(workspace, lecture):
    try:
        return read_state(workspace.runs_dir / lecture / 'lecture_notes.candidate.json') or {}  # Half a file is made again from the saved answer.
    except OSError:
        return {}


def writer(workspace, lecture):
    """The job that wrote the notes this lesson has now."""
    return _candidate(workspace, lecture).get('batch_id')


def _job(workspace, batch_id):
    """What a saved job says about itself here. A request looks at every job for each lesson: a file is checked once, until it changes."""
    try:
        state = (workspace.runs_dir / '_batches' / batch_id / 'manifest.json').stat()
    except OSError:
        return batch.load_batch_manifest(workspace, batch_id)  # It puts back the copy, or says what is wrong.
    return deepcopy(_described(workspace.root, batch_id, file_stamp(state)))


@lru_cache(1024)
def _described(root, batch_id, _stamp):
    from .workspace import Workspace
    job = batch.load_batch_manifest(Workspace.from_value(root), batch_id)
    return {key: job[key] for key in ('lectures', 'unwritten', 'progressive_protocol', 'style', 'requested_model', 'sources', 'course', 'context_lessons') if key in job}


def reads_the_same(workspace, lecture, batch_id, pack_hash=None):
    """True when the lesson still says what it said to that job: files moved, prepared again or marked by the student say the same."""
    path = workspace.runs_dir / lecture / 'source_pack.json'
    try:
        pack = json.loads(path.read_text())
        if pack_hash == file_sha256(path):
            return True
        then = _job(workspace, batch_id)['sources'].get(lecture, {})
        files = {source['sha256'] for source in pack['sources']}
        if then.get('sha256') == file_sha256(path) or files and files == set(then.get('sources', {}).values()):
            return True
        now = {batch._mark(row) for row in pack['evidence']}
        return bool(now) and any(now <= set(json.loads(marks.read_text()).values()) for marks in
                                 (workspace.runs_dir / '_batches' / batch_id).glob('generation-checkpoints/*/evidence-marks.json'))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, WorkflowError):
        return False


def answered(workspace, batch_id):
    """True when the agent has already answered this job: finishing it needs nothing from the files of today."""
    try:
        job = _job(workspace, batch_id)
    except WorkflowError:  # Whoever resumes it says so.
        return False
    return job.get('progressive_protocol') == 3 and answer_saved(workspace.runs_dir / '_batches' / batch_id, job['style'])


def _named(files):
    """(True when the student only corrected the text, the names of these files with what happened to them)."""
    words = {'new': 'nuovo', 'changed': 'modificato', 'gone': 'non c’è più'}
    corrected = bool(files) and all(row.get('role') == 'transcript' and row['change'] == 'changed' for row in files)
    return corrected, ', '.join(f'«{row["name"]}»' + ('' if corrected else ' ' + words[row['change']]) for row in files)


def _before(lecture, files):
    """An answer that is paid for and older than the files of today: it is delivered as it is, and says so."""
    corrected, names = _named(files)
    what = f'della tua correzione a {names}' if corrected else 'che cambiassero i file della lezione' + (f' ({names})' if names else '')
    return {'lecture_id': lecture, 'code': 'notes_outdated', 'reason': BEFORE.format(what=what), 'files': files}


def rewrite(workspace, lecture, code, files):
    """Why a lesson that is in the Word is written again: the same words in the plan and in the list of lessons."""
    corrected, names = _named(files)
    corrected = corrected and code == 'sources_changed'
    reason = AGAIN['text_corrected' if corrected else code].replace('{files}', names if corrected else f' ({names})' if names else '')
    reason = reason if _ours(workspace, lecture) else AGAIN['not_ours']
    return {'lecture_id': lecture, 'code': code, 'reason': reason, **({'files': files} if files else {})}


def not_compared(lecture, files):
    """A lesson that stays as it is although a file of it may say something else: only the student can tell."""
    names = lambda change: ', '.join(f'«{row["name"]}»' for row in files if row['change'] == change)
    unsure, unreadable = names('unsure'), names('unreadable')
    return {'lecture_id': lecture, 'files': files, 'reason': ' '.join(filter(None, (
        unsure and f'{unsure}: il file è diverso, ma ha pagine senza testo che MyNotes non può confrontare con quelle di prima.',
        unreadable and f'{unreadable}: il file non si apre, è rovinato, vuoto o protetto da password.',
        'Gli appunti nel Word restano quelli di prima. Se il contenuto è davvero diverso, usa «Genera da capo».')))}


def _former_notes(workspace, lecture, published):
    """(number under which this lesson's notes are in a Word, True when another lesson has that number now)."""
    from .lesson_registry import former_lectures
    from .notes_sources import now_of
    for old, taken in reversed(former_lectures(workspace, lecture).items()):
        if old in published and _in_word(workspace, published[old][1], old):
            if not taken:
                return old, False
            try:  # The lesson that has the number now may have replaced them with its own.
                pack = json.loads((workspace.runs_dir / old / 'source_pack.json').read_text())
            except (OSError, ValueError):
                continue
            if now_of(workspace, old, pack):
                return old, True
    return None, False


def renumbered(workspace, lectures, asked=()):
    """Lessons whose notes are in a Word under the number they had before. They are written again: what an agent
    returned, and which lesson has each slide, is recorded with the number of then."""
    published, rows = published_lessons(workspace), []
    for lecture in lectures:
        old, taken = (None, False) if lecture in published else _former_notes(workspace, lecture, published)
        if old:
            course, number = old.rsplit('-L', 1)
            here, number = course == lecture.rsplit('-L', 1)[0], int(number)
            rows.append({'lecture_id': lecture, 'code': 'renumbered', 'was': old, 'reason': (
                (f'Gli appunti di questa lezione sono nel Word come lezione {number}.' if here else
                 f'Gli appunti di questa lezione sono nel Word di {course}, come lezione {number}.')
                + ' Per il numero nuovo vengono riscritti, con una nuova richiesta all’assistente AI.' + (
                    ' La sezione nell’altro Word resta: se non ti serve più, toglila tu.' if not here else
                    _old_section(old, asked) if taken else
                    f' La sezione della lezione {number} esce dal Word, se non l’hai modificata a mano.'))})
    return rows


def _old_section(old, asked):
    number = int(old.rsplit('-L', 1)[1])
    return '' if old in asked else (f' Il numero {number} ora è di un’altra lezione: nel Word la sezione {number} ha ancora il testo di prima, '
                                    f'finché non chiedi anche gli appunti della {number}.')


def _in_word(workspace, word, lecture):
    """False when the student deleted the lesson from the Word by hand. A Word that is missing says nothing."""
    if word is None or not opens_as_word(word):
        return True
    from .publication import PublicationError
    try:
        return _holds(workspace.root, word, file_stamp(Path(word).stat()), lecture)
    except (PublicationError, OSError, ValueError, KeyError):
        return True  # Unreadable or ambiguous: the update itself says so.


@lru_cache(4096)
def _holds(root, word, stamp, lecture):
    from .course_update import _drop_empty_marks, own_text
    from .publication import _boundaries
    from .workspace import Workspace
    document = _document(word, stamp)  # Who deletes a lesson cannot see its marks: they stay, and hold nothing.
    _drop_empty_marks(document, lecture, lambda: own_text(Workspace.from_value(root), lecture.rsplit('-L', 1)[0], lecture))
    return _boundaries(document, lecture) is not None


@lru_cache(1)
def _document(word, _stamp):
    from docx import Document
    return Document(word)


def scope(workspace, lectures, instructions=None, changed=None, asked=()):
    """The requested lessons that are done, and those that are done but will be written again, with the reason.

    `changed` has the files that `notes_sources` finds new, changed or gone: the saved ones do not tell.
    """
    changed = changed or {}
    published, recorded, done, again = published_lessons(workspace), recorded_lessons(workspace), [], []
    for lecture in lectures:
        if lecture in published and _in_word(workspace, published[lecture][1], lecture):
            notes = _candidate(workspace, lecture)
            if (not changed.get(lecture) and reads_the_same(workspace, lecture, notes.get('batch_id'), notes.get('source_pack_hash'))
                    and (lecture in recorded or delivered(workspace, notes.get('batch_id')))):
                if not _on_the_way(workspace, lecture, notes) and not _unused(workspace, lecture):
                    done.append(lecture)
            else:
                again.append((lecture, 'sources_changed' if notes else 'sources_unknown'))
    if done == lectures and (instructions or '').strip():
        # Asking again for finished lessons with instructions none of them had can only mean that they must change.
        # One that has them already: the same request may have been repeated, and that never costs.
        if all((_candidate(workspace, l).get('request_options') or {}).get('instructions') != instructions.strip() for l in done):
            done, again = [], [(lecture, 'instructions_changed') for lecture in lectures]
    rows = [rewrite(workspace, lecture, code, changed.get(lecture, [])) for lecture, code in again]
    for row in rows:
        old, taken = _former_notes(workspace, row['lecture_id'], published)
        if taken and old.rsplit('-L', 1)[0] == row['lecture_id'].rsplit('-L', 1)[0]:
            row['reason'] += _old_section(old, asked or lectures)
    return done, rows + renumbered(workspace, lectures, asked or lectures)


def _on_the_way(workspace, lecture, notes):
    """True when the Word has older notes than these, which are paid for and never got there: `saved_work` delivers them.
    Notes that did get there and were taken back, by an undo or an older copy, are not brought again."""
    return notes.get('published_to_word') is False and not delivered(workspace, notes['batch_id']) and (saved_work(workspace, [lecture]) or {}).get('batch_id') == notes['batch_id']


# What stopped these jobs has nothing to do with the answer. After any other stop the student has been told what to do.
FROM_OUTSIDE = {None, 'disk_full', 'interrupted', 'computer_slept'}


def _unused(workspace, lecture):
    """The job that wrote this lesson again and stopped before its paid answer became the notes: a full disk, a computer switched off."""
    for path in sorted((workspace.runs_dir / '_batches').glob('*/notes-run.json'), key=lambda path: path.stat().st_mtime_ns, reverse=True):
        root = path.parent
        if (lecture not in (_saved(path, 'lectures') or ()) or (_saved(path, 'stop') or {}).get('code') not in FROM_OUTSIDE
                or _saved(path, 'publication') or writer(workspace, lecture) == root.name or held(root / '.notes.lock')):
            continue
        try:
            job = _job(workspace, root.name)
            if (job.get('progressive_protocol') == 3 and lecture not in job.get('unwritten', {}) and answer_saved(root, job['style'])
                    and reads_the_same(workspace, lecture, root.name) and _waits(workspace, root, lecture)):
                return root.name
        except (WorkflowError, OSError, ValueError, KeyError, TypeError):
            continue
    return None


def asked(workspace, lectures, found):
    """What the student is told about a request, before and after: the fields are listed in docs/SERVE.md."""
    done = [lecture for lecture in found['done'] if lecture in lectures]
    halfway = incomplete(workspace, done)
    return {'requested_lectures': lectures, 'already_in_word': done, 'rewritten': [row for row in found['again'] if row['lecture_id'] in lectures],
            'not_compared': [row for row in found.get('not_compared', []) if row['lecture_id'] in lectures], **({'incomplete': halfway} if halfway else {})}


def overdue(rows, work):
    """`rewritten` without the lessons that get an answer already paid for: they are not written again."""
    ready = {row['lecture_id'] for row in work.get('outdated', [])}
    return [row for row in rows if row['lecture_id'] not in ready or row['code'] != 'sources_changed']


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
            if lecture in published and _in_word(workspace, published[lecture][1], lecture) and not _ours(workspace, lecture)]


def incomplete(workspace, lectures):
    """The lessons whose notes stop halfway. Never asked again by itself: the student decides, and it costs a request."""
    found = [(lecture, said(_candidate(workspace, lecture).get('notes') or {})) for lecture in lectures]
    return [{'lecture_id': lecture, 'code': CODE, 'reason': f'{reason} {WHOLE}', 'next': 'regenerate', 'cost': 'one_request'}
            for lecture, reason in found if reason]


def other_request(job, provider=None, quality=None, instructions=None, image_limit=None, speaker_focus=None, context_lessons=None):
    """True when what is asked now names a model, instructions, images, a voice or lessons to read that this job did not have."""
    model, style = job['requested_model'], job['style']
    return (provider not in (None, model['provider']) or quality not in (None, model['quality'])
            or (instructions or '').strip() not in ('', style.get('lesson_instructions', ''))
            or image_limit not in (None, style.get('image_limit'))
            or speaker_focus not in (None, (job.get('course') or {}).get('speaker_focus', 'lecture'))
            or not set(context_lessons or []) <= {*job['lectures'], *(job.get('context_lessons') or [])})


def _waits(workspace, root, lecture):
    """True when the paid answer of this job never reached the Word, and nothing later took its place.

    It is delivered even if a file of the lesson has changed since, unless its text is of another lesson now.
    """
    from .notes_sources import now_of
    state = job_state(root / 'notes-run.json')
    return (state.get('status') not in {'COMPLETED', 'COMPLETED_WITH_WARNINGS', 'INCOMPLETE_ANSWER'}
            and writer(workspace, lecture) in (state.get('replaces', {}).get(lecture), root.name)
            and not now_of(workspace, lecture, json.loads((workspace.runs_dir / lecture / 'source_pack.json').read_text())))


def saved_work(workspace, lectures, *wanted, changed={}):
    """The newest job that is writing some of these lessons now, or whose paid answer is for them.

    `changed` has the files that changed since, by lesson: `outdated` then says so, for the student.
    """
    from .lesson_registry import assert_generation_allowed
    from .workflow import parse_lecture_id
    roots = [path.parent for path in sorted((workspace.runs_dir / '_batches').glob('*/notes-run.json'), key=lambda path: path.stat().st_mtime_ns, reverse=True)]
    unused = {_unused(workspace, lecture) for lecture in lectures}
    for root in sorted(roots, key=lambda root: root.name not in unused):
        try:
            job = _job(workspace, root.name)
            covered = [l for l in job['lectures'] if l in lectures and l not in job.get('unwritten', {})]
            if not covered or job.get('progressive_protocol') != 3:
                continue
            saved, running = answer_saved(root, job['style']), held(root / '.notes.lock')
            if not running:
                if not saved or not all(reads_the_same(workspace, l, root.name) and (l not in changed or _waits(workspace, root, l)) for l in covered):
                    continue
                for lecture in job['lectures']:  # One of them may have been deleted since.
                    assert_generation_allowed(workspace, *parse_lecture_id(lecture))
                    if not (workspace.runs_dir / lecture / 'source_pack.json').is_file():
                        raise WorkflowError(f'{lecture} is not there')
            before = [_before(lecture, changed[lecture]) for lecture in covered if lecture in changed and not running]
            return {'batch_id': root.name, 'lectures': job['lectures'], 'answer_saved': saved, **({'outdated': before} if before else {}),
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


def approved(workspace, lectures, publication):
    """The jobs that waited for this yes are done: whoever reads them later is not asked again."""
    for name in {writer(workspace, lecture) for lecture in lectures} - {None}:
        path = workspace.runs_dir / '_batches' / name / 'notes-run.json'
        state = job_state(path)
        if state.get('status') in {'AWAITING_APPROVAL', 'DECLINED'} and all(finished(workspace, lecture) for lecture in state.get('lectures', [])):
            batch._save(path, {**state, 'status': 'COMPLETED_WITH_WARNINGS' if state.get('warnings') else 'COMPLETED', 'publication': publication})


def decline(workspace, lecture, validation_path):
    """The student read these notes and said no. The Word is not touched and nothing is deleted: the answer is paid for,
    and publishing the same pages, or asking for the lesson again, is a change of mind.

    One Word can wait with several lessons: it remembers which are left out, and the others go on waiting.
    """
    path = workspace.runs_dir / '_batches' / str(writer(workspace, lecture)) / 'notes-run.json'
    state, validation = job_state(path), json.loads(validation_path.read_text())
    if state.get('status') not in {'AWAITING_APPROVAL', 'DECLINED'} or lecture not in validation['requested_lectures']:
        raise Refusal('NOT_WAITING', 'Gli appunti di questa lezione non aspettano più una risposta: forse sono già nel Word, o li stai riscrivendo. Non ho cambiato nulla.')
    atomic_json_write(validation_path, {**validation, 'declined': sorted({*validation.get('declined', []), lecture})})
    batch._save(path, {**state, 'status': 'DECLINED'})
    return {'status': 'DECLINED', 'lecture_id': lecture, 'published_to_word': False}


def declined(workspace, lecture):
    """True when the student said no to the notes this lesson has now. The list of lessons asks for every one of them."""
    name = lecture and _saved(workspace.runs_dir / lecture / 'lecture_notes.candidate.json', 'batch_id')
    return bool(name) and _saved(workspace.runs_dir / '_batches' / name / 'notes-run.json', 'status') == 'DECLINED'


def _saved(path, key):
    try:
        return _field(path, file_stamp(path.stat()), key)
    except (OSError, ValueError, AttributeError):
        return None


@lru_cache(4096)
def _field(path, _stamp, key):
    saved = json.loads(path.read_text())
    return saved.get('payload', saved).get(key)


def finished(workspace, lecture):
    """True when the lesson is in the Word with notes that MyNotes still has."""
    published = published_lessons(workspace)
    return lecture in published and _in_word(workspace, published[lecture][1], lecture) and bool(_candidate(workspace, lecture))


def delivered(workspace, batch_id):
    """True when that job finished: a later try with other instructions may have reopened it and stopped."""
    path = workspace.runs_dir / '_batches' / str(batch_id) / 'notes-run.json'
    return job_state(path).get('status') in {'COMPLETED', 'COMPLETED_WITH_WARNINGS'}


def all_done(workspace, code, lectures):
    """The result of a request whose lessons were all delivered, each by its own job."""
    from .notes_sources import PART_WARNINGS, left_out
    published, files, warnings = published_lessons(workspace), [], []
    names = {lecture: writer(workspace, lecture) for lecture in lectures}
    for name in sorted(filter(None, set(names.values()))):
        path = workspace.runs_dir / '_batches' / name / 'notes-run.json'
        state = job_state(path)
        mine = {lecture for lecture in lectures if names[lecture] == name}
        files += [row for row in state.get('delivery', {}).get('files', []) if row.get('lecture_id') in mine]
        warnings += [row for row in state.get('warnings', []) if row.get('lecture_id') in mine and row.get('code') not in PART_WARNINGS]
    warnings += left_out(workspace, lectures)  # As it is now: the student may have settled it.
    missing = [lecture for lecture in lectures if published[lecture][1] is None]
    last = names[(missing or lectures)[-1]]
    return {'batch_id': last, 'course_code': code, 'lectures': lectures, 'reused': True, 'provider_invoked': False, 'warnings': warnings,
            'status': 'COURSE_WORD_MISSING' if missing else 'COMPLETED_WITH_WARNINGS' if warnings else 'COMPLETED', 'delivery': {'files': files},
            'publication': {'status': 'SKIPPED', 'lectures': lectures, 'output': published[lectures[-1]][1], 'reason': 'already_published'},
            **({'stop': stop(workspace, last, 'course_word_missing')} if missing else {})}
