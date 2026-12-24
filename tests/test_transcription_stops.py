"""The computer stops during a transcription, at any point: the recording stays, the student sees it, and trying again finishes it."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

import pytest

from mynotes.cli import main
from mynotes import asr, ingestion, recording_library as library, transcription_queue as queue
from test_recording_library import audio, setup, transcribe  # noqa: F401  (setup is a fixture)

pytestmark = pytest.mark.skipif(os.name == 'nt', reason='fork and signals')


def die(*_, **__):
    os.kill(os.getpid(), signal.SIGKILL)


# where the power goes: before the audio is converted, while the engine listens, when its text is saved, when the transcript
# is written, when the text for the student is written, when the recording is moved to its folder
POINTS = {'conversion': (asr, 'normalize_audio'), 'engine': (None, 'transcribe'), 'raw text': (asr, 'merge_passes'),
          'transcript': (asr, 'write_transcript_text'), 'export': (library, 'finish'), 'move': (library, '_move_original')}


@pytest.mark.parametrize('point', POINTS)
def test_a_killed_transcription_is_seen_and_done_again(setup, monkeypatch, point):
    ws, folder, engine = setup
    source = audio(folder); content = source.read_bytes(); library.sync(ws)
    identifier = queue.library(ws)[0]['id']
    queue.enqueue(ws, recording_id=identifier)
    where, name = POINTS[point]
    child = os.fork()
    if child == 0:
        setattr(where or engine, name, die)
        try:
            with queue.database(ws) as conn:
                conn.execute("UPDATE jobs SET status='RUNNING',pid=?", (os.getpid(),))
            queue.run_job(ws, queue.status(ws)['jobs'][0]['id'])
        finally:
            os._exit(1)
    assert os.waitstatus_to_exitcode(os.waitpid(child, 0)[1]) == -signal.SIGKILL
    item, = queue.library(ws)
    assert Path(item['path']).read_bytes() == content and item['transcription_status'] in {'INTERRUPTED', 'COMPLETED'}
    job, = queue.status(ws)['jobs']
    if item.get('archive_status') == 'PENDING':  # The text is ready, the recording was being put in its folder.
        assert item['actions'] == job['actions'] == ['finish']
        assert main(['transcription-queue', 'finish', '--recording', identifier, '--workspace', str(ws.root), '--json']) == 0
    else:
        assert 'retry' in job['actions'] and 'retry' in item['actions'] and 'cancel' not in job['actions']
        queue.change_job(ws, job['id'], 'retry')
        with queue.database(ws) as conn:
            conn.execute("UPDATE jobs SET status='RUNNING',pid=?", (os.getpid(),))
        assert queue.run_job(ws, job['id'])['status'] == 'COMPLETED'
    item, = queue.library(ws)
    assert queue.status(ws)['jobs'][0]['status'] == 'COMPLETED'
    assert item['transcription_status'] == 'COMPLETED' and Path(item['path']).read_bytes() == content
    assert Path(item['export_text']).read_text().strip()
    if point in {'raw text', 'transcript', 'export', 'move'}:
        assert engine.calls == 0  # What the engine had written before was used: the hour of work is not done twice.


def test_after_a_restart_another_program_with_the_same_number_is_not_the_transcription(setup):
    """The process ID of a job that was running belongs to somebody else now: the job is over, and that program is never stopped."""
    ws, folder, _ = setup
    audio(folder); library.sync(ws)
    identifier = queue.library(ws)[0]['id']
    queue.enqueue(ws, recording_id=identifier)
    other = subprocess.Popen(['/bin/sleep', '60'])
    try:
        with queue.database(ws) as conn:
            conn.execute("UPDATE jobs SET status='RUNNING',pid=?", (other.pid,))
        assert queue.status(ws)['jobs'][0]['status'] == 'RUNNING'  # No lock yet: it may be starting.
        lock = queue.root(ws) / 'workers' / f'{other.pid}.lock'
        lock.parent.mkdir(exist_ok=True); lock.touch()
        job, = queue.status(ws)['jobs']
        assert job['status'] == 'INTERRUPTED' and queue.library(ws)[0]['transcription_status'] == 'INTERRUPTED'
        queue.change_job(ws, job['id'], 'cancel')
        time.sleep(.2)
        assert other.poll() is None
        assert transcribe(ws, identifier)['status'] == 'COMPLETED'
    finally:
        other.kill(); other.wait()


def test_a_recorder_with_the_wrong_date(setup):
    """Its files are dated years from now: they are there, whole, and are not "still being copied" until that day."""
    ws, folder, _ = setup
    source = audio(folder); future = time.time() + 5 * 365 * 86400
    os.utime(source, (future, future)); library.sync(ws)
    item, = queue.library(ws)
    assert item['can_transcribe'] and not item['blocking_reasons']
    assert transcribe(ws, item['id'])['status'] == 'COMPLETED'
    now = audio(folder, 'New.wav')
    assert not ingestion.is_stable(now, 90)  # Just written: this one may still be arriving.


def test_the_lid_closed_during_a_transcription_changes_nothing(setup):
    """Suspended for a while, the transcription still holds its lock: it is not taken for a dead one."""
    ws, _, _ = setup
    ready, wake = os.pipe()
    child = os.fork()
    if child == 0:
        with queue.present(ws):
            os.write(wake, b'x'); time.sleep(60)
        os._exit(0)
    os.read(ready, 1); os.close(ready); os.close(wake)
    os.kill(child, signal.SIGSTOP)
    try:
        assert queue._alive(child, ws)
    finally:
        os.kill(child, signal.SIGKILL); os.waitpid(child, 0)
    assert not queue._alive(child, ws)


ENGINE = """
import sys
from pathlib import Path
from mynotes import asr
def update(*_, **state):
    if 'subprocess_pid' in state: print(state['subprocess_pid'], flush=True)
asr._execution.set((Path(sys.argv[1]), update))
asr._run(['/bin/sleep', '300'])
"""


@pytest.mark.parametrize('number', [signal.SIGKILL, signal.SIGTERM], ids=['SIGKILL', 'SIGTERM'])
def test_the_engine_stops_with_the_transcription(tmp_path, number):
    worker = subprocess.Popen([sys.executable, '-c', ENGINE, str(tmp_path)], stdout=subprocess.PIPE)
    engine = int(worker.stdout.readline())
    os.kill(engine, 0)
    worker.send_signal(number); worker.wait()
    deadline = time.monotonic() + 6
    while time.monotonic() < deadline:
        try:
            os.kill(engine, 0)
        except ProcessLookupError:
            return
        time.sleep(.05)
    os.killpg(engine, signal.SIGKILL)
    pytest.fail('the engine is still working')
