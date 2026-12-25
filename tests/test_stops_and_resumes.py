"""If something stops, breaks or is asked twice: no work is lost, nothing is paid twice, and the student is told.

One row, one case. The adapters, the engine and the Word files are the real ones; the agent is tests/student_agent.py.
"""
import errno
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import sys
import time

from docx import Document
import pytest

from mynotes import batch, batch_documents, notes_run, publication, utils
from mynotes.batch_recovery import batch_status
from mynotes.utils import file_sha256
from test_autonomous_organization import prepared
from serve_helpers import Client
from test_paid_answer_survives import reword
from test_publication import fake_render

pytestmark = pytest.mark.skipif(os.name == 'nt', reason='the stand-in agent is a POSIX script')
DONE = {'COMPLETED', 'COMPLETED_WITH_WARNINGS'}


class Desk:
    """A student's workspace with two lessons, and an agent that does what it is told."""
    def __init__(self, root, monkeypatch):
        (root / 'desk').mkdir()
        self.ws, self.agent = prepared(root / 'desk'), root / 'agent'
        self.agent.mkdir()
        for name in ('agy', 'codex', 'claude'):
            shutil.copy(Path(__file__).with_name('student_agent.py'), self.agent / name)
            (self.agent / name).chmod(0o755)
        shutil.copy(Path(__file__).with_name('student_office.py'), self.agent / 'soffice')
        (self.agent / 'soffice').chmod(0o755)
        config = self.ws.configuration_store().load()
        config['providers'].update(default='agy', configured={name: {'model': 'fake', 'effort': 'medium'} for name in ('agy', 'codex', 'claude')})
        self.ws.configuration_store().save(config)
        monkeypatch.setenv('FAKE_AGENT', str(self.agent))
        monkeypatch.setenv('HOME', str(root / 'home'))
        monkeypatch.setenv('PATH', os.pathsep.join([str(self.agent), str(Path(sys.executable).parent), '/usr/bin', '/bin']))
        monkeypatch.setenv('MYNOTES_HOME', str(root / 'runtime'))
        monkeypatch.setenv('MYNOTES_SOFFICE', str(self.agent / 'soffice'))
        monkeypatch.setattr(publication, '_render_and_validate', fake_render)
        monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
        self.does('write')

    def does(self, *plan):
        (self.agent / 'plan').write_text(','.join(plan))
        (self.agent / 'calls').write_text('')

    def calls(self):
        return len((self.agent / 'calls').read_text().splitlines())

    def notes(self, lessons=None, **options):
        return notes_run.run_notes(self.ws, 'OPS', lessons, **options)

    def word(self, result):
        return '\n'.join(p.text for p in Document(result['publication']['output']).paragraphs)


def still_running(desk):
    """{pid: command} of the stand-ins of this desk that nobody stopped, found by the folder only they are started from."""
    rows = {}
    if sys.platform == 'linux':  # Its `ps` reads the same options in another way, and showed none of them.
        for folder in Path('/proc').glob('[0-9]*'):
            try:
                rows[int(folder.name)] = (folder / 'cmdline').read_bytes().replace(b'\0', b' ').decode(errors='replace')
            except OSError:  # It ended meanwhile.
                pass
    else:
        listed = subprocess.run(['/bin/ps', '-axo', 'pid=,command='], capture_output=True, text=True, check=True).stdout
        rows = {int(row.split()[0]): row for row in listed.splitlines()}
    return {pid: row for pid, row in rows.items() if f'{desk.agent}/' in row and 'kill -KILL 0' not in row}  # That shell is the one that stops the others.


def left_running(desk, seconds=15):
    """Whoever is still there after that time. The last look begins after it: on a busy computer one look can take seconds."""
    deadline = time.monotonic() + seconds
    while True:
        last = time.monotonic() > deadline
        left = still_running(desk)
        if last or not left:
            return left
        time.sleep(.05)


@pytest.fixture
def desk(tmp_path, monkeypatch):
    desk = Desk(tmp_path, monkeypatch)
    yield desk
    left = left_running(desk)
    for pid in left:
        os.kill(pid, signal.SIGKILL)
    assert not left, 'an agent or LibreOffice outlived the job that started it'


# what the agent does, first outcome, its code, what the app offers, its cost, total calls after doing that, which agents
AGENT = [
    ('quota', 'PAUSED_QUOTA', 'quota_exhausted', 'resume', 'one_request', 2),
    ('login', 'PAUSED_AUTH', 'sign_in_needed', 'resume', 'one_request', 2),
    ('said on stderr', 'PAUSED_AUTH', 'sign_in_needed', 'resume', 'one_request', 2),
    ('offline', 'PAUSED_NETWORK', 'offline', 'resume', 'one_request', 2),
    ('half', 'PAUSED_NETWORK', 'offline', 'regenerate', 'one_request', 2),
    ('internal', 'FAILED', 'agent_error', 'resume', 'one_request', 2, 'agy'),  # It streams its text: there was none.
    ('internal', 'FAILED', 'agent_error', 'regenerate', 'one_request', 2, 'codex claude'),
    ('nothing', 'FAILED', 'no_lesson_in_answer', 'regenerate', 'one_request', 2),
    ('prose', 'FAILED', 'no_lesson_in_answer', 'regenerate', 'one_request', 2),
    ('cut', 'FAILED', 'no_lesson_in_answer', 'regenerate', 'one_request', 2),
    ('empty lessons', 'FAILED', 'no_lesson_in_answer', 'regenerate', 'one_request', 2),
    ('refusal', 'FAILED', 'no_lesson_in_answer', 'regenerate', 'one_request', 2),
    ('endless', 'FAILED', 'answer_endless', 'regenerate', 'one_request', 2, 'agy'),
    ('loops', 'FAILED', 'answer_endless', 'regenerate', 'one_request', 2, 'agy'),
    ('suicide', 'FAILED', 'agent_error', 'regenerate', 'one_request', 2),
    ('huge', 'COMPLETED', None, None, None, 1),
    ('other lesson', 'COMPLETED', None, None, None, 1),
]


CASES = [(provider, *row[:6]) for row in AGENT for provider in (row[6] if row[6:] else 'agy codex claude').split()]


@pytest.mark.parametrize('provider,does,status,code,offer,cost,calls', CASES, ids=[f'{row[0]}: {row[1]}' for row in CASES])
def test_what_the_agent_can_do_wrong(desk, provider, does, status, code, offer, cost, calls):
    desk.does(does, 'write')
    first = desk.notes([1], provider=provider)
    if code is None:
        assert first['status'] in DONE and desk.calls() == calls and 'OPS-L01' in desk.word(first), first.get('problem')
        return
    stop = first['stop']
    assert (first['status'], stop['code'], stop['next'], stop['cost']) == (status, code, offer, cost)
    assert batch_status(desk.ws, first['batch_id'])['stop'] == stop
    assert ('torna ' in stop['message'] and stop['retry_at'].endswith('Z')) if code == 'quota_exhausted' else 'retry_at' not in stop
    refused = desk.notes(resume=first['batch_id']) if offer == 'regenerate' else None
    if refused:
        assert desk.calls() == 1 and refused['stop']['next'] == 'regenerate'
    final = desk.notes([1], provider=provider, regenerate=True) if offer == 'regenerate' else desk.notes(resume=first['batch_id'])
    assert final['status'] in DONE and desk.calls() == calls and 'stop' not in final


def seen(path, seconds=20):
    deadline = time.monotonic() + seconds
    while not path.exists():
        assert time.monotonic() < deadline, f'{path.name} never happened'
        time.sleep(.02)


@pytest.fixture
def app(desk):
    client = Client(desk.ws.root, dict(os.environ))
    yield client
    client.close()


def cancel(app, job):
    app.call('job.cancel', {'jobId': job['id']})


def kill(app, job):
    os.kill(job['pid'], signal.SIGKILL)  # Only the job: its agent has to notice.


# when it is stopped, how, the job's state, what the app offers, its cost, total calls once the notes are in the Word
STOPPED = [
    ('while the agent writes', cancel, 'CANCELLED', 'regenerate', 'one_request', 2),
    ('while the agent writes', kill, 'INTERRUPTED', 'regenerate', 'one_request', 2),
    ('while the Word is checked', cancel, 'CANCELLED', 'resume', 'free', 1),
    ('while the Word is checked', kill, 'INTERRUPTED', 'resume', 'free', 1),
]


@pytest.mark.parametrize('when,how,state,offer,cost,calls', STOPPED, ids=[f'{row[1].__name__} {row[0]}' for row in STOPPED])
def test_the_app_knows_what_a_stopped_job_left(desk, app, when, how, state, offer, cost, calls):
    writing = when == 'while the agent writes'
    desk.does('slow' if writing else 'write', 'write')
    (desk.agent / 'office').write_text('' if writing else 'hang')
    request = {'course': 'OPS', 'lessons': '1'}
    job = app.call('notes.run', request)['job']
    seen(desk.agent / ('writing' if writing else 'checking'))
    second = app.call('job.wait', {'jobId': app.call('notes.run', request)['jobId'], 'timeoutSeconds': 30})
    assert second['stop']['code'] == 'already_running' and second['stop']['next'] == 'wait' and desk.calls() == 1
    how(app, job)
    assert not left_running(desk)  # Even after kill -9: a request nobody will read must not go on spending.
    ended = app.call('job.wait', {'jobId': job['id'], 'timeoutSeconds': 30})
    stop = ended['stop']
    assert (ended['state'], stop['code'], stop['next'], stop['cost']) == (state, 'interrupted', offer, cost)
    assert stop['lectures'] == ['OPS-L01'] and stop['answer_saved'] == (cost == 'free')
    assert ended['error']['message'] == stop['message'] and ended['resumeHint']['params']['resume'] == stop['batch_id']
    status = app.call('notes.batchStatus', {'batchId': stop['batch_id']})['data']
    assert status['stop'] == stop and status['lectures'] == ['OPS-L01']
    (desk.agent / 'office').write_text('')
    again = {'course': 'OPS', 'resume': stop['batch_id']} if offer == 'resume' else {**request, 'regenerate': True}
    final = app.call('job.wait', {'jobId': app.call('notes.run', again)['jobId'], 'timeoutSeconds': 60})
    assert final['state'] == 'COMPLETED', final
    assert 'OPS-L01' in desk.word(final['result']['data']) and desk.calls() == calls


@pytest.mark.parametrize('provider', ['codex', 'claude'])
def test_a_killed_job_does_not_leave_its_agent_spending(desk, app, provider):
    desk.does('slow')
    job = app.call('notes.run', {'course': 'OPS', 'lessons': '1', 'provider': provider})['job']
    seen(desk.agent / 'writing')
    assert still_running(desk)
    kill(app, job)
    assert not left_running(desk)
    stop = app.call('job.wait', {'jobId': job['id'], 'timeoutSeconds': 30})['stop']
    assert (stop['code'], stop['next'], stop['cost']) == ('interrupted', 'regenerate', 'one_request')


def test_a_stand_in_forgotten_by_the_tests_ends_by_itself(desk):
    """A test run that is killed leaves its job alive, as an app that closes does: nobody would ever stop the stand-in."""
    desk.does('hang')
    agent = subprocess.Popen([sys.executable, str(desk.agent / 'codex')], stdin=subprocess.PIPE)
    agent.stdin.close()
    deadline = time.monotonic() + 20
    while not desk.calls():
        assert time.monotonic() < deadline
        time.sleep(.02)
    desk.agent.rename(desk.agent.with_name('gone'))
    try:
        agent.wait(timeout=20)
    finally:
        agent.kill()


def stop_after_the_answer(desk, lessons, *, where='build_batch_documents', **options):
    """`Interrompi` once the notes are written and paid for, before they reach the Word."""
    module = batch if where == '_validate_group' else batch_documents
    def pressed(*_, **__): raise KeyboardInterrupt
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(module, where, pressed)
        with pytest.raises(KeyboardInterrupt) as stopped:
            desk.notes(lessons, **options)
    assert stopped.value.notes_stop['answer_saved'] and stopped.value.notes_stop['cost'] == 'free'
    return stopped.value.notes_stop['batch_id']


def another_recording(desk):
    path = desk.ws.runs_dir / 'OPS-L01/source_pack.json'
    pack = json.loads(path.read_text())
    deck = Path(pack['sources'][0]['path'])
    deck.write_bytes(deck.read_bytes() + b'% another file')
    pack['sources'][0]['sha256'] = file_sha256(deck)
    path.write_text(json.dumps(pack))
    reword(desk.ws, 'OPS-L01', 'T')


def delete_section(desk):
    path = desk.notes([1])['publication']['output']
    document = Document(path)
    first, last = publication._boundaries(document, 'OPS-L01')
    for node in list(document._body._element)[first:last + 1]:
        node.getparent().remove(node)
    document.save(path)


def move_word(desk):
    output = Path(desk.notes([1])['publication']['output'])
    output.rename(output.with_name('elsewhere.docx'))


# what happened before; the request; its calls; in the Word already; written again, and why; from a saved answer; outcome
OVERLAPS = [
    ('nothing', lambda d: None, [1, 2], {}, 1, [], None, False, DONE),
    ('1 is done', lambda d: d.notes([1]), [1, 2], {}, 1, [1], None, False, DONE),
    ('1 is done, instructions for 2', lambda d: d.notes([1]), [1, 2], {'instructions': 'Brevi'}, 1, [1], None, False, DONE),
    ('each is done by itself', lambda d: (d.notes([1]), d.notes([2])), [1, 2], {}, 0, [1, 2], None, False, DONE),
    ('both are done together, 2 is asked', lambda d: d.notes([1, 2]), [2], {}, 0, [2], None, False, DONE),
    ('1 is done and its files changed', lambda d: (d.notes([1]), another_recording(d)), [1, 2], {}, 1, [], 'sources_changed', False, DONE),
    ('1 is done and new instructions are given', lambda d: d.notes([1]), [1], {'instructions': 'Brevi'}, 1, [], 'instructions_changed', False, DONE),
    ('1 was undone', lambda d: (d.notes([1]), publication.undo_last_update(d.ws, 'OPS')), [1, 2], {}, 1, [], None, True, DONE),
    ('1 was deleted from the Word by hand', lambda d: (d.notes([1]), d.notes([2]), delete_section(d)), [1, 2], {}, 0, [2], None, True, DONE),
    ('the course Word was moved', lambda d: (d.notes([1]), d.notes([2]), move_word(d)), [1, 2], {}, 0, [1, 2], None, False, {'COURSE_WORD_MISSING'}),
    ('1+2 was stopped after the answer, 2 is asked', lambda d: stop_after_the_answer(d, [1, 2]), [2], {}, 0, [], None, True, DONE),
    ('the same, before the answer was accepted', lambda d: stop_after_the_answer(d, [1, 2], where='_validate_group'), [2], {}, 0, [], None, True, DONE),
    ('1 was stopped after the answer', lambda d: stop_after_the_answer(d, [1]), [1, 2], {}, 1, [], None, True, DONE),
    ('a second try of 1 was stopped after the answer', lambda d: (d.does('cut', 'write'), d.notes([1]), stop_after_the_answer(d, [1], regenerate=True)),
     [1], {}, 0, [], None, True, DONE),
    ('1+2 was stopped, then 1 was written again', lambda d: (stop_after_the_answer(d, [1, 2]), d.notes([1], regenerate=True, instructions='Riscritta.')),
     [2], {}, 0, [], None, True, DONE),
]


@pytest.mark.parametrize('before,asked,options,calls,done,again,saved,outcome', [row[1:] for row in OVERLAPS], ids=[row[0] for row in OVERLAPS])
def test_a_request_pays_only_for_what_is_missing(desk, before, asked, options, calls, done, again, saved, outcome):
    before(desk)
    paid = desk.calls()
    plan = desk.notes(asked, plan_only=True, **options)
    result = desk.notes(asked, **options)
    assert result['status'] in outcome and desk.calls() - paid == calls, (result['status'], result.get('problem'), desk.calls() - paid)
    for said in (plan, result):
        assert said['already_in_word'] == [f'OPS-L{n:02d}' for n in done] and bool(said.get('saved_work')) == saved
        assert {row['code'] for row in said['rewritten']} == ({again} if again else set())
    if outcome == DONE:
        text = desk.word(result)
        assert all(f'how OPS-L{n:02d} settles' in text for n in asked)
        assert ('Riscritta.' in text) == ('Riscritta' in str(before.__code__.co_consts))
        assert desk.notes(asked, **options)['status'] in DONE and desk.calls() - paid == calls  # Asked twice, paid once.


def quota_on_new_instructions(desk):
    """The notes are done; the student asks for them again in another way and the quota is finished."""
    desk.notes([1], instructions='Brevi.')
    desk.does('quota', 'write')
    paused = desk.notes([1], instructions='Riscritta.')
    assert 'Nel Word restano gli appunti di prima.' in paused['stop']['message']
    assert paused['status'] == 'PAUSED_QUOTA' and (paused['stop']['next'], paused['stop']['cost']) == ('resume', 'one_request')
    return paused['batch_id']


def stopped_with_instructions(desk):
    return stop_after_the_answer(desk, [1], instructions='Brevi.')


# what happened before; the request made then; its status, its calls, which instructions the Word follows
INSTRUCTIONS = [
    ('quota, then Riprendi', quota_on_new_instructions, lambda d, job: d.notes(resume=job), DONE, 1, 'Riscritta.'),
    ('quota, then the same request', quota_on_new_instructions, lambda d, job: d.notes([1], instructions='Riscritta.'), DONE, 1, 'Riscritta.'),
    ('quota, then a request without instructions', quota_on_new_instructions, lambda d, job: d.notes([1]), DONE, 0, 'Brevi.'),
    ('stopped after the answer, then Riprendi', stopped_with_instructions, lambda d, job: d.notes(resume=job), DONE, 0, 'Brevi.'),
    ('the same, then new instructions', stopped_with_instructions, lambda d, job: d.notes([1], instructions='Riscritta.'), {'EARLIER_ANSWER'}, 0, None),
    ('the same, Riprendi with new instructions', stopped_with_instructions, lambda d, job: d.notes(resume=job, instructions='Riscritta.'), {'EARLIER_ANSWER'}, 0, None),
    ('the same, then another agent', stopped_with_instructions, lambda d, job: d.notes([1], provider='claude'), {'EARLIER_ANSWER'}, 0, None),
    ('the same, then only the lecturer', stopped_with_instructions, lambda d, job: d.notes([1], speaker_focus='professor'), {'EARLIER_ANSWER'}, 0, None),
    ('the same, then with another lesson to read', stopped_with_instructions, lambda d, job: d.notes([1], context_lessons=['OPS-L02']), {'EARLIER_ANSWER'}, 0, None),
    ('the same, then as it was asked', stopped_with_instructions, lambda d, job: d.notes([1], instructions='Brevi.', speaker_focus='lecture', context_lessons=['OPS-L01']), DONE, 0, 'Brevi.'),
    ('two ways, then the first again', lambda d: [d.notes([1], instructions=how) for how in ('Brevi.', 'Riscritta.')][-1]['batch_id'],
     lambda d, job: d.notes([1], instructions='Brevi.'), DONE, 0, 'Brevi.'),
    ('the same, then Genera da capo', stopped_with_instructions, lambda d, job: d.notes([1], instructions='Riscritta.', regenerate=True), DONE, 1, 'Riscritta.'),
]


@pytest.mark.parametrize('before,ask,status,calls,follows', [row[1:] for row in INSTRUCTIONS], ids=[row[0] for row in INSTRUCTIONS])
def test_an_answer_is_never_passed_off_as_what_was_asked(desk, before, ask, status, calls, follows):
    job = before(desk)
    paid = desk.calls()
    result = ask(desk, job)
    assert result['status'] in status and desk.calls() - paid == calls, (result['status'], result.get('problem'))
    if follows:
        text = desk.word(result)
        assert follows in text and not ({'Brevi.', 'Riscritta.'} - {follows}).pop() in text
    else:
        assert (result['stop']['code'], result['stop']['next'], result['stop']['cost']) == ('earlier_answer', 'resume', 'free')
        final = desk.notes(resume=result['stop']['batch_id'])  # The choice is still there, and it is the free one.
        assert final['status'] in DONE and desk.calls() - paid == 0 and 'Brevi.' in desk.word(final)


def test_a_disk_full_at_the_resume_does_not_forget_why_the_job_waits(desk, monkeypatch):
    desk.notes([1], instructions='Brevi.')
    desk.does('quota', 'write', 'write')
    job = desk.notes([1], instructions='Riscritta.')['batch_id']
    write, calls = utils.atomic_bytes_write, desk.calls()
    def full(path, content):
        if Path(path).name == 'writing-started.json': raise OSError(errno.ENOSPC, 'No space left on device')
        write(path, content)
    with monkeypatch.context() as patch:
        patch.setattr(utils, 'atomic_bytes_write', full)
        assert desk.notes(resume=job)['stop']['code'] == 'disk_full' and desk.calls() == calls
    assert desk.notes(resume=job)['status'] in DONE and desk.calls() == calls + 1
