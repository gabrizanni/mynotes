"""If something stops, breaks or is asked twice: no work is lost, nothing is paid twice, and the student is told.

One row, one case. The adapters, the engine and the Word files are the real ones; the agent is tests/student_agent.py.
"""
import json
import os
from pathlib import Path
import shutil
import signal
import sys
import time

from docx import Document
import pytest

from mynotes import batch_documents, notes_run, publication
from mynotes.batch_recovery import batch_status
from test_autonomous_organization import prepared
from serve_helpers import Client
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


@pytest.fixture
def desk(tmp_path, monkeypatch):
    return Desk(tmp_path, monkeypatch)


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
    os.killpg(job['pid'], signal.SIGKILL)  # The job and the stand-ins this test started.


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
