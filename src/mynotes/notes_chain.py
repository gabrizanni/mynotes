"""Lessons asked together are written one request at a time, in the order of their numbers: each one knows what the
earlier ones explained, and the Word grows with each of them.

A lesson is written, checked and delivered by `notes_run`, exactly as when it is asked alone. Here is the order, and what
is left when one of them stops: runs/_chains/<course>-<time>.json remembers a request until it is finished, so that one
«Riprendi» goes on to the end.
"""
from __future__ import annotations

import time
import uuid

from . import batch, notes_outcome, notes_run, notes_scope, notes_sources, same_lecture, whole_lesson
from .lesson_registry import assert_generation_allowed
from .publication import PublicationError, _load_candidate
from .refusals import Refusal, said
from .utils import atomic_json_write, read_state
from .workflow import WorkflowError, parse_lecture_id, resolve_model

# This lesson is settled: the next one can start. What a personal edit kept out of the course Word is in the lesson's own.
SETTLED = {'COMPLETED', 'COMPLETED_WITH_WARNINGS', 'AWAITING_APPROVAL', 'PARTIALLY_PUBLISHED', 'PERSONAL_CONTENT_CONFLICT'}


def _number(lecture):
    return parse_lecture_id(lecture)[1]


def _records(workspace, code):
    """The requests of a course that are not finished, the last one first. One that another version wrote is not touched."""
    for path in sorted((workspace.runs_dir / '_chains').glob(f'{code}-*.json'), reverse=True):
        if _readable(record := read_state(path)):
            yield path, record


def _readable(record):
    return (isinstance(record, dict) and 'regenerate' in record and all(isinstance(record.get(key), list) for key in ('lectures', 'free', 'waiting'))
            and all(isinstance(record.get(key), dict) for key in ('jobs', 'before', 'options', 'known', 'done'))
            and {*record['lectures']} <= {*record['jobs']} & {*record['before']})


def _keep(path, record):
    """What is done is in the saved work of each lesson too: a full disk here stops nobody, the next lesson says so."""
    try:
        atomic_json_write(path, record)
    except OSError:
        pass


def _find(workspace, batch_id, numbers=()):
    """The last request with this job. The same lesson may have stopped two of them: `numbers` tell which one goes on."""
    rows = [(path, record) for path, record in _records(workspace, batch_id.rsplit('-', 1)[0]) if batch_id in record['jobs'].values()]
    fit = [row for row in rows if {*numbers} <= {_number(lecture) for lecture in row[1]['lectures']}] if numbers else []
    path, record = min(fit, key=lambda row: len(row[1]['lectures'])) if fit else rows[0] if rows else (None, None)
    if fit and path != rows[0][0]:  # From now on it is the last one: what is said of this job is about it.
        path = path.replace(path.with_name(f'{batch_id.rsplit("-", 1)[0]}-{time.time_ns()}.json'))
    return path, record


def _notes(workspace, lecture):
    """Which notes a lesson has now. The same job can write them again, from other files."""
    notes = notes_scope._candidate(workspace, lecture)
    return [notes.get('batch_id'), notes.get('source_pack_hash'), batch._hash(notes.get('notes'))]


def _refused(workspace, lecture):
    """Why this lesson cannot be written, when the student removed it or gave its number to another; None when it can."""
    from .lesson_registry import assert_generation_allowed
    try:
        assert_generation_allowed(workspace, *parse_lecture_id(lecture))
    except Refusal as error:
        return error


def _left(workspace, record):
    """The lessons still to write: not those written by this request, nor those another one has written since."""
    def later(lecture):
        notes, job = _notes(workspace, lecture), record['jobs'][lecture]
        return notes != record['before'][lecture] and (notes[0] != job or notes_scope.delivered(workspace, job))
    return [lecture for lecture in record['lectures'] if lecture not in record['done'] and not later(lecture)]


def beside(workspace, batch_id, record=None):
    """Where the request of this job is: {mine, written, left, paid, away}, or None. `paid`: how many of `left` cost a request."""
    record = record or _find(workspace, batch_id)[1]
    if record is None:
        return None
    left = _left(workspace, record)
    away = [lecture for lecture in left if _refused(workspace, lecture)]  # Going on will not write them.
    left = [lecture for lecture in left if lecture not in away]
    mine = [lecture for lecture in left if record['jobs'][lecture] == batch_id]
    left = [lecture for lecture in left if lecture not in mine]
    if not mine and not left:
        return None
    return {'mine': mine, 'away': away, 'left': sorted(left, key=_number), 'paid': len([lecture for lecture in left if lecture not in record['free']]),
            'written': sorted((lecture for lecture in record['lectures'] if lecture not in [*mine, *left, *away]), key=_number)}


def _ordered(workspace, lectures, options, scope):
    """(lessons in the order they are written, the job of each, the saved work that costs nothing).

    A lesson the student must be asked about comes first, before anything is paid; then what is ready.
    """
    first, ready, jobs = [], [], {}
    news = {row['lecture_id'] for row in scope['again'] if row['code'] == 'instructions_changed'}
    for lecture in lectures:
        jobs[lecture] = notes_run.current_job(workspace, [lecture])
        work = notes_scope.saved_work(workspace, [lecture], *(options[key] for key in ('provider', 'quality', 'instructions', 'image_limit', 'speaker_focus', 'context_lessons')), changed=scope['changed'])
        if work and not (work.get('other_request') and lecture in news):
            jobs[lecture] = work['batch_id']
            if work.pop('other_request', False):
                first.append(lecture)
            else:
                ready.append(work)
    free = [lecture for lecture in lectures if any(lecture in work['lectures'] for work in ready)]
    return [*first, *free, *(lecture for lecture in lectures if lecture not in [*first, *free])], jobs, list({work['batch_id']: work for work in ready}.values())


def _asked(workspace, code, numbers, contiguous):
    """The lessons of a request, when it may ask for them at all."""
    from .lesson_registry import assert_generation_allowed
    if not numbers:
        raise WorkflowError('Scegli almeno una lezione di cui scrivere gli appunti.')
    if contiguous and numbers != list(range(numbers[0], numbers[-1] + 1)):
        raise WorkflowError('A contiguous transcript request cannot skip lesson numbers')
    for number in numbers:
        assert_generation_allowed(workspace, code, number)
    return [f'{code}-L{number:02d}' for number in numbers]


def _not_ready(rows, known):
    return {**known, 'status': 'NEEDS_TRANSCRIPT', 'message': ' '.join(row['message'] for row in rows), 'lessons_needing_preparation': rows,
            'provider_invoked': False, 'asr_started': False}


OPTIONS = ('provider', 'quality', 'instructions', 'image_limit', 'budgets', 'speaker_focus', 'context_lessons')


def run(workspace, course, numbers=None, *, resume=None, regenerate=False, contiguous_transcripts=False, prepared=False, scope=None,
        provider_adapter=None, progress=None, **options):
    """Write the lessons that were asked, or go on with the request of `resume` until all of them are written.

    `prepared`: the caller has read the sources, and `scope` is what `notes_sources.request` found.
    """
    code, numbers, options = course.upper(), sorted(set(numbers or ())), {key: options.get(key) for key in OPTIONS}
    way = {'provider_adapter': provider_adapter, 'contiguous_transcripts': contiguous_transcripts}
    if resume and regenerate:
        raise WorkflowError('--regenerate and --resume are mutually exclusive')
    if resume:
        path, record = _find(workspace, resume, numbers)
        chosen = {key: value for key, value in options.items() if value is not None}
        if record is None and prepared:
            return notes_run.run_notes(workspace, code, numbers, resume=resume, progress=progress, **way, **chosen)
        if record is None:  # Finished, or a job older than these records.
            mine = {_number(lecture) for lecture in batch.load_batch_manifest(workspace, resume)['lectures']}
            if not mine < set(numbers):
                return _resumed(workspace, code, numbers, resume, progress=progress, **way, **chosen)
        elif numbers and not set(numbers) <= {_number(lecture) for lecture in record['lectures']}:
            raise WorkflowError('Resume preserves the original selected lessons; finish it before requesting another range')
        elif _left(workspace, record):
            record['options'].update(chosen)
            if chosen:
                _keep(path, record)
            return _go_on(workspace, path, record, progress, way, resume=resume, chosen=chosen)
        else:  # Others have written them all since: they are found in the Word.
            path.unlink(missing_ok=True)
            numbers, options = numbers or sorted(map(_number, record['lectures'])), {**record['options'], **chosen}
    lectures, stops = _asked(workspace, code, numbers, contiguous_transcripts), []
    if not prepared:
        stops, scope = notes_sources.request(workspace, code, numbers, instructions=options['instructions'], regenerate=regenerate, contiguous=contiguous_transcripts)
    elif scope is None and not regenerate:
        scope = dict(zip(('done', 'again'), notes_scope.scope(workspace, lectures, options['instructions'])), changed={})
    kept = regenerate and notes_scope.kept_as_it_is(workspace, lectures)
    known = notes_scope.asked(workspace, lectures, scope) if scope else {'rewritten': kept} if kept else {}
    waiting = [] if contiguous_transcripts else stops
    todo = [lecture for lecture in lectures if lecture not in known.get('already_in_word', ()) and all(row['lecture_id'] != lecture for row in waiting)]
    if not todo and waiting:
        return _not_ready(waiting, known)
    if not todo:
        return notes_run.run_notes(workspace, code, numbers, scope=scope, progress=progress, **way, **options)
    identity, order, work = uuid.uuid4().hex if regenerate else None, todo, []
    if regenerate:
        jobs = {lecture: batch.job_name([lecture], identity) for lecture in todo}
    else:
        order, jobs, work = _ordered(workspace, todo, options, scope)
        for ready in work:
            known.setdefault('saved_work', []).append(ready)
            known['rewritten'] = notes_scope.overdue(known['rewritten'], ready)
    free = [lecture for ready in work for lecture in ready['lectures']]
    if len(todo) > 1 and not {*todo} <= {*free}:  # Without an agent nothing begins.
        resolve_model(workspace.configuration_store().load(), options['provider'], options['quality'] or 'standard')
    record = {'lectures': todo if contiguous_transcripts else order, 'jobs': jobs, 'free': free,
              'before': {lecture: _notes(workspace, lecture) for lecture in todo}, 'regenerate': identity, 'options': options,
              'known': known, 'waiting': waiting, 'done': {}}
    path = workspace.runs_dir / '_chains' / f'{code}-{time.time_ns()}.json'
    atomic_json_write(path, record)
    return _go_on(workspace, path, record, progress, way, scope=scope, fresh=True)


def _resumed(workspace, code, numbers, job, **run):
    """A saved job, with the text it was asked for."""
    lectures = batch.load_batch_manifest(workspace, job)['lectures']
    stops, _ = notes_sources.request(workspace, code, [_number(lecture) for lecture in lectures], resume=job)
    return _not_ready(stops, {}) if stops else notes_run.run_notes(workspace, code, numbers or None, resume=job, **run)


def _write(workspace, record, lecture, resume, scope, fresh, chosen, **way):
    """One lesson, as when it is asked alone. What was begun goes on; what changed since the request is read again."""
    (code, number), job, again, stops = parse_lecture_id(lecture), record['jobs'][lecture], record['regenerate'], []
    if (resume == job or again) and (workspace.runs_dir / '_batches' / job / 'manifest.json').is_file():
        return _resumed(workspace, code, None, job, **way, **chosen)
    if not fresh:
        stops, scope = notes_sources.request(workspace, code, [number], instructions=record['options']['instructions'], contiguous=way['contiguous_transcripts'])
    if stops and not way['contiguous_transcripts']:
        return _not_ready(stops, {})
    return notes_run.run_notes(workspace, code, [number], scope=None if again else scope, regenerate=again or False, **way, **record['options'])


def _go_on(workspace, path, record, progress, way, *, resume=None, scope=None, fresh=False, chosen={}):
    """Every lesson that is left, until one stops. The one of `resume` comes first. `chosen`: what is asked now, and was not before."""
    mine, todo, several, last = fresh, sorted(_left(workspace, record), key=lambda lecture: record['jobs'][lecture] != resume), len(record['lectures']) > 1, None
    while todo:
        lecture, job, earlier = todo[0], record['jobs'][todo[0]], last

        def observer(stage, detail=None, where={'lecture_id': lecture, 'position': record['lectures'].index(lecture) + 1, 'total': len(record['lectures'])}):
            if progress:
                progress(stage, {**(detail or {}), **(where if several else {})})
        try:
            if several:  # From now on a stop is about this job.
                observer('PREPARING', {'batch_id': job, 'lectures': [lecture]})
            last = _write(workspace, record, lecture, resume, scope, fresh, chosen, progress=observer, **way)
        except KeyboardInterrupt as error:
            if several and not hasattr(error, 'notes_stop'):
                error.notes_stop = notes_outcome.stop(workspace, job, 'interrupted', lectures=[lecture])
            raise
        except (WorkflowError, PublicationError, OSError, ValueError) as error:
            if not several:
                raise
            reason = notes_outcome.cause(error)
            last = _not_ready([_away(lecture, error.code, said(error))], {}) if isinstance(error, Refusal) and _refused(workspace, lecture) else {'batch_id': job, 'status': 'STOPPED', 'stop': notes_outcome.stop(
                workspace, job, reason, lectures=[lecture], said=said(error) if reason in {'stopped', 'text_elsewhere'} else None)}
        fresh = False
        if several and (last.get('stop') or {}).get('code') == 'text_elsewhere':
            last = _not_ready([_away(lecture, 'TEXT_ELSEWHERE', (last.get('problem') or last['stop'])['message'])], {})
        if several and last['status'] == 'ALREADY_RUNNING':  # The window that writes it has a request of its own: this is about ours.
            last = {**last, 'stop': notes_outcome.stop(workspace, job, 'already_running', lectures=[lecture], record=record)}
        if last['status'] == 'NEEDS_TRANSCRIPT' and several:  # Its text has gone away since: the others do not wait for it.
            record['waiting'] += last['lessons_needing_preparation']
            todo.remove(lecture)
            last = earlier if record['done'] else _not_ready(record['waiting'], {})
            continue
        if last['status'] == 'SOURCE_BOUNDARY' and record['done']:
            record.update(boundary=last['warnings'], lectures=list(record['done']))
            todo = []
            break
        if last['status'] not in {*SETTLED, 'INCOMPLETE_ANSWER'}:
            break
        settled = [one for one in todo if record['jobs'][one] == job]
        for one in settled:
            record['done'][one] = {key: last[key] for key in ('batch_id', 'status', 'warnings', 'incomplete', 'publication', 'delivery', 'reused') if key in last}
        _keep(path, record)
        todo = [one for one in todo if one not in settled]
        if todo and last.get('incomplete') and not last.get('reused'):
            # The next one would leave out what this one never explained: the student says how to go on.
            reasons = [row['reason'].removesuffix(notes_outcome.WHOLE).strip() for row in last['incomplete']]
            last = {**last, 'status': 'INCOMPLETE_ANSWER', 'stop': notes_outcome.stop(
                workspace, job, whole_lesson.CODE, lectures=settled, said=' '.join([notes_outcome.CAUSES[whole_lesson.CODE], *reasons]))}
            break
    if several or record['waiting'] or last is None:
        last = _together(workspace, record, last, bool(todo))
    else:
        last = {**last, **record['known']}
    if todo and mine and last['status'] == 'ALREADY_RUNNING':
        path.unlink(missing_ok=True)  # What is left belongs to the request that is writing.
    if not todo:
        path.unlink(missing_ok=True)
        for other, old in _records(workspace, path.name.rsplit('-', 1)[0]):
            if not _left(workspace, old):
                other.unlink(missing_ok=True)  # Stopped, and written since by another request.
    return last


def _away(lecture, code, message):
    return {'lecture_id': lecture, 'reason': code, 'message': message, 'provider_invoked': False, 'asr_started': False}


def _together(workspace, record, last, stopped):
    """The result of a request for several lessons: the fields of one, about all of them."""
    done, known, waiting = list(record['done'].values()), record['known'], record['waiting']
    last = {key: value for key, value in (last or done[-1]).items() if key != 'reused' or all(row.get('reused') for row in done)}
    publication = _for_approval(workspace, record) or next((row['publication'] for row in reversed(done) if (row.get('publication') or {}).get('output')), {})
    conflicts = {lecture: why for row in done for lecture, why in ((row.get('publication') or {}).get('conflicts') or {}).items()}
    warnings = [*record.get('boundary', []), *(warning for row in done for warning in row.get('warnings', [])),
                *({'lecture_id': row['lecture_id'], 'code': 'not_ready', 'reason': row['message']} for row in waiting)]
    incomplete = [half for row in done for half in row.get('incomplete', [])]
    statuses = {row['status'] for row in done}
    status = (last['status'] if stopped or not done or last['status'] == 'INCOMPLETE_ANSWER' or statuses == {'PERSONAL_CONTENT_CONFLICT'} else
              'AWAITING_APPROVAL' if publication.get('status') == 'AWAITING_APPROVAL' else
              'PARTIALLY_PUBLISHED' if statuses & {'PERSONAL_CONTENT_CONFLICT', 'PARTIALLY_PUBLISHED'} else 'COMPLETED_WITH_WARNINGS' if warnings else 'COMPLETED')
    lectures = sorted(record['lectures'], key=_number)
    asked = sorted({*record['jobs'], *(row['lecture_id'] for row in waiting)}, key=_number)
    return {**last, 'requested_lectures': asked, **known, 'status': status, 'lectures': lectures, 'warnings': _once(warnings),
            'delivery': {**(last.get('delivery') or {}), 'files': _once(file for row in done for file in (row.get('delivery') or {}).get('files', []))},
            'publication': {**publication, **({'conflicts': conflicts} if conflicts else {})},
            **({'incomplete': _once(incomplete)} if incomplete else {}), **({'lessons_needing_preparation': waiting} if waiting else {})}


def _once(rows):
    return list({batch._hash(row): row for row in rows}.values())


def _for_approval(workspace, record):
    """One Word to approve, with every lesson of the request that waits for it: each was prepared without the others."""
    from .course_update import update_course
    lectures = [lecture for lecture, row in record['done'].items() if row['status'] == 'AWAITING_APPROVAL'
                and notes_scope.writer(workspace, lecture) == row['batch_id'] and not notes_scope.declined(workspace, lecture)
                and not _load_candidate(workspace, lecture)[0].get('published_to_word')]
    if len(lectures) > 1:
        return notes_run._local_word(lambda: update_course(workspace, sorted(lectures, key=_number), timeout_seconds=900), lambda *_: None)
    return next((record['done'][lecture]['publication'] for lecture in lectures), None)


def _nothing_to_do(workspace, code, lecture, scope, parts):
    """What the plan says about a lesson that is in the Word and up to date."""
    assert_generation_allowed(workspace, code, _number(lecture))
    return {'status': 'PLANNED', 'warnings': [row for row in parts if row['lecture_id'] == lecture], **notes_scope.asked(workspace, [lecture], scope)}


def plan(workspace, course, numbers=None, *, resume=None, regenerate=False, contiguous_transcripts=False, **options):
    """What `run` would do, without doing it. `requests`: how many times it would call the agent."""
    code, options = course.upper(), {key: options.get(key) for key in OPTIONS}
    if resume:
        planned = notes_run.run_notes(workspace, code, None, resume=resume, plan_only=True, **options)
        going_on = notes_outcome.stop(workspace, resume, 'interrupted')
        return {**planned, 'lectures': going_on['lectures'], 'requests': going_on['requests']}
    lectures = _asked(workspace, code, sorted(set(numbers or ())), contiguous_transcripts)
    stops, scope = notes_sources.request(workspace, code, [_number(lecture) for lecture in lectures], instructions=options['instructions'],
                                         regenerate=regenerate, contiguous=contiguous_transcripts, plan_only=True)
    parts = notes_sources.left_out(workspace, lectures) + same_lecture.warnings(workspace, lectures)  # Once: they look at the whole course.
    # Nothing is planned for a lesson that is finished. The last one is planned anyway: the model, the course and the rest come from there.
    finished = () if contiguous_transcripts or not scope else [
        lecture for lecture in lectures[:-1] if lecture in scope['done'] and notes_scope.delivered(workspace, notes_scope.writer(workspace, lecture))]
    plans = [_nothing_to_do(workspace, code, lecture, scope, parts) if lecture in finished else
             notes_run.run_notes(workspace, code, [_number(lecture)], scope=scope, parts=parts, regenerate=regenerate,
                                 contiguous_transcripts=contiguous_transcripts, plan_only=True, **options) for lecture in lectures]
    ask = next((row for row in plans if row['status'] == 'EARLIER_ANSWER'), None)
    together = {key: _once(item for row in plans for item in row.get(key) or [])
                for key in ('requested_lectures', 'already_in_word', 'rewritten', 'not_compared', 'incomplete', 'saved_work', 'warnings', 'lessons_needing_preparation')
                if any(key in row for row in plans)}
    result = {**plans[-1], **(ask or {}), **together, 'lectures': lectures}
    free = {*result.get('already_in_word', []), *(lecture for work in result.get('saved_work', []) for lecture in work['lectures'])}
    if not contiguous_transcripts and not ask:
        found = [*(row['lecture_id'] for row in result.pop('lessons_needing_preparation', [])), *(scope['changed'] if scope else ())]
        rows = notes_sources.unread(workspace, [lecture for lecture in found if lecture not in free], stops)
        result.update({'status': 'NEEDS_PREPARATION', 'lessons_needing_preparation': rows} if rows else {'status': 'PLANNED'})
    return {**result, 'requests': len({*lectures} - free - {row['lecture_id'] for row in stops})}
