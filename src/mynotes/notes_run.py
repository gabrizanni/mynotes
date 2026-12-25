"""A synchronous notes request owns its work through Word delivery.

The conversational agent selects intent and sources. This controller, rather
than the chat's next turn, performs technical recovery, Word builds and update.
It never starts ASR, changes a model, or retries a successful model response.
"""
from __future__ import annotations

from contextlib import ExitStack, contextmanager
from copy import deepcopy
from dataclasses import asdict
from . import file_lock
import json
import os
from pathlib import Path
import subprocess
import time

from . import batch, notes_outcome, notes_scope, whole_lesson
from .models import learn_default
from .note_files import missing_course_place
from .publication import PublicationError, _load_candidate
from .refusals import said
from .review_points import summary
from .utils import file_sha256
from .workflow import NewGenerationNeeded, WorkflowError, parse_lecture_id, settle_database


@contextmanager
def _request_lock(root):
    root.mkdir(parents=True, exist_ok=True)
    with (root / '.notes.lock').open('a+') as lock:
        try:
            file_lock.flock(lock.fileno(), file_lock.LOCK_EX | file_lock.LOCK_NB)
        except BlockingIOError as error:
            raise WorkflowError('Questi appunti sono già in lavorazione: non ne ho avviati altri.') from error
        try:
            yield
        finally:
            file_lock.flock(lock.fileno(), file_lock.LOCK_UN)


def _candidate_hash(path):
    payload = json.loads(path.read_text())
    payload['published_to_word'] = False
    payload.pop('published_path', None)
    payload.pop('published_hash', None)
    return batch._hash(payload)


def _current_batch(workspace, lectures):
    """The request that wrote the notes these lessons have now: a new version has its own."""
    try:
        names = {json.loads((workspace.runs_dir / lecture / 'lecture_notes.candidate.json').read_text())['batch_id'] for lecture in lectures}
        name, = names
        return name if batch.load_batch_manifest(workspace, name)['lectures'] == lectures else None
    except (OSError, ValueError, KeyError, TypeError, WorkflowError):
        return None


def current_job(workspace, lectures):
    return _current_batch(workspace, lectures) or batch.job_name(lectures)


def _valid_files(files):
    from .batch_documents import usable
    return bool(files) and all(usable(row) for row in files)


def _transcript_boundary(workspace, lectures):
    """Declared partial coverage is a boundary, never infer completeness from length."""
    usable, warnings = [], []
    for lecture in lectures:
        path = workspace.runs_dir / lecture / 'source_pack.json'
        try:
            pack = json.loads(path.read_text())
        except (OSError, ValueError):
            return usable, warnings + [{'lecture_id': lecture, 'code': 'MISSING_SOURCE_PACK'}]
        turns = [row for row in pack.get('evidence', []) if str(row.get('id', '')).startswith('T')]
        if not turns:
            return usable, warnings + [{'lecture_id': lecture, 'code': 'MISSING_TRANSCRIPT'}]
        # Only explicit source metadata can prove a known coverage loss. Plain
        # TXT remains usable, but its length is not an audio completeness test.
        descriptors = [pack, pack.get('transcript', {}), pack.get('transcription', {}),
                       *pack.get('sources', [])]
        from .sourcepack import _recording_coverage
        descriptors.extend(_recording_coverage(workspace, Path(row['path'])) or {}
                           for row in pack.get('sources', []) if row.get('role') == 'imported_transcript')
        partial = any(isinstance(row, dict) and (
            row.get('partial') is True or row.get('coverage_complete') is False
            or row.get('coverage_warning') or row.get('coverage_warnings')) for row in descriptors)
        if partial:
            return usable, warnings + [{'lecture_id': lecture, 'code': 'PARTIAL_TRANSCRIPT',
                                       'message': 'La registrazione di questa lezione è incompleta: mi fermo alla precedente.'}]
        usable.append(lecture)
    return usable, warnings


def _local_word(operation, progress):
    """One local retry for a timeout/temporary IO error, never content validation."""
    for attempt in range(2):
        try:
            return operation()
        except (OSError, subprocess.TimeoutExpired, PublicationError) as error:
            transient = isinstance(error, (OSError, subprocess.TimeoutExpired)) or any(
                marker in str(error).lower() for marker in ('timed out', 'timeout', 'temporarily unavailable'))
            if attempt or not transient:
                raise
            progress('LOCAL_WORD_RETRY', {'reason': str(error), 'provider_invoked': False})


def _generate_with_local_recovery(workspace, code, numbers, resume, kwargs, adapter, autonomy, emit, review_defects=None, reference_review=None, leave_out=None):
    """A technical local recovery may continue; provider errors never enter a retry loop."""
    for local_attempt in range(2):
        try:
            return batch.generate_batch(workspace, code, numbers, batch_id=resume,
                provider_adapter=adapter, repair_missing=True, build_word=kwargs.get('progressive_protocol')!=3,
                word_mode='standalone', autonomous_organization=autonomy, review_defects=review_defects, reference_review=reference_review, leave_out=leave_out, **kwargs)
        except PublicationError as error:
            transient = any(marker in str(error).lower() for marker in ('timeout', 'timed out', 'temporarily unavailable'))
            if local_attempt or not transient:
                raise
            emit('LOCAL_WORD_RETRY', {'reason': str(error), 'provider_invoked': False})
        except WorkflowError:
            if local_attempt or kwargs.get('progressive_protocol') in {2,3}:
                raise
            # This diagnosis cannot call a provider or alter a retained attempt.
            # Apply only a certified, complete locally recoverable result.
            from .local_recovery import recover_batch
            identifier = resume or code + '-' + batch._hash([f'{code}-L{n:02d}' for n in numbers])[:12]
            diagnosis = recover_batch(workspace, identifier)
            if not any(row.get('status') == 'LOCALLY_RECOVERABLE' for row in diagnosis.get('lessons', [])):
                raise
            emit('RECOVERING_LOCALLY', {'provider_invoked': False, 'diagnosis': diagnosis})
            recover_batch(workspace, identifier, apply=True)
    raise WorkflowError('Local recovery did not reach a resumable checkpoint')


def run_notes(workspace, course_code, lesson_numbers=None, *, resume=None, provider=None,
              quality=None, instructions=None, image_limit=None, selection=None,
              budgets=None, speaker_focus=None, context_lessons=None, plan_only=False,
              contiguous_transcripts=False, provider_adapter=None, progress=None, review_defects=None, regenerate=False, reference_review=None, scope=None, parts=None):
    """One job, from its sources to the Word: a lesson, or the lessons of a job saved when several shared one request.

    What a student asks goes through `notes_chain`. `scope` is what `notes_sources.request` found before it read the files
    again, and `parts` what `left_out` and `same_lecture` found for all the lessons of a plan.
    `regenerate` can be the name of the new writing, for a request that may stop and go on.
    """
    if regenerate and resume:
        raise WorkflowError('--regenerate and --resume are mutually exclusive')
    if review_defects is not None and (not resume or plan_only):
        raise WorkflowError('Reviewed defects require --resume of an existing batch')
    if reference_review is not None and (not resume or plan_only or review_defects is not None):
        raise WorkflowError('Reference rectification requires --resume and cannot rewrite narrative defects')
    code = course_code.upper()
    if provider_adapter is None and not resume and not plan_only:
        learn_default(workspace.configuration_store().load(), provider)
    if isinstance(budgets, batch.BatchBudget):
        budgets = asdict(budgets)
    saved = batch.load_batch_manifest(workspace, resume) if resume else {}
    settle_database(workspace.database_path)
    if saved and saved['course_code'] != code:
        raise WorkflowError('Resume batch belongs to a different course')
    numbers = sorted(set(lesson_numbers or [int(l.rsplit('-L', 1)[1]) for l in saved.get('lectures', [])]))
    if not numbers:
        raise WorkflowError('Scegli almeno una lezione di cui scrivere gli appunti.')
    if saved and [f'{code}-L{n:02d}' for n in numbers] != saved['lectures']:
        raise WorkflowError('Resume preserves the original selected lessons; finish it before requesting another range')
    from .lesson_registry import assert_generation_allowed
    for number in numbers: assert_generation_allowed(workspace, code, number)
    original_lectures = [f'{code}-L{n:02d}' for n in numbers]
    from .notes_sources import PART_WARNINGS, left_out
    from .same_lecture import warnings as same_lecture
    boundary_warnings = left_out(workspace, original_lectures) + same_lecture(workspace, original_lectures) if parts is None else [
        row for row in parts if row['lecture_id'] in original_lectures]
    if contiguous_transcripts:
        if numbers != list(range(numbers[0], numbers[-1] + 1)):
            raise WorkflowError('A contiguous transcript request cannot skip lesson numbers')
        usable, partial = _transcript_boundary(workspace, original_lectures)
        boundary_warnings = boundary_warnings + partial
        if saved and usable != original_lectures:
            return {'status': 'SOURCE_BOUNDARY', 'batch_id': resume, 'lectures': usable,
                    'warnings': boundary_warnings, 'provider_invoked': False, 'published_to_word': False}
        numbers = [int(l.rsplit('-L', 1)[1]) for l in usable]
        if not numbers:
            return {'status': 'SOURCE_BOUNDARY', 'lectures': [], 'warnings': boundary_warnings,
                    'provider_invoked': False, 'published_to_word': False}
    def ask_first(batch_id):
        """Neither pay again nor pass off the ready answer as the one that was asked: the student chooses."""
        return {'batch_id': batch_id, 'lectures': original_lectures, 'status': 'EARLIER_ANSWER', 'provider_invoked': False,
                'published_to_word': False, 'warnings': boundary_warnings, 'stop': notes_outcome.stop(workspace, batch_id, 'earlier_answer'), **known}
    known = {}
    if (resume and saved.get('progressive_protocol') == 3 and notes_scope.other_request(saved, None, None, instructions, image_limit, speaker_focus, context_lessons)
            and notes_outcome.answer_saved(workspace.runs_dir / '_batches' / resume, saved['style'])):
        return ask_first(resume)
    if regenerate and (kept := notes_scope.kept_as_it_is(workspace, [f'{code}-L{n:02d}' for n in numbers])):
        known = {'rewritten': kept}
    if not saved and not regenerate and selection is None:
        # Pay only for what is missing: see notes_scope. A reviewed slide selection names its lessons on purpose.
        lectures = [f'{code}-L{n:02d}' for n in numbers]
        if not plan_only and scope is None:
            from .course_update import recover_interrupted
            recover_interrupted(workspace, code)  # The records say what is in the Word: settle them first.
        found = scope or dict(zip(('done', 'again'), notes_scope.scope(workspace, lectures, instructions)), changed={})
        known = {**notes_scope.asked(workspace, lectures, found), 'requested_lectures': original_lectures}
        done, again = known['already_in_word'], known['rewritten']
        if done == lectures:
            if not plan_only and not notes_scope.delivered(workspace, _current_batch(workspace, done)):
                return {**notes_scope.all_done(workspace, code, done), **known}
        else:
            todo = [lecture for lecture in lectures if lecture not in done]
            while todo and (work := notes_scope.saved_work(workspace, todo, provider, quality, instructions, image_limit, speaker_focus, context_lessons, changed=found['changed'])):
                if work.pop('other_request', False):
                    if any(row['code'] == 'instructions_changed' for row in again):
                        break  # That answer is in the Word already: the new instructions are the whole request.
                    return ask_first(work['batch_id'])
                known.setdefault('saved_work', []).append(work)
                known['rewritten'] = notes_scope.overdue(known['rewritten'], work)
                before = [{key: row[key] for key in ('lecture_id', 'code', 'reason')} for row in work.get('outdated', [])]
                if plan_only:
                    boundary_warnings = boundary_warnings + before
                else:
                    result = run_notes(workspace, code, resume=work['batch_id'], provider_adapter=provider_adapter, progress=progress)
                    if result['status'] not in {'COMPLETED', 'COMPLETED_WITH_WARNINGS', 'AWAITING_APPROVAL'}:
                        return {**result, **known}
                    if before:  # It says the same as `source_changed`, and what to do.
                        old = {row['lecture_id'] for row in before}
                        result['warnings'] = [row for row in result.get('warnings', []) if row['code'] != 'source_changed' or row['lecture_id'] not in old] + before
                        result['status'] = {'COMPLETED': 'COMPLETED_WITH_WARNINGS'}.get(result['status'], result['status'])
                    boundary_warnings = boundary_warnings + result.get('warnings', [])
                    # Deliver it before asking for the others: it costs nothing and an earlier lesson helps the next.
                todo = [lecture for lecture in todo if lecture not in work['lectures']]
            if not todo:
                return {**(result if not plan_only else {'status': 'PLANNED', **known['saved_work'][-1], 'warnings': boundary_warnings,
                        'provider_invoked': False, 'published_to_word': False}), **known}
            numbers = [parse_lecture_id(lecture)[1] for lecture in todo]
    if not saved and not regenerate:
        lectures = [f'{code}-L{n:02d}' for n in numbers]
        existing = current_job(workspace, lectures)
        if (workspace.runs_dir/'_batches'/existing/'manifest.json').is_file():
            saved = batch.load_batch_manifest(workspace, existing)
    # Explicit regeneration creates a distinct root; old candidates and guards stay intact.
    import uuid
    generation_id = (regenerate if isinstance(regenerate, str) else uuid.uuid4().hex) if regenerate else saved.get('generation_id')
    options = saved.get('request_options', {})
    kwargs = dict(provider=provider or saved.get('requested_model', {}).get('provider'),
                  quality=quality or saved.get('requested_model', {}).get('quality', 'standard'),
                  instructions=instructions if instructions is not None else options.get('instructions', ''),
                  image_limit=image_limit if image_limit is not None else options.get('image_limit'),
                  selection=selection if selection is not None else saved.get('selection'),
                  budgets=budgets if budgets is not None else saved.get('budgets'),
                  speaker_focus=speaker_focus or options.get('speaker_focus'),
                  context_lessons=context_lessons if context_lessons is not None else saved.get('context_lessons'),
                  writing_snapshot=saved if saved.get('course') and saved.get('style') else None,
                  progressive_protocol=saved.get('progressive_protocol') if saved else 3, generation_id=generation_id)
    # A settled legacy job keeps its exact historical writing request. New
    # requests integrate organization into the normal writing response.
    # Explicit complete requests migrate unfinished historical placement too;
    # generation retains and revalidates paid writing under a recorded revision.
    autonomy = bool(saved.get('autonomous_organization') or saved.get('organization_pending')) if saved else True
    if saved and autonomy:
        # Preserve completed paid portions of pre-joint jobs. This compatibility
        # path is never selected for a fresh request.
        kwargs['writing_snapshot']['organization_mode'] = saved.get('organization_mode', 'progressive_legacy')
    older = bool(resume) and saved.get('progressive_protocol') != 3
    try:
        plan = batch.plan_batch(workspace, code, numbers, autonomous_organization=autonomy, **kwargs)
    except WorkflowError:
        if not older:
            raise
        plan = {'status': 'STOPPED'}
    if older and plan['status'] != 'PLANNED':
        # A job of before 0.3 whose files, slides or choices are not those of then: it said to try again, every time.
        ended = {'batch_id': resume, 'lectures': original_lectures, 'status': 'STOPPED', 'warnings': boundary_warnings,
                 'stop': notes_outcome.stop(workspace, resume, 'older_version', lectures=original_lectures)}
        if not plan_only:
            path = workspace.runs_dir / '_batches' / resume / 'notes-run.json'
            batch._save(path, {**notes_scope.job_state(path), **ended})
        return {**ended, 'requests': 1, 'provider_invoked': False, 'published_to_word': False}
    if plan_only:
        # What the plan found in the sources is worth knowing before paying, not after.
        return {**plan, 'requested_lectures': original_lectures, 'warnings': boundary_warnings + [row for row in plan.get('warnings', []) if row.get('reason')],
                'provider_invoked': False, 'published_to_word': False, 'delivery': 'standalone_and_course_update', **known}
    finished = known.get('already_in_word') == original_lectures  # Whatever has moved since, no agent is asked.
    if plan['status'] != 'PLANNED' and finished:
        return {**notes_scope.all_done(workspace, code, original_lectures), **known}
    if plan['status'] != 'PLANNED':
        return {**plan, 'warnings': boundary_warnings, 'published_to_word': False, **known}
    # Keep only the fields that define writing, not progress or source revisions.
    kwargs['writing_snapshot'] = {key: plan[key] for key in ('course_code', 'lectures', 'course', 'style', 'requested_model')}
    if plan.get('organization_mode'):
        kwargs['writing_snapshot']['organization_mode'] = plan['organization_mode']
    if plan.get('risk_policy_version'):
        kwargs['writing_snapshot']['risk_policy_version'] = plan['risk_policy_version']
    root = workspace.runs_dir / '_batches' / (resume or plan['batch_id'])
    state_path = root / 'notes-run.json'
    observer = progress or (lambda *_: None)
    identity = {'batch_id': root.name, 'lectures': plan['lectures']}
    with ExitStack() as held:
        try:
            held.enter_context(_request_lock(root))
        except WorkflowError as error:
            if notes_outcome.cause(error) != 'already_running':
                raise
            return {**identity, **known, 'status': 'ALREADY_RUNNING', 'provider_invoked': False, 'published_to_word': False,
                    'stop': notes_outcome.stop(workspace, root.name, 'already_running', lectures=plan['lectures'])}
        previous = notes_scope.job_state(state_path)
        if reference_review is not None and previous.get('generation_complete'):
            raise WorkflowError('Reference rectification is only for stopped jobs before delivery')
        state = {**previous, 'batch_id': resume or plan['batch_id'], 'lectures': plan['lectures'],
                 'requested_lectures': original_lectures, 'pid': os.getpid(),
                 'warnings': list({batch._hash(w): w for w in boundary_warnings + [row for row in previous.get('warnings', []) if row.get('code') not in PART_WARNINGS]}.values()),
                 'model': plan['requested_model'], 'scope_fingerprint': batch._hash({
                     'sources': plan['sources'], 'requested': plan['requested_model'], 'style': plan['style'],
                     'course': plan['course'], 'context_sources': plan.get('context_sources', {}),
                     'selection': kwargs['selection'], 'autonomy': autonomy})}
        state.pop('stop', None)
        state.update(known)
        # What each lesson had when this job began. One that got other notes from a later job is left as it is.
        state.setdefault('replaces', {lecture: notes_scope.writer(workspace, lecture) for lecture in plan['lectures']} if not previous else {})
        newer = {} if previous.get('status') in {'COMPLETED', 'COMPLETED_WITH_WARNINGS'} else {
            lecture: 'Questa lezione è stata scritta di nuovo da un lavoro più recente.' for lecture, before in state['replaces'].items()
            if notes_scope.writer(workspace, lecture) not in (before, root.name)}
        if newer:
            state['unwritten'] = {**state.get('unwritten', {}), **newer}
        if previous and previous.get('scope_fingerprint') != state['scope_fingerprint'] and not finished:
            # A newly reviewed selection is legitimate, but the old completion
            # cannot certify it; batch resume must revalidate retained writing.
            state.pop('generation_complete', None)
            state.pop('delivery', None)
            state.pop('candidate_hashes', None)
            state.pop('unwritten', None)

        def written():
            """The requested lessons that have notes: the model can leave one out."""
            return [lecture for lecture in plan['lectures'] if lecture not in state.get('unwritten', {})]

        stage_started = time.monotonic()
        stage_wall = time.time()
        current_stage = None
        def emit(stage, detail=None):
            nonlocal stage_started, stage_wall, current_stage
            now = time.monotonic()
            if current_stage is not None:
                state.setdefault('timeline', []).append({'phase': current_stage,
                    'started_at_epoch': stage_wall, 'ended_at_epoch': time.time(),
                    'elapsed_seconds': now - stage_started,
                    'scope': 'controller wall time; nested provider/Word receipts are not additive'})
            stage_started, stage_wall, current_stage = now, time.time(), stage
            state.update(status=stage, updated_at=time.time(), activity=detail or {})
            batch._save(state_path, state)
            observer(stage, {**identity, **(detail or {})})

        try:
            observed=root/'observed-review'
            if (review_defects is None and (previous.get('observed_defects_unresolved') or
                    (previous.get('status')=='NEEDS_REVIEW' and previous.get('problem',{}).get('failed_phase')=='REVIEWING_OBSERVED_DEFECTS'))):
                raise WorkflowError('NEEDS_REVIEW: observed textual defect remains unresolved; ordinary resume cannot certify the previous Word')
            if observed.joinpath('intent.json').exists():
                intent=json.loads((observed/'intent.json').read_text())
                if review_defects is not None and intent['review']!=review_defects:
                    raise WorkflowError('Observed review already recorded; no additional automatic round')
                if not observed.joinpath('committed.json').exists() and review_defects is None:
                    raise WorkflowError('NEEDS_REVIEW: observed defects have an unfinished review; preserved Word is not a new verified delivery')
                if observed.joinpath('committed.json').exists():
                    for lecture in written():_load_candidate(workspace,lecture)
                    if review_defects is not None:review_defects=None
            from .publication import word_renderer_hash
            from .course_update import CourseWordMissing, CourseWordNotWritable, recover_interrupted, update_course
            recover_interrupted(workspace, code)
            if not written():
                emit('COMPLETED')  # Nothing of this job is still wanted: every lesson has later notes.
                return deepcopy({**state, 'reused': True, 'provider_invoked': False})
            if (state.get('delivery') and state['delivery'].get('renderer_hash') != word_renderer_hash()):
                # Rebuild Word locally; preserve certified notes and model work.
                state.pop('delivery', None)
            if state.get('generation_complete') and (root/'reference-review.json').exists():
                for lecture in written():
                    _load_candidate(workspace, lecture)
            if (review_defects is None and previous.get('status') in {'COMPLETED', 'COMPLETED_WITH_WARNINGS'} and state.get('generation_complete')
                    and state.get('delivery') and _valid_files(state['delivery'].get('files', []))
                    and previous.get('publication', {}).get('renderer_hash') == word_renderer_hash()
                    and previous.get('publication', {}).get('output')
                    and Path(previous['publication']['output']).is_file()
                    and file_sha256(Path(previous['publication']['output'])) == previous['publication'].get('output_hash')):
                if previous.get('problem'):
                    previous.setdefault('resolved_problems', []).append({
                        **previous.pop('problem'), 'resolved_at_epoch': time.time()})
                    batch._save(state_path, previous)
                return {**previous, 'warnings': state['warnings'], **known, 'reused': True, 'provider_invoked': False}
            reusable = review_defects is None and bool(state.get('generation_complete')) and not newer
            if review_defects is not None:
                state.pop('delivery', None)
            if reusable:
                from .batch_recovery import batch_status
                reusable = all(row['content_validated'] for row in batch_status(workspace, state['batch_id'])['lessons'] if row['lecture_id'] in written())
            for lecture in written():
                if not reusable:
                    break
                path = workspace.runs_dir / lecture / 'lecture_notes.candidate.json'
                reusable = path.is_file() and _candidate_hash(path) == state.get('candidate_hashes', {}).get(lecture) and batch.receipt_intact(path)
                if reusable:
                    _load_candidate(workspace, lecture)
            if not reusable and finished:
                return {**notes_scope.all_done(workspace, code, original_lectures), **known}
            if not reusable:
                if review_defects is not None and plan.get('progressive_protocol')==2:
                    emit('REVIEWING_OBSERVED_DEFECTS', {'whole_writing_restarted':False})
                    from .reviewed_revision import review_saved
                    generated=review_saved(workspace, state['batch_id'], review_defects)
                else:
                    emit('GENERATING', {'next_action': 'recover_saved_work_before_provider'})
                    generated = _generate_with_local_recovery(workspace, code, numbers, resume,
                        kwargs, provider_adapter, autonomy, emit, review_defects, reference_review, newer)
                state['generation'] = {'status': generated['status'], 'fingerprint': generated.get('fingerprint')}
                if generated['status'] != 'CANDIDATE_READY':
                    emit(generated['status'], generated.get('problem'))
                    return deepcopy(state)
                state['generation_complete'] = True
                state['unwritten'] = generated.get('unwritten', {})
                state['pending_course_slides'] = generated.get('pending_course_slides', [])
                state.pop('observed_defects_unresolved',None)
                hashes = {l: _candidate_hash(workspace.runs_dir / l / 'lecture_notes.candidate.json') for l in written()}
                if hashes != state.get('candidate_hashes'):
                    state.pop('delivery', None)  # Written from other notes.
                state['candidate_hashes'] = hashes
                # Validation has just looked at the whole answer: older rows are stale.
                state['warnings'] = boundary_warnings + generated.get('warnings', [])
            emit('BUILDING_WORD')
            if not _valid_files(state.get('delivery', {}).get('files', [])):
                from .batch_documents import build_batch_documents
                state['delivery'] = _local_word(lambda: build_batch_documents(workspace, state['batch_id'], mode='both'), emit)
                manifest=batch.load_batch_manifest(workspace,state['batch_id'])
                manifest['word_candidates']={row['lecture_id']:{'path':row['path'],'sha256':row['sha256'],
                    'mode':'standalone','renderer_hash':state['delivery']['renderer_hash'],
                    'source_candidate_content_hash':batch._candidate_digest(workspace.runs_dir/row['lecture_id']/'lecture_notes.candidate.json')}
                    for row in state['delivery']['files'] if row['kind']=='standalone'}
                batch._save(root/'manifest.json',manifest)
            emit('UPDATING_WORD')
            before_publish = None
            if plan.get('progressive_protocol') == 2 and plan['requested_model']['quality'] == 'revisione':
                from .agy_progressive import audit_document
                before_publish = lambda built: audit_document(plan, built)
            try:
                result = _local_word(lambda: update_course(workspace, written(), timeout_seconds=900,
                    **({'before_publish':before_publish} if before_publish else {})), emit)
            except CourseWordMissing as error:
                # Never replaced by an empty one. The lesson has its own Word; resuming adds it once the file is back.
                result = {'status': 'COURSE_WORD_MISSING', 'lectures': written(), 'reason': str(error), 'published_to_word': False, 'code': error.code,
                          'review_points': [{'code': 'course_word_missing', 'reason': 'Il Word del corso non si apre. Gli appunti sono nel Word della lezione: '
                                             'aggiusta il file (se Word lo apre, salvalo di nuovo come «Documento di Word») e premi Riprendi, '
                                             'oppure spostalo e ripristina il Word del corso.'
                                             if error.code == 'course_word_unreadable' else f'{absent} Gli appunti sono nel Word della lezione: quando torna, premi Riprendi.'
                                             if (absent := missing_course_place(workspace, code)) else
                                             'Non trovo più il Word del corso. Gli appunti sono nel Word della lezione: '
                                             'rimetti il file dov’era e premi Riprendi, oppure ripristina il Word del corso.'}]}
            except OSError as error:
                if error.errno not in notes_outcome.DENIED:
                    raise
                raise CourseWordNotWritable(str(error)) from error
            state['publication'] = result
            worse = [lecture for lecture, why in (result.get('conflicts') or {}).items() if why[0].get('code') == whole_lesson.CODE]
            halfway = notes_scope.incomplete(workspace, written())
            for row in halfway:
                if row['lecture_id'] in worse:
                    row['kept'] = True
                    row['reason'] = f"{row['reason'].removesuffix(notes_outcome.WHOLE)}{whole_lesson.KEPT} {notes_outcome.WHOLE}"
            state.pop('incomplete', None)
            if halfway:
                state['incomplete'] = halfway
            from .batch_documents import edited_elsewhere
            # The document exists: only what concerns its content is still worth reading.
            state['warnings'] = summary([row for row in state['warnings'] if not row.get('word')
                    and row.get('code') not in {'UNVERIFIED_MODEL_LIMITS', 'personal_edits_kept', 'edited_word_kept', 'course_word_missing', whole_lesson.CODE}]
                + [{key: row[key] for key in ('lecture_id', 'code', 'reason')} for row in halfway]
                + state['delivery'].get('review_points', []) + result.get('review_points', [])
                + [{'lecture_id': lecture, 'code': 'personal_edits_kept', 'reason':
                    {'not_ours': 'Questa lezione era già nel Word del corso e MyNotes non può distinguere il suo testo dal tuo: l’ha lasciata com’era.',
                     'marks': 'Nel Word del corso MyNotes non trova più dove comincia e finisce questa lezione, per esempio perché è stata copiata due volte: '
                              'l’ha lasciata com’era. Per aggiornarla lascia una copia sola, oppure cancellala, e chiedi di nuovo gli appunti.',
                     'another_lesson': 'Nel Word del corso, sotto questo numero, c’è ancora quello che può essere un’altra lezione, con modifiche tue: MyNotes l’ha lasciato '
                                       'com’era. Copia ciò che ti serve, cancellalo dal Word e chiedi di nuovo gli appunti.'}
                    .get(why[0].get('code'), 'Nel Word del corso questa lezione contiene modifiche tue e non è stata toccata.')
                    + ' La versione nuova è nel Word della singola lezione.'} for lecture, why in (result.get('conflicts') or {}).items() if lecture not in worse]
                + edited_elsewhere(workspace, written(), state['delivery']['files']))
            if state.get('problem'):
                state.setdefault('resolved_problems', []).append({
                    **state.pop('problem'), 'resolved_at_epoch': time.time()})
            if result['status'] in {'PUBLISHED', 'SKIPPED'}:
                target = Path(result.get('output', result.get('target', '')))
                if target.is_file():
                    state['publication'].update(output=str(target), output_hash=file_sha256(target), renderer_hash=word_renderer_hash())
                emit('COMPLETED_WITH_WARNINGS' if state['warnings'] else 'COMPLETED')
            else:
                # Review preference and personal conflicts are genuine external
                # choices, never silently override them to display completion.
                if result['status'] == 'COURSE_WORD_MISSING':
                    state['stop'] = notes_outcome.stop(workspace, root.name, result['code'])
                if worse and len(worse) == len(result.get('conflicts') or {}) and result['status'] == 'PERSONAL_CONTENT_CONFLICT':
                    result['status'] = 'INCOMPLETE_ANSWER'
                    state['stop'] = notes_outcome.stop(workspace, root.name, whole_lesson.CODE, lectures=worse,
                                                       said=' '.join([notes_outcome.CAUSES[whole_lesson.CODE],
                                                           *(whole_lesson.said(_load_candidate(workspace, l)[0]['notes']) for l in worse), whole_lesson.KEPT]))
                for lecture in worse if result['status'] != 'AWAITING_APPROVAL' else ():  # An approval checks the notes it was built from.
                    whole_lesson.bring_back(workspace, lecture)
                emit(result['status'], {'published_to_word': result.get('published_to_word', False)})
            return deepcopy(state)
        except Exception as error:  # A saved job never stays on GENERATING because of an error nobody foresaw.
            if 'NEEDS_REVIEW' in str(error) and (current_stage=='REVIEWING_OBSERVED_DEFECTS' or state.get('observed_defects_unresolved')):
                state['observed_defects_unresolved']=True
            reason = notes_outcome.cause(error)
            if older and reason in {'stopped', 'no_answer'}:
                reason = 'older_version'
            state['problem'] = {'kind': type(error).__name__, 'code': reason, 'message': said(error), 'detail': str(error),
                                'saved_content_preserved': True, 'failed_phase': state.get('status'),
                                # Resuming a spent writing only repeats this error.
                                'next_action': f'mynotes notes {code} ' + (
                                    f"--lessons {','.join(str(parse_lecture_id(v)[1]) for v in state['lectures'])} --regenerate"
                                    if isinstance(error, NewGenerationNeeded) else f'--resume {state["batch_id"]}')}
            # Batch owns all provider retry accounting; the controller never
            # wraps an exhausted/failed model call in another retry loop.
            try:
                current = batch.load_batch_manifest(workspace, state['batch_id'])
                status = current.get('status', 'STOPPED')
                state['problem']['batch_problem'] = current.get('problem')
            except (WorkflowError, OSError):
                status = 'STOPPED'
            state['stop'] = notes_outcome.stop(workspace, root.name, reason, lectures=state['lectures'],
                                               said=str(error) if reason == 'text_elsewhere' else None)
            try:
                emit('NEEDS_REVIEW' if 'NEEDS_REVIEW' in str(error) else (status if status not in {'RUNNING', 'CANDIDATE_READY', 'PLANNED'} else 'STOPPED'))
            except OSError:
                pass  # The disk is still full: this cannot be saved, but the student is told all the same.
            return deepcopy(state)
        except KeyboardInterrupt as error:
            state['stop'] = error.notes_stop = notes_outcome.stop(workspace, root.name, 'interrupted')
            emit('INTERRUPTED', {'saved_content_preserved': True, 'answer_saved': state['stop']['answer_saved'], 'stop': state['stop']})
            raise
