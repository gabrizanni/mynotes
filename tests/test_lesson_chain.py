"""Lessons asked together are written one at a time, each knowing the ones before it, and nothing is paid twice.

One row, one case: how many times the agent is called, what the Word has, and what the app is told. The adapters, the
engine and the Word files are the real ones; the agent is tests/student_agent.py.
"""
import json
import os
from pathlib import Path
import subprocess

from docx import Document
import pytest

from mynotes import batch, batch_documents, course_update, generation_budget, lesson_registry, notes_chain, notes_scope, notes_sources, providers, publication
from mynotes.batch_recovery import batch_status
from mynotes.course_restore import restore_course_word
from mynotes.note_files import handout_path
from mynotes.refusals import told
from mynotes.utils import atomic_json_write
from mynotes.workflow import WorkflowError
from serve_helpers import Client
from student_helpers import Student, plain, section
from test_paid_answer_survives import reword
from test_stops_and_resumes import DONE, Desk, kill, left_running, seen, stop_after_the_answer
from test_students_words_survive import new_computer
from test_words_for_students import JARGON

pytestmark = pytest.mark.skipif(os.name == 'nt', reason='the stand-in agent is a POSIX script')
STAGES = {'PREPARING', 'GENERATING', 'BUILDING_WORD', 'UPDATING_WORD', 'COMPLETED', 'COMPLETED_WITH_WARNINGS'}


def names(numbers):
    return [f'OPS-L{number:02d}' for number in numbers]


class Course(Desk):
    """Four lessons with their own transcripts; the slides are of the first one."""
    def __init__(self, root, monkeypatch):
        super().__init__(root, monkeypatch)
        for number in (3, 4):
            self.lesson(number)

    def lesson(self, number, slides=False):
        pack = json.loads((self.ws.runs_dir / f'OPS-L{1 if slides else 2:02d}/source_pack.json').read_text())
        lecture = f'OPS-L{number:02d}'
        pack.update(lecture_id=lecture, course={**pack['course'], 'lesson_number': number})
        for row in pack['evidence']:
            if row['id'] == 'T001':
                row['text'] = f'Complete transcript for distinct lecture {number} topics.'
        atomic_json_write(self.ws.runs_dir / lecture / 'source_pack.json', pack)

    def does(self, *plan):
        super().does(*plan)
        (self.agent / 'asked').write_text('')

    def asked(self):
        return [json.loads(line) for line in (self.agent / 'asked').read_text().splitlines()]

    def ask(self, numbers=None, **options):
        self.said = []
        return notes_chain.run(self.ws, 'OPS', numbers, progress=lambda stage, detail: self.said.append((stage, detail)), **options)

    def plan(self, numbers=None, **options):
        return notes_chain.plan(self.ws, 'OPS', numbers, **options)

    def go_on(self, stop):
        """What the app calls for `next`, whatever the lesson."""
        assert stop['next'] in {'resume', 'regenerate'} and plain(stop['message']) and not JARGON.search(stop['message'])
        numbers = [int(lecture[-2:]) for lecture in stop['lectures']]
        return self.ask(numbers, resume=stop['batch_id']) if stop['next'] == 'resume' else self.ask(numbers, regenerate=True)

    def in_word(self):
        """The lessons in the course Word, in its order; each is there once."""
        path = handout_path(self.ws.configuration_store().load()['courses'][0], self.ws)
        lines = [p.text for p in Document(path).paragraphs] if path.is_file() else []
        found = [f'OPS-L{number:02d}' for line in lines for number in range(1, 10) if f'how OPS-L{number:02d} settles' in line]
        assert len(found) == len(set(found))
        return found


@pytest.fixture
def desk(tmp_path, monkeypatch):
    desk = Course(tmp_path, monkeypatch)
    yield desk
    assert not left_running(desk)


def test_three_lessons_are_three_requests_and_each_knows_the_ones_before(desk):
    plan = desk.plan([1, 2, 3])
    assert (plan['status'], plan['requests'], plan['lectures']) == ('PLANNED', 3, names([1, 2, 3])) and desk.calls() == 0
    result = desk.ask([3, 1, 2])
    assert result['status'] in DONE and 'stop' not in result and desk.calls() == 3
    assert desk.in_word() == names([1, 2, 3]) == result['lectures']
    assert [row['lessons'] for row in desk.asked()] == [[lecture] for lecture in names([1, 2, 3])]
    assert [list(row['earlier']) for row in desk.asked()] == [[], names([1]), names([1, 2])]
    assert all('how OPS-L01 settles' in row['earlier']['OPS-L01'] for row in desk.asked()[1:])
    assert [row['rule'] for row in desk.asked()] == [False, True, True]
    assert {row['lecture_id'] for row in result['delivery']['files'] if row['kind'] == 'standalone'} == set(names([1, 2, 3]))
    where = [(detail['lecture_id'], detail['position'], detail['total']) for _, detail in desk.said]
    assert list(dict.fromkeys(where)) == [(f'OPS-L{n:02d}', n, 3) for n in (1, 2, 3)]
    assert STAGES >= {stage for stage, _ in desk.said} and all(detail['batch_id'] and detail['lectures'] == [detail['lecture_id']] for _, detail in desk.said)
    assert desk.plan([1, 2, 3])['requests'] == 0
    assert desk.ask([1, 2, 3])['status'] in DONE and desk.calls() == 3  # Asked twice, paid once.


def interrupted(desk, monkeypatch, where, lesson):
    """`Interrompi` at one point of one lesson of the chain."""
    module, name = {'reading': (notes_sources, 'prepare'), 'writing': (batch, 'invoke_provider'), 'checking': (batch, '_validate_group'),
                    'Word of the lesson': (batch_documents, 'build_batch_documents'), 'Word of the course': (course_update, 'publish_course_revision')}[where]
    real = getattr(module, name)

    def pressed(*args, **kwargs):
        if desk.said and desk.said[-1][1]['lecture_id'] == lesson:
            raise KeyboardInterrupt
        return real(*args, **kwargs)
    monkeypatch.setattr(module, name, pressed)
    with pytest.raises(KeyboardInterrupt) as error:
        desk.ask([1, 2, 3])
    monkeypatch.setattr(module, name, real)
    return error.value.notes_stop


# what happens at a lesson; the code; what the app offers; requests of that lesson after it stopped; those it had taken
AGENT = [
    ('quota', 'quota_exhausted', 'resume', 1, 1),
    ('login', 'sign_in_needed', 'resume', 1, 1),
    ('offline', 'offline', 'resume', 1, 1),
    ('half', 'offline', 'regenerate', 1, 1),
    ('nothing', 'no_lesson_in_answer', 'regenerate', 1, 1),
    ('hang', 'agent_timeout', 'regenerate', 1, 1),
]
PRESSED = [
    ('reading', 'interrupted', 'resume', 1, 0),
    ('writing', 'interrupted', 'regenerate', 1, 0),
    ('checking', 'interrupted', 'resume', 0, 1),
    ('Word of the lesson', 'interrupted', 'resume', 0, 1),
    ('Word of the course', 'interrupted', 'resume', 0, 1),
]


# Every way to stop at the second lesson; one of each kind, and every phase, at the first and the last too.
STOPS = [(row, stopped) for row in AGENT + PRESSED for stopped in (1, 2, 3)
         if (stopped == 2 or row in PRESSED or row[0] in ('quota', 'half')) and (row[0], stopped) != ('reading', 1)]  # Nothing was begun: the same request again.


@pytest.mark.parametrize('row,stopped', STOPS, ids=[f'{row[0]} at {stopped}' for row, stopped in STOPS])
def test_a_chain_stops_where_it_stops_and_goes_on_to_the_end(desk, monkeypatch, row, stopped):
    does, code, offer, again, taken = row
    written, missing, lecture = names(range(1, stopped)), names(range(stopped, 4)), f'OPS-L{stopped:02d}'
    if row in PRESSED:
        stop = interrupted(desk, monkeypatch, does, lecture)
    else:
        with monkeypatch.context() as patch:
            if does == 'hang':
                patch.setattr(generation_budget, 'LESSON_SECONDS', 1.5)
            desk.does(*['write'] * (stopped - 1), does, 'write')
            result = desk.ask([1, 2, 3])
        stop = result['stop']
        assert result['status'] not in DONE and result['lectures'] == names([1, 2, 3]) and result['batch_id'] == stop['batch_id']
        assert {row['lecture_id'] for row in result['delivery']['files'] if row['kind'] == 'standalone'} == set(written)
        assert batch_status(desk.ws, stop['batch_id'])['stop'] == stop
    assert (stop['code'], stop['next'], stop['requests'], stop['lecture_id']) == (code, offer, again + 3 - stopped, lecture)
    assert stop['cost'] == ('free', 'one_request', 'several_requests')[min(stop['requests'], 2)]
    assert (stop['written'], stop['lectures']) == (written, missing) and desk.in_word() == written
    assert desk.calls() == stopped - 1 + taken
    message = stop['message']
    assert message.startswith(f'Lezione {stopped}. ') and ('già scritt' in message) == (stopped > 1) and ('Rest' in message) == (stopped < 3), message
    final = desk.go_on(stop)
    assert final['status'] in DONE and 'stop' not in final and desk.in_word() == names([1, 2, 3]), final.get('stop')
    assert desk.calls() == 2 + taken + again
    assert [list(row['earlier']) for row in desk.asked() if row['lessons'] == names([3])][-1] == names([1, 2])
    assert desk.plan([1, 2, 3])['requests'] == 0 and not list((desk.ws.runs_dir / '_chains').glob('*.json'))


def test_a_killed_chain_is_told_from_what_is_on_disk(desk):
    """The job is killed while it writes lesson 2, then while the Word of lesson 2 is made: nobody could say why it stopped."""
    app = Client(desk.ws.root, dict(os.environ))
    try:
        desk.does('write', 'slow', 'write')
        job = app.call('notes.run', {'course': 'OPS', 'lessons': '1-3'})['job']
        seen(desk.agent / 'writing')
        kill(app, job)
        ended = app.call('job.wait', {'jobId': job['id'], 'timeoutSeconds': 30})
        stop, last = ended['stop'], ended['lastProgress']
        assert (last['lecture_id'], last['position'], last['total'], last['batch_id']) == ('OPS-L02', 2, 3, stop['batch_id'])
        assert (stop['code'], stop['written'], stop['lectures'], stop['next'], stop['requests']) == ('interrupted', names([1]), names([2, 3]), 'regenerate', 2)
        assert desk.in_word() == names([1]) and ended['error']['message'] == stop['message']
        (desk.agent / 'office').write_text('hang')
        desk.does('write')
        job = app.call('notes.run', {'course': 'OPS', 'lessons': '2,3', 'regenerate': True})['job']
        seen(desk.agent / 'checking')
        kill(app, job)
        ended = app.call('job.wait', {'jobId': job['id'], 'timeoutSeconds': 30})
        stop = ended['stop']
        assert (stop['lecture_id'], stop['next'], stop['requests'], stop['lectures']) == ('OPS-L02', 'resume', 1, names([2, 3]))
        (desk.agent / 'office').write_text('')
        assert ended['resumeHint'] == {'method': 'notes.run', 'params': {'course': 'OPS', 'resume': stop['batch_id']}}
        final = app.call('job.wait', {'jobId': app.call('notes.run', ended['resumeHint']['params'])['jobId'], 'timeoutSeconds': 60})
        assert final['state'] == 'COMPLETED' and desk.in_word() == names([1, 2, 3]) and desk.calls() == 2
    finally:
        app.close()


def test_a_second_window_does_not_make_the_first_forget_its_lessons(desk):
    app = Client(desk.ws.root, dict(os.environ))
    try:
        desk.does('slow', 'write')
        job = app.call('notes.run', {'course': 'OPS', 'lessons': '1-3'})['job']
        seen(desk.agent / 'writing')
        second = app.call('job.wait', {'jobId': app.call('notes.run', {'course': 'OPS', 'lessons': '1,4'})['jobId'], 'timeoutSeconds': 30})['stop']
        assert (second['code'], second['next'], second['cost']) == ('already_running', 'wait', 'free') and 'Poi chiedi di nuovo la lezione 4.' in second['message']
        app.call('job.cancel', {'jobId': job['id']})
        stop = app.call('job.wait', {'jobId': job['id'], 'timeoutSeconds': 30})['stop']
        assert (stop['code'], stop['lectures'], stop['requests']) == ('interrupted', names([1, 2, 3]), 3)
    finally:
        app.close()


def test_what_the_word_has_is_left_out_and_still_read(desk):
    desk.ask([1])
    desk.does('write')
    plan = desk.plan([1, 2, 4])
    assert (plan['requests'], plan['already_in_word']) == (2, names([1]))
    result = desk.ask([1, 2, 4])
    assert (result['already_in_word'], result['lectures'], result['requested_lectures']) == (names([1]), names([2, 4]), names([1, 2, 4]))
    assert desk.calls() == 2 and desk.in_word() == names([1, 2, 4])
    assert [list(row['earlier']) for row in desk.asked()] == [names([1]), names([1, 2])]


def test_a_lesson_without_a_text_does_not_hold_the_others(desk):
    (desk.ws.runs_dir / 'OPS-L02/source_pack.json').unlink()
    plan = desk.plan([1, 2, 3])
    assert plan['requests'] == 2 and [(row['lecture_id'], row['code']) for row in plan['lessons_needing_preparation']] == [('OPS-L02', 'MISSING_TRANSCRIPT')]
    result = desk.ask([1, 2, 3])
    assert result['status'] == 'COMPLETED_WITH_WARNINGS' and desk.calls() == 2 and desk.in_word() == names([1, 3])
    row, = result['lessons_needing_preparation']
    assert row['lecture_id'] == 'OPS-L02' and [w['reason'] for w in result['warnings'] if w['code'] == 'not_ready'] == [row['message']]
    alone = desk.ask([2])
    assert alone['status'] == 'NEEDS_TRANSCRIPT' and alone['message'] == row['message'] and desk.calls() == 2


def test_the_context_is_only_of_lower_numbers(desk):
    desk.ask([3])
    desk.ask([1])
    result = desk.ask([2, 4])
    assert [list(row['earlier']) for row in desk.asked()] == [[], [], names([1]), names([1, 2, 3])]
    assert result['status'] in DONE and desk.in_word() == names([1, 2, 3, 4])
    # The last two in full, those before them in brief.
    last = desk.asked()[-1]['earlier']
    assert not last['OPS-L01'] and 'settles' in last['OPS-L02'] and 'settles' in last['OPS-L03']


@pytest.mark.parametrize('slides', [False, True], ids=['own slides', 'the same slides'])
def test_an_earlier_lesson_written_again_changes_nothing_after_it(desk, monkeypatch, slides):
    if slides:
        for number in (2, 3):
            desk.lesson(number, slides=True)
    stop = interrupted(desk, monkeypatch, 'Word of the lesson', 'OPS-L03')  # Lesson 3 is paid for and not in the Word yet.
    assert desk.calls() == 3
    desk.ask([2], regenerate=True, instructions='Riscritta.')
    assert desk.calls() == 4 and desk.plan([3])['requests'] == 0
    final = desk.ask(resume=stop['batch_id'])
    assert final['status'] in DONE and desk.calls() == 4 and desk.in_word() == names([1, 2, 3])
    again = desk.ask([1, 3])
    assert again['already_in_word'] == names([1, 3]) and not again['rewritten'] and desk.calls() == 4
    desk.ask([2], regenerate=True)
    publication.undo_last_update(desk.ws, 'OPS')
    plan = desk.plan([1, 2, 3])  # What was undone does not come back by itself.
    assert plan['already_in_word'] == names([1, 2, 3]) and plan['requests'] == 0 and 'saved_work' not in plan


def test_slides_pass_from_lesson_to_lesson(desk):
    """What a lesson did not reach is there for the next one; what it explained is not explained again."""
    for number in (2, 3):
        desk.lesson(number, slides=True)
    desk.does('half of the slides')
    result = desk.ask([1, 2, 3])
    assert result['status'] in DONE
    first, second, third = (row['explained'] for row in desk.asked())
    assert first == [] and second == ['S001', 'S002'] and third == ['S001', 'S002', 'S003']


def review(desk):
    config = desk.ws.configuration_store().load()
    config['courses'][0]['publication']['mode'] = 'review'
    desk.ws.configuration_store().save(config)


def approve(desk, result):
    return publication.publish_word_candidate(desk.ws, result['lectures'][0], Path(result['publication']['candidate']))


def test_a_course_in_review_asks_once_for_the_whole_chain(desk):
    review(desk)
    result = desk.ask([1, 2, 3])
    assert result['status'] == 'AWAITING_APPROVAL' and desk.in_word() == []
    assert [list(row['earlier']) for row in desk.asked()] == [[], names([1]), names([1, 2])]
    approve(desk, result)
    assert desk.in_word() == names([1, 2, 3]) and desk.plan([1, 2, 3])['requests'] == 0
    from mynotes.notes_scope import delivered, writer
    assert all(delivered(desk.ws, writer(desk.ws, lecture)) for lecture in names([1, 2, 3]))  # None of them waits any more.


def test_a_course_in_review_that_stops_can_be_approved_so_far(desk):
    review(desk)
    desk.does('write', 'write', 'quota', 'write')
    result = desk.ask([1, 2, 3])
    assert result['stop']['code'] == 'quota_exhausted' and result['publication']['status'] == 'AWAITING_APPROVAL'
    approve(desk, result)
    assert desk.in_word() == names([1, 2])
    final = desk.go_on(result['stop'])
    assert final['status'] == 'AWAITING_APPROVAL' and desk.calls() == 4
    approve(desk, final)
    assert desk.in_word() == names([1, 2, 3])


def decline(desk, result, number):
    return publication.publish_word_candidate(desk.ws, f'OPS-L{number:02d}', Path(result['publication']['candidate']), decline=True)


def declined(desk):
    return [lecture for lecture in names([1, 2, 3]) if notes_scope.declined(desk.ws, lecture)]


def test_a_no_keeps_the_notes_and_can_become_a_yes(desk):
    review(desk)
    result = desk.ask([1])
    candidate = desk.ws.runs_dir / 'OPS-L01/lecture_notes.candidate.json'
    before = candidate.read_bytes()
    assert declined(desk) == []
    assert decline(desk, result, 1)['status'] == decline(desk, result, 1)['status'] == 'DECLINED'  # Pressed twice, said once.
    assert declined(desk) == names([1]) and desk.in_word() == [] and candidate.read_bytes() == before
    # A no is no: what the next lesson is told is only what is in the Word, or may still go there.
    second = desk.ask([2])
    assert desk.asked()[-1]['earlier'] == {} and declined(desk) == names([1])
    approve(desk, result)  # The same pages, read again: nothing has touched the Word.
    assert desk.in_word() == names([1]) and declined(desk) == [] and desk.calls() == 2
    with pytest.raises(ValueError, match='non aspettano più') as refused:
        decline(desk, result, 1)
    assert told(refused.value)[0] == 'NOT_WAITING'
    with pytest.raises(publication.PublicationError, match='PREVIEW_OUTDATED'):
        approve(desk, second)
    approve(desk, desk.ask([2], resume=second['batch_id']))
    assert desk.in_word() == names([1, 2]) and desk.calls() == 2


def test_after_a_no_the_lesson_can_be_asked_for_again_or_written_again(desk):
    review(desk)
    decline(desk, desk.ask([1]), 1)
    assert (desk.plan([1])['requests'], desk.plan([1], regenerate=True)['requests']) == (0, 1) and declined(desk) == names([1])
    again = desk.ask([1])
    assert again['status'] == 'AWAITING_APPROVAL' and declined(desk) == [] and desk.calls() == 1
    decline(desk, again, 1)
    new = desk.ask([1], regenerate=True, instructions='Più esempi.')
    assert new['status'] == 'AWAITING_APPROVAL' and new['batch_id'] != again['batch_id'] and declined(desk) == [] and desk.calls() == 2
    assert (desk.ws.runs_dir / '_batches' / again['batch_id'] / 'manifest.json').is_file()  # The first answer is still there.
    approve(desk, new)
    assert desk.in_word() == names([1])


def test_a_no_to_one_lesson_leaves_the_others_waiting(desk):
    review(desk)
    result = desk.ask([1, 2, 3])
    decline(desk, result, 2)
    assert declined(desk) == names([2]) and desk.in_word() == []
    alone = desk.ask([2])  # Asked for again by itself, it waits for a yes of its own.
    assert alone['status'] == 'AWAITING_APPROVAL' and declined(desk) == []
    assert approve(desk, result)['lectures'] == names([1, 3]) and desk.in_word() == names([1, 3])
    approve(desk, desk.ask([2], resume=alone['batch_id']))
    assert sorted(desk.in_word()) == names([1, 2, 3]) and desk.calls() == 3


def test_a_word_that_changed_after_a_no_is_not_overwritten(desk):
    review(desk)
    result, other = desk.ask([1, 2]), desk.ask([3])
    decline(desk, result, 1)
    approve(desk, other)
    with pytest.raises(publication.PublicationError, match='PREVIEW_OUTDATED'):
        approve(desk, result)
    assert desk.in_word() == names([3]) and declined(desk) == names([1])


def test_a_no_holds_when_the_chain_goes_on(desk):
    review(desk)
    desk.does('write', 'write', 'quota', 'write')
    result = desk.ask([1, 2, 3])
    decline(desk, result, 1)
    final = desk.go_on(result['stop'])
    assert final['status'] == 'AWAITING_APPROVAL' and declined(desk) == names([1]) and list(desk.asked()[-1]['earlier']) == names([2])
    approve(desk, final)
    assert desk.in_word() == names([2, 3]) and declined(desk) == names([1]) and desk.calls() == 4


def test_a_no_from_the_app_reaches_the_list_of_lessons(desk):
    review(desk)
    desk.ask([1])
    new = {'action': 'create', 'patch': {'course': 'OPS', 'number': 1, 'title': 'Lesson 1'}}
    preview = lesson_registry.update_lesson(desk.ws, {**new, 'preview': True})
    lesson_registry.update_lesson(desk.ws, {**new, 'new_id': preview['new_id'], 'token': preview['token']})
    said = []
    for restarted in (False, True):
        app = Client(desk.ws.root, dict(os.environ))
        try:
            if not restarted:
                said += [row['notes_declined'] for row in app.call('library.list')['data']['lessons']]
                assert app.call('notes.decline', {'lecture': 'OPS-L01'})['data']['status'] == 'DECLINED'
            said += [row['notes_declined'] for row in app.call('library.list')['data']['lessons']]
        finally:
            app.close()
    assert said == [False, True, True]


@pytest.mark.parametrize('better', [False, True], ids=['first time', 'a better one in the Word'])
@pytest.mark.parametrize('choice', ['regenerate', 'resume'])
def test_an_incomplete_lesson_stops_the_chain(desk, better, choice):
    if better:
        desk.ask([2], instructions='Versione buona.')
    desk.does('write', 'one topic', 'write')
    result = desk.ask([1, 2, 3], regenerate=better)
    stop = result['stop']
    assert (result['status'], stop['code'], stop['lecture_id'], stop['next'], stop['requests']) == ('INCOMPLETE_ANSWER', 'lesson_incomplete', 'OPS-L02', 'regenerate', 2)
    assert (stop['written'], stop['lectures'], result['requested_lectures']) == (names([1]), names([2, 3]), names([1, 2, 3])) and desk.calls() == 2
    assert 'incompleti' in stop['message'] and 'Resta anche la lezione 3, con' in stop['message']
    assert 'lasciando questa com’è' in stop['message'] and 'Riprendi' not in stop['message'] and 'Genera da capo' not in stop['message']
    assert [row['lecture_id'] for row in result['incomplete']] == names([2]) and desk.in_word() == names([1, 2])
    if choice == 'regenerate':
        final = desk.go_on(stop)
        assert final['status'] in DONE and 'incomplete' not in final and desk.calls() == 4
        assert list(desk.asked()[-1]['earlier']) == names([1, 2])
    else:
        final = desk.ask(resume=stop['batch_id'])
        assert final['status'] in DONE and desk.calls() == 3 and [row['lecture_id'] for row in final['incomplete']] == names([2])
        assert list(desk.asked()[-1]['earlier']) == names([1, 2] if better else [1])  # Half a lesson explains nothing to the next.
    assert desk.in_word() == names([1, 2, 3])


def test_two_lessons_of_an_old_job_are_resumed_together(desk):
    """Before the chain several lessons shared one request: such a job goes on as it did."""
    job = stop_after_the_answer(desk, [1, 2])
    assert desk.calls() == 1
    result = desk.ask(resume=job)
    assert result['status'] in DONE and desk.calls() == 1 and desk.in_word() == names([1, 2])


def test_the_answer_of_an_old_job_is_delivered_before_the_rest(desk):
    stop_after_the_answer(desk, [1, 2])
    plan = desk.plan([1, 2, 3])
    assert plan['requests'] == 1 and plan['saved_work'][0]['lectures'] == names([1, 2])
    result = desk.ask([1, 2, 3])
    assert result['status'] in DONE and desk.calls() == 2 and desk.in_word() == names([1, 2, 3])
    assert list(desk.asked()[-1]['earlier']) == names([1, 2])


def test_what_is_paid_for_comes_first_and_the_others_follow(desk, monkeypatch):
    stop_after_the_answer(desk, [3])
    desk.does('write', 'quota', 'write')
    result = desk.ask([1, 2, 3])
    assert (result['stop']['written'], result['stop']['lectures'], result['stop']['requests']) == (names([1, 3]), names([2]), 1)
    assert desk.in_word() == names([1, 3]) and [work['lectures'] for work in result['saved_work']] == [names([3])]
    desk.go_on(result['stop'])
    assert desk.calls() == 3 and desk.in_word() == names([1, 2, 3])


def test_a_ready_answer_with_other_instructions_is_asked_about_before_paying(desk):
    job = stop_after_the_answer(desk, [2], instructions='Brevi.')
    desk.does('write')
    result = desk.ask([1, 2, 3], instructions='Lunghi.')
    stop = result['stop']
    assert (result['status'], stop['batch_id'], stop['lectures'], stop['requests']) == ('EARLIER_ANSWER', job, names([1, 2, 3]), 2) and desk.calls() == 0
    final = desk.ask(resume=job)
    assert final['status'] in DONE and desk.calls() == 2 and desk.in_word() == names([1, 2, 3])
    text = desk.word(final)
    assert text.count('Brevi.') == 1 and text.count('Lunghi.') == 2


def test_undo_goes_back_one_lesson_at_a_time(desk):
    desk.ask([1, 2, 3])
    for left in ([1, 2], [1], []):
        undone = publication.undo_last_update(desk.ws, 'OPS')
        assert undone['lecture_id'] == f'OPS-L{len(left) + 1:02d}' and desk.in_word() == names(left)
    assert desk.ask([1, 2, 3])['status'] in DONE and desk.calls() == 3 and desk.in_word() == names([1, 2, 3])


def test_a_lesson_that_stays_as_the_student_left_it_does_not_hold_the_others(desk):
    """On a new computer nothing tells the old text of lesson 1 from the student's: the new one goes in its own Word."""
    a_remark = lambda word: next(p for p in word.paragraphs if 'how OPS-L01 settles' in p.text).insert_paragraph_before('MY REMARK')
    path = desk.ask([1])['publication']['output']
    word = Document(path); a_remark(word); word.save(path)
    new_computer(desk)
    desk.does('write')
    result = desk.ask([1, 2, 3])
    assert result['status'] == 'PARTIALLY_PUBLISHED' and 'stop' not in result and desk.calls() == 3
    assert list(result['publication']['conflicts']) == names([1]) and [w['lecture_id'] for w in result['warnings'] if w['code'] == 'personal_edits_kept'] == names([1])
    assert 'MY REMARK' in desk.word(result) and desk.in_word() == names([1, 2, 3])
    again = desk.ask([1, 2, 3])
    assert again['already_in_word'] == names([2, 3]) and any(w['code'] == 'personal_edits_kept' for w in again['warnings']) and desk.calls() == 3


def test_a_lesson_written_elsewhere_while_the_chain_waited_is_not_paid_again(desk):
    desk.does('write', 'quota', 'write')
    stop = desk.ask([1, 2, 3])['stop']
    desk.ask([3], regenerate=True)
    assert desk.calls() == 3
    final = desk.go_on(stop)
    assert final['status'] in DONE and desk.calls() == 4 and desk.in_word() == names([1, 2, 3])


def test_an_error_nobody_foresaw_in_the_second_lesson_still_says_where_things_are(desk, monkeypatch):
    real = notes_sources.prepare

    def broken(workspace, lectures, **options):
        if desk.said and desk.said[-1][1]['lecture_id'] == 'OPS-L02':
            raise OSError(5, 'Input/output error')
        return real(workspace, lectures, **options)
    monkeypatch.setattr(notes_sources, 'prepare', broken)
    stop = desk.ask([1, 2, 3])['stop']
    assert (stop['code'], stop['next'], stop['written'], stop['lectures']) == ('stopped', 'resume', names([1]), names([2, 3]))
    monkeypatch.setattr(notes_sources, 'prepare', real)
    assert desk.go_on(stop)['status'] in DONE and desk.calls() == 3 and desk.in_word() == names([1, 2, 3])


def test_a_lesson_written_again_and_not_delivered_is_not_called_done(desk, monkeypatch):
    desk.ask([1, 2, 3])
    real = course_update.publish_course_revision

    def full(*args, **kwargs):
        if desk.said[-1][1]['lecture_id'] == 'OPS-L02':
            raise OSError(28, 'No space left on device')
        return real(*args, **kwargs)
    monkeypatch.setattr(course_update, 'publish_course_revision', full)
    stop = desk.ask([1, 2, 3], regenerate=True, instructions='Riscritta.')['stop']
    monkeypatch.setattr(course_update, 'publish_course_revision', real)
    assert (stop['written'], stop['lectures'], stop['requests'], desk.calls()) == (names([1]), names([2, 3]), 1, 5)
    plan = desk.plan([1, 2, 3])
    assert plan['requests'] == 0 and [work['lectures'] for work in plan['saved_work']] == [names([2])]
    result = desk.ask([1, 2, 3])
    assert result['status'] in DONE and desk.calls() == 5 and desk.word(result).count('Riscritta.') == 2
    assert desk.go_on(stop)['status'] in DONE and desk.calls() == 6 and desk.in_word() == names([1, 2, 3])


@pytest.mark.parametrize('restored', [True, False], ids=['Ripristina il Word', 'the student puts it back'])
def test_a_course_word_that_is_not_there_stops_the_chain_with_the_notes_saved(desk, restored):
    path = Path(desk.ask([1])['publication']['output'])
    aside = path.rename(path.with_name('elsewhere.docx'))
    stop = desk.ask([1, 2, 3])['stop']
    assert (stop['code'], stop['can_restore'], stop['next'], stop['requests'], stop['lectures']) == ('course_word_missing', True, 'resume', 1, names([2, 3]))
    if restored:
        assert restore_course_word(desk.ws, 'OPS')['added'] == names([2]) and desk.in_word() == names([1, 2]) and desk.calls() == 2
    else:
        aside.rename(path)
    assert desk.ask(resume=stop['batch_id'])['status'] in DONE and desk.calls() == 3 and desk.in_word() == names([1, 2, 3])


@pytest.mark.parametrize('provider', ['codex', 'claude', 'agy'])
def test_a_lesson_has_a_limit_with_every_agent(desk, monkeypatch, provider):
    monkeypatch.setattr(generation_budget, 'LESSON_SECONDS', 1.5)
    desk.does('hang')
    stop = desk.ask([1], provider=provider)['stop']
    assert (stop['code'], stop['next'], stop['cost'], stop['lectures']) == ('agent_timeout', 'regenerate', 'one_request', names([1]))
    assert batch_status(desk.ws, stop['batch_id'])['lessons'][0]['phase_budget']['phase_limit_seconds'] == 1.5


def test_without_an_agent_nothing_begins(desk):
    settings = desk.ws.configuration_store().load()
    settings['providers'].update(default=None, configured={})
    desk.ws.configuration_store().save(settings)
    with pytest.raises(WorkflowError) as refused:
        notes_chain.run(desk.ws, 'OPS', [1, 2])
    assert told(refused.value)[0] == 'AGENT_NOT_CHOSEN' and not (desk.ws.runs_dir / '_chains').exists()


def test_a_request_file_of_another_version_stops_nothing(desk):
    """It can be damaged, or written by a newer MyNotes: the lessons are asked again, and none is paid twice."""
    desk.does('write', 'quota', 'write')
    stop = desk.ask([1, 2, 3])['stop']
    saved, = (desk.ws.runs_dir / '_chains').glob('*.json')
    for content in ('{"version": 2, "requests": []}', '[1]', '3', '{"lectures": ["OPS-L02"], "jobs": {"OPS-L02": 5}}'):
        saved.write_text(content)
        assert batch_status(desk.ws, stop['batch_id'])['stop']['code'] == 'quota_exhausted'
    assert desk.go_on(stop)['status'] in DONE and desk.calls() == 4 and desk.in_word() == names([1, 2, 3])
    assert saved.read_text() == content


def test_a_window_that_arrives_at_a_lesson_of_another_one_speaks_of_its_own_lessons(desk, monkeypatch):
    """This one writes 1, 2 and 4. While it is on 1 the other begins 2 and 3."""
    app, real, other = Client(desk.ws.root, dict(os.environ)), batch.invoke_provider, []

    def then_the_other(*args, **kwargs):
        answer = real(*args, **kwargs)
        if not other:
            desk.does('slow', 'write')
            other.append(app.call('notes.run', {'course': 'OPS', 'lessons': '2,3'})['jobId'])
            seen(desk.agent / 'writing')
        return answer
    monkeypatch.setattr(batch, 'invoke_provider', then_the_other)
    try:
        stop = desk.ask([1, 2, 4])['stop']
        assert (stop['code'], stop['written'], stop['lectures']) == ('already_running', names([1]), names([2, 4]))
        assert 'Poi chiedi di nuovo la lezione 4.' in stop['message']
        (desk.agent / 'finish').touch()
        assert app.call('job.wait', {'jobId': other[0], 'timeoutSeconds': 60})['state'] == 'COMPLETED'
    finally:
        app.close()
    assert desk.ask([2, 4])['status'] in DONE and desk.calls() == 3 and desk.in_word() == names([1, 2, 3, 4])


def test_two_requests_that_stopped_at_the_same_lesson_each_go_on(desk):
    desk.does('write', 'quota', 'quota', 'write')
    first, second = desk.ask([1, 2, 3])['stop'], desk.ask([2, 4])['stop']
    assert first['batch_id'] == second['batch_id'] and (first['lectures'], second['lectures']) == (names([2, 3]), names([2, 4]))
    assert desk.go_on(first)['lectures'] == names([1, 2, 3]) and desk.in_word() == names([1, 2, 3]) and desk.calls() == 5
    assert desk.go_on(second)['status'] in DONE and desk.in_word() == names([1, 2, 3, 4]) and desk.calls() == 6
    assert not list((desk.ws.runs_dir / '_chains').glob('*.json'))


def test_a_request_whose_lessons_were_all_written_since_costs_nothing(desk):
    desk.does('quota', 'write', 'write', 'quota', 'write')
    first = desk.ask([1, 2])['stop']
    assert desk.ask([1, 2, 3])['stop']['lectures'] == names([3]) and desk.calls() == 4
    assert desk.go_on(first)['status'] in DONE and desk.calls() == 4 and desk.in_word() == names([1, 2])


def test_a_lesson_rewritten_by_itself_meanwhile_is_not_promised_again(desk):
    desk.ask([3])
    reword(desk.ws, 'OPS-L03', 'T')
    desk.does('write', 'quota', 'write')
    stop = desk.ask([1, 2, 3])['stop']
    assert (stop['lectures'], stop['requests']) == (names([2, 3]), 2)
    desk.ask([3])
    now = batch_status(desk.ws, stop['batch_id'])['stop']
    assert (now['lectures'], now['requests'], now['written']) == (names([2]), 1, names([1, 3])) and desk.calls() == 3
    assert desk.go_on(stop)['status'] in DONE and desk.calls() == 4


@pytest.mark.parametrize('lessons', [[1], [1, 2, 3]], ids=['one lesson', 'three'])
def test_what_is_chosen_when_going_on_is_for_the_lesson_that_stopped_too(desk, lessons):
    desk.does('quota', 'quota', 'write')
    stop = desk.ask(lessons)['stop']
    again = desk.ask(resume=stop['batch_id'], provider='codex', instructions='Brevi.')['stop']
    assert again['requests'] == len(lessons)
    final = desk.ask(resume=stop['batch_id'])
    assert final['status'] in DONE and desk.word(final).count('Brevi.') == len(lessons) and desk.calls() == 2 + len(lessons)
    assert [line.split()[0] for line in (desk.agent / 'calls').read_text().splitlines()] == ['agy'] + ['codex'] * (1 + len(lessons))


def test_new_instructions_for_an_answer_that_is_ready_are_asked_about(desk, monkeypatch):
    stop = interrupted(desk, monkeypatch, 'Word of the lesson', 'OPS-L02')
    asked = desk.ask(resume=stop['batch_id'], instructions='Brevi.')
    assert (asked['status'], asked['stop']['code'], asked['stop']['lectures']) == ('EARLIER_ANSWER', 'earlier_answer', names([2, 3])) and desk.calls() == 2


@pytest.mark.parametrize('lesson', [1, 2, 3])
def test_a_full_disk_when_a_lesson_is_noted_as_done_stops_nobody(desk, monkeypatch, lesson):
    real, saved = notes_chain.atomic_json_write, []

    def full(path, record):
        saved.append(len(record['done']))
        if saved[-1] == lesson:
            raise OSError(28, 'No space left on device')
        real(path, record)
    monkeypatch.setattr(notes_chain, 'atomic_json_write', full)
    desk.does('write', 'write', 'quota', 'write')
    stop = desk.ask([1, 2, 3])['stop']
    assert (stop['code'], stop['written'], stop['requests']) == ('quota_exhausted', names([1, 2]), 1)
    assert desk.go_on(stop)['status'] in DONE and desk.calls() == 4 and desk.in_word() == names([1, 2, 3])
    assert not list((desk.ws.runs_dir / '_chains').glob('*.json'))


@pytest.fixture
def library(tmp_path, monkeypatch):
    """Four lessons of a real library, and the agent's quota that ends at the second."""
    student = Student(tmp_path, monkeypatch)
    student.code, real = student.course(), student.writer.run
    for number in (1, 2, 3, 4):
        student.call('library.importTranscript', path=str(student.text(f'Testo {number}.txt', f'TEXT{number}')), course=student.code, lesson=number)

    def quota(command, request, *rest):
        answer = real(command, request, *rest)
        return answer if len(student.writer.requests) != 2 else subprocess.CompletedProcess(command, 1, json.dumps(
            {'type': 'result', 'subtype': 'error_during_execution', 'is_error': True, 'result': 'RESOURCE_EXHAUSTED: You have reached your quota limit.'}), '')
    monkeypatch.setattr(providers, '_run_structured_worker', quota)
    return student


def hide(student, number):
    return student.call('library.editLesson', edit={'action': 'hide', 'id': student.lesson(student.code, number)['id']})


# what the student does before `Riprendi`; what still costs a request; what the Word has; the lesson that is not written, and why
MEANWHILE = [
    ('removes 3', lambda s: hide(s, 3), 2, {1: 1, 2: 2, 4: 4}, (3, 'è stata tolta dal corso')),
    ('removes 2, which stopped', lambda s: hide(s, 2), 2, {1: 1, 3: 3, 4: 4}, (2, 'è stata tolta dal corso')),
    ('removes 4, the last', lambda s: hide(s, 4), 2, {1: 1, 2: 2, 3: 3}, (4, 'è stata tolta dal corso')),
    ('gives 7 to 3', lambda s: s.edit_lesson(s.lesson(s.code, 3)['id'], number=7), 2, {1: 1, 2: 2, 4: 4}, (3, 'non ha ancora una trascrizione')),
    ('gives 7 to 2, which stopped', lambda s: s.edit_lesson(s.lesson(s.code, 2)['id'], number=7), 2, {1: 1, 3: 3, 4: 4}, (2, 'non ha ancora una trascrizione')),
    ('removes 1, which is written', lambda s: hide(s, 1), 3, {1: 1, 2: 2, 3: 3, 4: 4}, None),
]


@pytest.mark.parametrize('does,spent,word,left_out', [row[1:] for row in MEANWHILE], ids=[row[0] for row in MEANWHILE])
def test_a_lesson_that_is_not_there_any_more_does_not_hold_the_others(library, does, spent, word, left_out):
    code = library.code
    stop = library.notes(code, 1, 2, 3, 4).data['stop']
    assert stop['requests'] == 3 and not does(library).error
    if left_out and 'tolta' in left_out[1]:
        now = library.call('notes.batchStatus', batchId=stop['batch_id']).data['stop']
        assert now['requests'] == spent and f'{code}-L{left_out[0]:02d}' not in now['lectures'] + now['written']
    final = library.call('notes.run', course=code, lessons='2,3,4', resume=stop['batch_id'])
    assert final.status == 'COMPLETED_WITH_WARNINGS' and not final.error and 'stop' not in final.data
    assert len(library.writer.requests) == 2 + spent and final.data['batch_id'] and 'message' not in final.data
    assert {number: f'TEXT{text}' in section(final.word, f'{code}-L{number:02d}') for number, text in word.items()} == dict.fromkeys(word, True)
    rows = final.data.get('lessons_needing_preparation', [])
    assert [row['lecture_id'] for row in rows] == [f'{code}-L{left_out[0]:02d}'] * len(rows) if left_out else not rows
    assert not left_out or left_out[1] in rows[0]['message'] and plain(rows[0]['message'])


def test_the_text_of_another_lesson_is_not_paid_for_when_a_lesson_goes_on(library):
    """The same, for a lesson asked alone."""
    library.writer.requests.append(None)  # The quota ends at the first.
    stop = library.notes(library.code, 2).data['stop']
    library.edit_lesson(library.lesson(library.code, 2)['id'], number=7)
    again = library.call('notes.run', course=library.code, lessons='2', resume=stop['batch_id'])
    assert again.status == 'NEEDS_TRANSCRIPT' and 'lezione 2' in again.message and len(library.writer.requests) == 2


def test_a_lesson_whose_text_goes_away_while_it_is_written_does_not_hold_the_others(library, monkeypatch):
    """Its notes are paid for: they are kept, and go in the Word for free once the text is back."""
    code, ws, write = library.code, library.workspace, providers._run_structured_worker
    library.writer.requests.append(None); library.writer.requests.append(None)  # No quota ends here.
    second, fourth = library.lesson(code, 2), library.lesson(code, 4)
    move = lambda source, target: lesson_registry.action(ws, {'action': 'move-transcript', 'id': source['id'],
                                                              'transcript': second['transcript_ids'][0], 'target': target['id']})
    monkeypatch.setattr(lesson_registry, '_idle', lambda *_, **__: None)

    def meanwhile(*args, **options):
        answer = write(*args, **options)
        if len(library.writer.requests) == 4:
            move(second, fourth)
        return answer
    with monkeypatch.context() as patch:
        patch.setattr(providers, '_run_structured_worker', meanwhile)
        done = library.notes(code, 1, 2, 3)
    row, = done.data['lessons_needing_preparation']
    assert (row['lecture_id'], row['reason']) == (f'{code}-L02', 'TEXT_ELSEWHERE') and f'della lezione 4 di {code}' in row['message']
    assert 'stop' not in done.data and 'TEXT3' in section(done.word, f'{code}-L03') and len(library.writer.requests) == 5
    move(fourth, second)
    assert library.call('notes.plan', course=code, lessons='1,2,3').data['requests'] == 0
    assert 'TEXT2' in section(library.notes(code, 1, 2, 3).word, f'{code}-L02') and len(library.writer.requests) == 5
