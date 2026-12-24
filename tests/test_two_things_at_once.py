"""Two windows on the same courses: while the agent writes a lesson, the other window does something else.

Either both things happen, or the second is refused in one sentence and nothing changes. The agent is asked once per lesson.
"""
import json
import os
from pathlib import Path
import shutil
import signal
import time

from docx import Document
import pytest

from mynotes import lesson_registry
from serve_helpers import Client
from test_paid_answer_survives import reword
from test_stops_and_resumes import DONE, app, desk, seen, still_running  # noqa: F401  (fixtures)

WAIT = {'timeoutSeconds': 60}


def in_the_library(desk, app):
    """The two lessons of the desk as the student sees them: with a title, a date and a number that can be changed."""
    aside = desk.ws.root / 'aside'; aside.mkdir()
    for n in (1, 2):
        (desk.ws.runs_dir / f'OPS-L{n:02d}').rename(aside / str(n))
    for n in (1, 2):
        patch = {'course': 'OPS', 'number': n, 'title': f'Lesson {n}', 'date': f'2030-03-0{n}T09:00:00+01:00'}
        ask = {'action': 'create', 'patch': patch}
        first = app.call('library.editLesson', {'edit': {**ask, 'preview': True}})['data']
        app.call('library.editLesson', {'edit': {**ask, 'id': first['new_id'], 'token': first['token']}})
    for n in (1, 2):
        run = desk.ws.runs_dir / f'OPS-L{n:02d}'
        shutil.rmtree(run, ignore_errors=True); (aside / str(n)).rename(run)
        pack = json.loads((run / 'source_pack.json').read_text())
        pack['lesson_sources_revision'] = lesson_registry.source_revision(desk.ws, run.name)
        (run / 'source_pack.json').write_text(json.dumps(pack))


@pytest.fixture
def other(desk):
    client = Client(desk.ws.root, dict(os.environ))
    yield client
    client.close()


def job(app, method, **params):
    return app.call('job.wait', {'jobId': app.call(method, params)['jobId'], **WAIT})


def writing(desk, app):
    desk.does('slow', 'write')
    started = app.call('notes.run', {'course': 'OPS', 'lessons': '1'})['job']
    seen(desk.agent / 'writing')
    return started


def text(desk):
    word, = Path(desk.ws.root).rglob('OPS_COURSE_NOTES.docx')
    return '\n'.join(p.text for p in Document(word).paragraphs)


def test_what_would_change_the_lesson_waits_for_the_agent(desk, app, other):
    in_the_library(desk, app)
    assert desk.notes([2])['status'] in DONE
    row = next(r for r in app.call('library.lessons')['data']['lessons'] if r['number'] == 1)
    running = writing(desk, app)
    files = other.call('library.editLesson', {'edit': {'action': 'inventory', 'id': row['id']}})['data']['files']
    change = {'action': 'update', 'id': row['id'], 'preview': True}
    for what, edit in {'renumber': {**change, 'patch': {'number': 5}}, 'title': {**change, 'patch': {'title': 'Another'}},
                       'number of all': {'action': 'renumber', 'changes': [{'id': row['id'], 'number': 5}]},
                       'hide': {'action': 'hide', 'id': row['id']}, 'cancelled': {'action': 'cancelled', 'id': row['id']},
                       'delete': {'action': 'delete', 'id': row['id'], 'files': files}}.items():
        refused = other.request('library.editLesson', {'edit': edit}).get('error')
        assert refused and refused['message'] == 'Generazione o pubblicazione attiva: attendi la fine del lavoro', what
    # The same lesson again, alone or with another one: it is said, and not paid twice.
    for lessons in ('1', '1', '1,2'):
        again = job(other, 'notes.run', course='OPS', lessons=lessons)
        assert (again['stop']['code'], again['stop']['next'], again['stop']['cost']) == ('already_running', 'wait', 'free'), lessons
    # A new default model is for the next request.
    saved = other.call('preferences.get')['data']['revision']
    other.call('preferences.saveModels', {'expectedRevision': saved, 'models': {'language': 'it', 'overrides': {'chat': None, 'notes': None},
               'default': {'provider': 'claude', 'model': 'fake', 'effort': 'medium'}}})
    (desk.agent / 'finish').touch()
    done = app.call('job.wait', {'jobId': running['id'], **WAIT})
    assert done['state'] == 'COMPLETED' and done['result']['data']['model']['provider'] == 'agy' and desk.calls() == 1
    assert 'OPS-L01 settles' in text(desk) and 'OPS-L02 settles' in text(desk)
    assert [r['number'] for r in app.call('library.lessons')['data']['lessons'] if r['id'] == row['id']] == [1]


def test_what_touches_the_word_is_kept(desk, app, other):
    assert desk.notes([2])['status'] in DONE
    running = writing(desk, app)
    word, = Path(desk.ws.root).rglob('OPS_COURSE_NOTES.docx')
    assert job(other, 'course.restoreWord', code='OPS')['result']['data']['status'] == 'ALREADY_THERE'
    assert job(other, 'notes.run', course='OPS', lessons='2', regenerate=True)['state'] == 'COMPLETED'  # Another lesson of the course.
    assert other.call('notes.undo', {'course': 'OPS'})['data']['status'] == 'UNDONE'
    document = Document(word); document.paragraphs[0].insert_paragraph_before('Written while the agent writes.'); document.save(word)
    (desk.agent / 'finish').touch()
    assert app.call('job.wait', {'jobId': running['id'], **WAIT})['state'] == 'COMPLETED' and desk.calls() == 2
    assert all(part in text(desk) for part in ('OPS-L01 settles', 'OPS-L02 settles', 'Written while the agent writes.'))


def test_the_engine_is_killed_with_the_app_open(desk, app, other):
    """The job goes on by itself. Whoever opens the app next sees it, and every window gets its result."""
    running = writing(desk, app)
    os.kill(app.process.pid, signal.SIGKILL); app.process.wait()
    after = Client(desk.ws.root, dict(os.environ))
    try:
        for window in (other, after):
            assert [(row['id'], row['state']) for row in window.call('job.list')['jobs']] == [(running['id'], 'RUNNING')]
        numbers = [after.send('course.pending') for _ in range(200)]  # A burst is answered to the last one.
        assert all('result' in after.response(number) for number in numbers)
        other.process.stdin.write(b'{"jsonrpc":"2.0","id":9,"meth'); other.process.stdin.close()  # This window vanishes in mid-sentence.
        assert other.process.wait(20) == 0
        (desk.agent / 'finish').touch()
        done = after.call('job.wait', {'jobId': running['id'], **WAIT})
        assert done['state'] == 'COMPLETED' and desk.calls() == 1 and 'OPS-L01 settles' in text(desk)
    finally:
        after.close()


def test_a_job_can_be_stopped_from_the_other_window(desk, app, other):
    running = writing(desk, app)
    other.call('job.cancel', {'jobId': running['id']})
    ended = [window.call('job.wait', {'jobId': running['id'], **WAIT}) for window in (app, other, app)]
    assert [(row['state'], row['stop']['code'], row['stop']['next']) for row in ended] == [('CANCELLED', 'interrupted', 'regenerate')] * 3
    assert desk.calls() == 1


def test_a_libreoffice_that_crashes_does_not_hold_the_word_back(desk, app):
    (desk.agent / 'office').write_text('crash')
    done = job(app, 'notes.run', course='OPS', lessons='1')
    assert done['state'] == 'COMPLETED' and 'OPS-L01 settles' in text(desk) and desk.calls() == 1
    assert 'layout_not_checked' in {row['code'] for row in done['result']['data']['warnings']}


def test_another_course_does_not_wait(desk, app, other):
    running = writing(desk, app)
    code = other.call('course.add', {'name': 'Statistics', 'deferContext': True})['data']['course']['code']
    script = desk.ws.root.parent / 'First lesson.txt'
    script.write_text('The safety stock covers an uncertain demand because the supplier is slow. ' * 20)
    done = job(other, 'lesson.process', lectureId=f'{code}-L01', transcript=str(script))
    assert done['state'] == 'COMPLETED' and other.call('job.get', {'jobId': running['id']})['state'] == 'RUNNING'
    (desk.agent / 'finish').touch()
    assert app.call('job.wait', {'jobId': running['id'], **WAIT})['state'] == 'COMPLETED' and desk.calls() == 2
    word = Path(done['result']['data']['notes']['publication']['output'])
    theirs = '\n'.join(p.text for p in Document(word).paragraphs)
    assert f'{code}-L01 settles' in theirs and 'OPS-L01' not in theirs
    assert 'OPS-L01 settles' in text(desk) and code not in text(desk)


def test_the_text_is_replaced_by_hand_while_the_agent_writes(desk, app):
    """MyNotes itself makes it wait; a sync or another program does not. The answer that was paid for is not lost."""
    running = writing(desk, app)
    reword(desk.ws, 'OPS-L01', 'T')
    (desk.agent / 'finish').touch()
    stop = app.call('job.wait', {'jobId': running['id'], **WAIT})['stop']
    assert (stop['code'], stop['next'], stop['cost']) == ('changed_meanwhile', 'resume', 'free')
    done = job(app, 'notes.run', course='OPS', resume=stop['batch_id'])
    assert done['state'] == 'COMPLETED' and desk.calls() == 1 and 'OPS-L01 settles' in text(desk)
    assert 'source_changed' in {row['code'] for row in done['result']['data']['warnings']}


def test_the_lid_closes_and_opens_again(desk, app):
    running = writing(desk, app)
    asleep = [running['pid'], *still_running(desk)]
    for signum in (signal.SIGSTOP, signal.SIGCONT):
        for pid in asleep:
            os.kill(pid, signum)
        time.sleep(1.5)
    (desk.agent / 'finish').touch()
    assert app.call('job.wait', {'jobId': running['id'], **WAIT})['state'] == 'COMPLETED' and desk.calls() == 1


@pytest.mark.parametrize('folder', ['state/desktop-jobs', 'runs/_batches'])
def test_the_folder_of_the_jobs_is_deleted_during_one(desk, app, folder):
    running = writing(desk, app)
    shutil.rmtree(desk.ws.root / folder)
    (desk.agent / 'finish').touch()
    app.call('job.wait', {'jobId': running['id'], **WAIT})
    assert job(app, 'notes.run', course='OPS', lessons='1')['state'] == 'COMPLETED'
    assert desk.calls() == 1 and 'OPS-L01 settles' in text(desk)
