"""A long queue left alone: it reaches the end by itself, listens to nothing twice, and what it says is true."""
import json
import os
from pathlib import Path
import signal
import sqlite3
import struct
import subprocess
import sys
import time
import uuid

import pytest

from mynotes import asr, asr_progress, onboarding, recording_library as library, transcription_queue as queue
from mynotes.asr_outcome import explain
from mynotes.capture import CaptureStore, configure
from mynotes.configuration import course_template
from mynotes.refusals import told
from mynotes.workspace import Workspace
from test_recording_library import audio, setup, transcribe  # noqa: F401  (setup is a fixture)
from test_transcription_stops import POINTS, die

pytestmark = pytest.mark.skipif(os.name == 'nt', reason='fork and signals')


class Worker:
    """A transcription started by the runner, with the synthetic voice: it works, in this process, when the runner looks at
    it. `stops` are what happens to the next ones instead: they run in a process of their own, which ends there."""
    stops = []

    def __init__(self, ws, identifier):
        self.pid, self.job = os.getpid(), (ws, identifier)

    def poll(self):
        if self.job:
            (ws, identifier), self.job = self.job, None
            if not self.stops:
                queue.run_job(ws, identifier)
                return 0
            stop = self.stops.pop(0)
            self.pid = os.fork()
            if self.pid == 0:
                try:
                    with queue.database(ws) as conn:
                        conn.execute("UPDATE jobs SET pid=? WHERE id=?", (os.getpid(), identifier))
                    stop(ws, identifier)
                    queue.run_job(ws, identifier)
                finally:
                    os._exit(0)
            os.waitpid(self.pid, 0)
        return 0


@pytest.fixture
def coda(setup, monkeypatch, tmp_path):
    """The workspace with an open window, the voice, and the recordings that were really listened to."""
    ws, folder, engine = setup
    heard, listen = tmp_path / 'heard', engine.transcribe
    heard.touch()

    def transcribe(path, output, **options):
        with heard.open('a') as out:
            out.write(asr.file_sha256(path) + '\n')
        return listen(path, output, **options)
    engine.transcribe = transcribe
    engine.executable = str(tmp_path / 'engine'); Path(engine.executable).write_text('1')
    monkeypatch.setattr(Worker, 'stops', [])
    monkeypatch.setattr(queue, '_start_worker', lambda ws, identifier: (Worker(ws, identifier), None))
    monkeypatch.setattr(subprocess, 'run', lambda *_, **__: subprocess.CompletedProcess([], 0, 'free percentage: 80%', ''))
    window(ws)
    return ws, folder, engine, lambda: heard.read_text().split()


def window(ws):
    queue.ui_lease(ws, str(uuid.uuid4()))
    lease = queue.root(ws) / 'ui.json'
    lease.write_text(json.dumps({**json.loads(lease.read_text()), 'expires_at': time.time() + 3600}))


def lesson(folder, number, name=None):
    path = audio(folder, name or f'Lesson {number:02d}.wav')
    path.write_bytes(path.read_bytes()[:-2] + bytes([number, 1]))
    return path


def jobs(ws):
    return queue.status(ws)['jobs']


def states(ws):
    return [job['status'] for job in jobs(ws)]


def shown(ws):
    return {item['title']: item['transcription_status'] for item in queue.library(ws)}


def test_many_recordings(coda, monkeypatch):
    """Paused half way, one taken out, one file deleted: the others are all done, each once."""
    ws, folder, _, heard = coda
    files = [lesson(folder, number) for number in range(12)]
    assert queue.enqueue(ws)['added'] == 12
    work = Worker.poll

    def poll(self):
        code = work(self)
        if len(heard()) == 4:
            queue.configure(ws, paused=True)
        return code
    monkeypatch.setattr(Worker, 'poll', poll)
    queue.run(ws, tick=.001)
    assert states(ws) == ['COMPLETED'] * 4 + ['QUEUED'] * 8 and queue.status(ws)['wait_code'] == 'PAUSED'
    queue.change_job(ws, jobs(ws)[6]['id'], 'remove')
    files[9].unlink()
    monkeypatch.setattr(Worker, 'poll', work)
    queue.configure(ws, paused=False)
    queue.run(ws, tick=.001)
    assert [n for n, state in enumerate(states(ws)) if state != 'COMPLETED'] == [6, 9] and len(set(heard())) == len(heard()) == 10
    assert shown(ws)['Lesson 06'] == 'NOT_STARTED' and 'Lesson 09' not in shown(ws)


@pytest.mark.parametrize('point', POINTS)
def test_a_computer_turned_off_goes_on_by_itself(coda, point):
    ws, folder, engine, heard = coda
    for number in range(3):
        lesson(folder, number)
    queue.enqueue(ws)
    where, name = POINTS[point]
    Worker.stops.append(lambda *_: setattr(where or engine, name, die))
    queue.run(ws, tick=.001)
    assert states(ws) == ['COMPLETED'] * 3 and set(shown(ws).values()) == {'COMPLETED'}
    assert len(heard()) == 3  # The voice that was cut never wrote; what it had written is used.


@pytest.mark.parametrize('stop', [die, lambda *_, **__: os.kill(os.getpid(), signal.SIGTERM)], ids=['killed', 'shut down'])
def test_a_transcription_that_always_stops_is_not_tried_for_ever(coda, stop):
    ws, folder, engine, _ = coda
    lesson(folder, 1); lesson(folder, 2); queue.enqueue(ws)
    Worker.stops += [lambda *_: setattr(engine, 'transcribe', stop)] * 2
    queue.run(ws, tick=.001)
    assert states(ws) == ['INTERRUPTED', 'COMPLETED']
    assert (jobs(ws)[0]['error_code'], jobs(ws)[0]['actions']) == ('INTERRUPTED', ['retry', 'restart'])
    queue.change_job(ws, jobs(ws)[0]['id'], 'retry')
    queue.run(ws, tick=.001)
    assert states(ws) == ['COMPLETED'] * 2


def test_one_that_was_cancelled_stays_cancelled(coda):
    ws, folder, engine, _ = coda
    lesson(folder, 1); queue.enqueue(ws)

    def cancel(*_, **__):
        queue.change_job(ws, jobs(ws)[0]['id'], 'cancel')
        time.sleep(5)
    Worker.stops.append(lambda *_: setattr(engine, 'transcribe', cancel))
    queue.run(ws, tick=.001)
    assert states(ws) == ['CANCELLED'] and shown(ws) == {'Lesson 01': 'NOT_STARTED'}


def test_after_a_restart_nothing_seems_to_go_on_for_ever(coda):
    """Its process ID is of another program now, and the runner that starts must not throw away the lock that tells."""
    ws, folder, _, heard = coda
    lesson(folder, 1); queue.enqueue(ws)
    with subprocess.Popen(['/bin/sleep', '60']) as other:
        with queue.database(ws) as conn:
            conn.execute("UPDATE jobs SET status='RUNNING',pid=?,payload=json_set(payload,'$.started_at',1)", (other.pid,))
        lock = queue.root(ws) / 'workers' / f'{other.pid}.lock'
        lock.parent.mkdir(exist_ok=True); lock.touch()
        queue.run(ws, tick=.001)
        assert states(ws) == ['COMPLETED'] and other.poll() is None
        other.kill()


def test_waiting_for_another_transcription_costs_nothing(coda, monkeypatch):
    """The one that runs was started by somebody else, such as the notes of a lesson: the queue looks now and then, not without a pause."""
    ws, folder, _, _ = coda
    lesson(folder, 1); lesson(folder, 2); queue.enqueue(ws)
    looks, look = [], queue.refresh_queued_association
    with subprocess.Popen(['/bin/sleep', '1']) as other:
        with queue.database(ws) as conn:
            conn.execute("UPDATE jobs SET status='RUNNING',pid=? WHERE id=?", (other.pid, jobs(ws)[0]['id']))
        monkeypatch.setattr(queue, 'refresh_queued_association', lambda ws, job: (looks.append(other.poll()), look(ws, job))[1])
        started = time.monotonic()
        queue.run(ws, tick=.2)
    assert states(ws)[1] == 'COMPLETED' and 1 < len(looks) <= (time.monotonic() - started) / .2 + 1


@pytest.mark.parametrize('code', ['ENGINE_MISSING', 'DISK_FULL'])
def test_what_is_missing_stops_the_queue_and_not_every_recording(coda, monkeypatch, code):
    ws, folder, engine, heard = coda
    for number in range(3):
        lesson(folder, number)
    queue.enqueue(ws)
    if code == 'ENGINE_MISSING':
        monkeypatch.setattr(asr, 'default_engines', lambda *_: {})
    else:
        monkeypatch.setattr(queue.shutil, 'disk_usage', lambda _: type('Disk', (), {'free': 1_000_000}))
    told = []

    def repaired(seconds):
        told.append(queue.status(ws))
        if len(told) == 3:
            monkeypatch.setattr(asr, 'default_engines', lambda *_: {'argmax': engine})
            monkeypatch.setattr(queue.shutil, 'disk_usage', lambda _: type('Disk', (), {'free': 10 ** 12}))
    monkeypatch.setattr(queue.time, 'sleep', repaired)
    queue.run(ws)
    assert [job['status'] for job in told[1]['jobs']] == ['QUEUED'] * 3 and told[1]['wait_code'] == code
    assert 'la coda riparte da sola' in told[1]['wait_reason']
    assert states(ws) == ['COMPLETED'] * 3 and len(heard()) == 3 and queue.status(ws)['wait_code'] is None


@pytest.mark.parametrize('chosen', [True, False], ids=['chosen folder', 'folder of the first start'])
def test_a_disk_that_is_not_connected_stops_the_queue_and_loses_nothing(coda, monkeypatch, tmp_path, chosen):
    ws, folder, _, heard = coda
    if not chosen:
        configure(CaptureStore(ws), {'outputDirectory': str(tmp_path / 'Recordings')})
        (library.directory(ws) / 'settings.json').write_text('{}')
    for number in range(3):
        lesson(folder, number)
    queue.enqueue(ws)
    known, away = library.records(ws), folder.with_name('away')
    folder.rename(away)
    if not chosen:
        library.sync(ws)
    assert library.records(ws) == known
    told = []

    def connected(seconds):
        told.append(queue.status(ws))
        if len(told) == 3:
            away.rename(folder)
    monkeypatch.setattr(queue.time, 'sleep', connected)
    queue.run(ws)
    assert [job['status'] for job in told[1]['jobs']] == ['QUEUED'] * 3 and told[1]['wait_code'] == 'FOLDER_AWAY'
    assert states(ws) == ['COMPLETED'] * 3 and len(heard()) == 3 and queue.status(ws)['wait_code'] is None


def test_a_full_disk_does_not_look_like_a_closed_window(coda, monkeypatch):
    """The window that is open says so in a file every few seconds: with no space left it cannot."""
    ws, folder, _, _ = coda
    lesson(folder, 1); queue.enqueue(ws)
    lease = queue.root(ws) / 'ui.json'
    lease.write_text(json.dumps({**json.loads(lease.read_text()), 'expires_at': 0}))
    assert queue.status(ws)['wait_code'] == 'WINDOW_CLOSED'
    monkeypatch.setattr(queue.shutil, 'disk_usage', lambda _: type('Disk', (), {'free': 0}))
    assert queue.status(ws)['wait_code'] == 'DISK_FULL'


def test_half_a_model_is_no_model(tmp_path, monkeypatch, ready_argmax):
    engine = asr.ArgmaxEngine('/usr/bin/true', tmp_path / 'models', tmp_path / 'tokens')
    whisper = asr.WhisperCppEngine('/usr/bin/true', tmp_path / 'whisper')
    monkeypatch.setattr(asr, 'default_engines', lambda *_: {'argmax': engine, 'whispercpp': whisper})
    argmax, cpp = ({'primary_engine': name, 'primary_model': 'fixture'} for name in ('argmax', 'whispercpp'))
    assert not asr.engine_ready(None, argmax) and not asr.engine_ready(None, cpp)
    engine.model_dir.mkdir(); engine.tokenizer_dir.mkdir(); ready_argmax(engine, 'fixture')
    whisper.model_dir.mkdir(); (whisper.model_dir / 'ggml-fixture.bin').write_bytes(b'1')
    assert asr.engine_ready(None, argmax) and asr.engine_ready(None, cpp)
    part = next(engine.model_dir.rglob('TextDecoder.mlmodelc'))
    part.rename(part.with_name('partial'))
    assert not asr.engine_ready(None, argmax)


@pytest.mark.skipif(sys.platform != 'darwin', reason='the engine of the Mac')
@pytest.mark.parametrize('gone', ['part of the model', 'the folder of another computer'])
def test_the_settings_and_the_queue_agree_on_the_engine(tmp_path, monkeypatch, ready_argmax, gone):
    """The queue sends the student to the settings: they must not answer that everything is ready."""
    ws = Workspace(tmp_path / 'private'); ws.initialize()
    program, cache = tmp_path / 'tools/argmax-cli', tmp_path / 'cache'
    program.parent.mkdir(); program.write_text('#!/bin/sh\n'); program.chmod(0o755)
    settings = course_template()['transcription']
    engine = asr.ArgmaxEngine(str(program), cache / 'whisperkit', cache / 'tokenizers')
    model = ready_argmax(engine, settings['primary_model'])
    proof = {'transcription': True, 'model_cache': str(cache), 'argmax_sha256': asr.file_sha256(program)}
    monkeypatch.setenv('MYNOTES_HOME', str(tmp_path / 'home')); (tmp_path / 'home').mkdir()
    (tmp_path / 'home/tools.json').write_text(json.dumps({'argmax': str(program), 'model_cache': str(cache), 'execution_proof': proof}))

    def agreed():
        ready = onboarding.doctor(ws)['checks']['transcription']['status'] == 'ready'
        assert asr.engine_ready(ws, settings) is ready
        return ready
    assert agreed()
    if gone == 'part of the model':
        (model / 'TextDecoder.mlmodelc').rename(model / 'partial')
        assert not agreed()
    else:  # Restored from a backup: the course still names the folders of the computer it came from.
        settings['tools'] = {'argmax': str(tmp_path / 'other/argmax-cli'), 'model_cache': str(tmp_path / 'other/cache')}
        assert agreed()


def test_an_engine_updated_while_they_wait(coda):
    ws, folder, engine, heard = coda
    for number in range(3):
        lesson(folder, number)
    queue.enqueue(ws)
    Path(engine.executable).write_text('2')
    queue.run(ws, tick=.001)
    assert states(ws) == ['COMPLETED'] * 3
    lesson(folder, 1, 'Copy.wav')
    queue.enqueue(ws); queue.run(ws, tick=.001)
    assert len(heard()) == 3 and shown(ws)['Copy'] == 'COMPLETED'


@pytest.mark.parametrize('second', ['COMPLETED', 'FAILED'])
def test_a_retry_when_the_same_audio_is_also_in_another_file(coda, second):
    ws, folder, engine, heard = coda
    lesson(folder, 1, 'One.wav'); queue.enqueue(ws)
    with queue.database(ws) as conn:
        conn.execute("UPDATE jobs SET status='FAILED',error='ENGINE_ERROR: x'")
    Path(engine.executable).write_text('2')
    lesson(folder, 1, 'Copy.wav')
    assert queue.enqueue(ws)['added'] == 1
    if second == 'COMPLETED':
        queue.run(ws, tick=.001)
    else:
        with queue.database(ws) as conn:
            conn.execute("UPDATE jobs SET status='FAILED',error='ENGINE_ERROR: x'")
    answer = queue.change_job(ws, jobs(ws)[0]['id'], 'retry')
    assert ('era già trascritto' in answer['message']) == (second == 'COMPLETED')
    queue.run(ws, tick=.001)
    assert shown(ws)['One'] == 'COMPLETED' and len(heard()) == 1
    if second == 'FAILED':
        assert 'era già trascritto' in queue.change_job(ws, jobs(ws)[1]['id'], 'retry')['message']
    assert shown(ws) == {'One': 'COMPLETED', 'Copy': 'COMPLETED'} and len(heard()) == 1
    assert all(Path(item['export_text']).read_text().strip() for item in queue.library(ws))


def test_an_interrupted_recording_renamed_meanwhile_goes_on_at_the_first_press(coda):
    ws, folder, engine, heard = coda
    path = lesson(folder, 1); queue.enqueue(ws)
    Worker.stops += [lambda *_: setattr(engine, 'transcribe', die)] * 2
    queue.run(ws, tick=.001)
    path = path.rename(path.with_name('Another name.wav'))
    queue.change_job(ws, jobs(ws)[0]['id'], 'retry')
    queue.run(ws, tick=.001)
    assert states(ws) == ['COMPLETED'] and len(heard()) == 1


@pytest.mark.parametrize('when', ['waiting', 'failed', 'library'])
def test_the_file_is_deleted_and_its_copy_is_there(coda, when):
    ws, folder, _, heard = coda
    one, two = lesson(folder, 1, 'One.wav'), lesson(folder, 1, 'Two.wav')
    assert queue.enqueue(ws)['added'] == 1
    job, = jobs(ws)
    gone, left = (one, 'Two') if job['title'] == 'One' else (two, 'One')
    if when == 'failed':
        with queue.database(ws) as conn:
            conn.execute("UPDATE jobs SET status='FAILED',error='ENGINE_ERROR: x'")
    gone.unlink()
    if when == 'library':
        library.sync(ws)
    if when == 'failed':
        item, = queue.library(ws)
        queue.change_job(ws, item['job_id'], 'retry')
    queue.run(ws, tick=.001)
    assert shown(ws) == {left: 'COMPLETED'} and len(heard()) == 1 and states(ws) == ['COMPLETED']


@pytest.mark.parametrize('name', ['settings.json', 'ui.json', 'wait.json', 'labels.json'])
def test_a_spoiled_file_of_the_queue(coda, name):
    ws, folder, _, _ = coda
    lesson(folder, 1); queue.enqueue(ws)
    path = queue.root(ws) / name
    path.write_text('{"par')
    assert states(ws) == ['QUEUED'] and shown(ws) == {'Lesson 01': 'QUEUED'} and list(path.parent.glob(f'{name}.damaged-*'))
    window(ws); queue.run(ws, tick=.001)
    assert states(ws) == ['COMPLETED']


def test_a_status_that_cannot_be_written_never_stops_the_transcription(coda, monkeypatch):
    ws, folder, _, _ = coda
    lesson(folder, 1); queue.enqueue(ws)

    def full(path, *_, **__):
        raise OSError(28, 'No space left on device', str(path))
    monkeypatch.setattr(asr_progress, 'atomic_json_write', full)
    queue.run(ws, tick=.001)
    manifest = json.loads(Path(queue.library(ws)[0]['transcript_json']).read_text())
    assert states(ws) == ['COMPLETED'] and not manifest.get('quality_summary')


def test_a_full_disk_is_not_a_damaged_file(coda, monkeypatch):
    """With no space left SQLite cannot even read the queue, and only says "disk I/O error"."""
    ws, _, _, _ = coda

    def full(*_, **__):
        raise sqlite3.OperationalError('disk I/O error')
    monkeypatch.setattr(queue.sqlite3, 'connect', full)
    monkeypatch.setattr(queue.shutil, 'disk_usage', lambda _: type('Disk', (), {'free': 0}))
    with pytest.raises(OSError) as error:
        with queue.database(ws):
            pass
    assert told(error.value)[0] == 'DISK_FULL'


@pytest.mark.parametrize('lesson_hours,engine_hours,clock,works', [(4, 3, 1, True), (1, .2, 100, True), (1, 99, 1, False)],
                         ids=['slow computer', 'computer that slept', 'engine that hangs'])
def test_the_time_an_engine_may_take(tmp_path, monkeypatch, lesson_hours, engine_hours, clock, works):
    """Four hours of audio may take more than two, and on Windows the clock goes on while the computer sleeps."""
    def update(*_, **__): pass
    update.state = {'audio_duration_seconds': lesson_hours * 3600}
    waits, wait = [], subprocess.Popen.wait

    def slowly(process, timeout=None):
        if timeout is None or sum(waits) >= engine_hours * 3600:
            return wait(process, timeout)
        waits.append(timeout)
        raise subprocess.TimeoutExpired([], timeout)
    monkeypatch.setattr(subprocess.Popen, 'wait', slowly)
    monkeypatch.setattr(asr.time, 'monotonic', lambda: sum(waits) * clock)
    token = asr._execution.set((tmp_path, update))
    try:
        command = [sys.executable, '-c', f'import time; time.sleep({.2 if works else 60})', '--output-json-full']
        if works:
            assert asr._run(command).returncode == 0
        else:
            with pytest.raises(asr.ASRError, match='TIMEOUT') as error:
                asr._run(command)
            assert explain(error.value)[0] == 'ENGINE_TIMEOUT' and 2 * 3600 <= sum(waits) < 4 * 3600
    finally:
        asr._execution.reset(token)


def wav(path, samples, *, float32=False, length=None):
    data = struct.pack('<f', .1) * samples if float32 else b'\1\0' * samples
    width = 4 if float32 else 2
    size = len(data) if length is None else length
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b'RIFF' + struct.pack('<I', size and 36 + size) + b'WAVEfmt ' + struct.pack(
        '<IHHIIHH', 16, 3 if float32 else 1, 1, 8000, 8000 * width, width, 8 * width) + b'data' + struct.pack('<I', size) + data)
    os.utime(path, (1_700_000_000,) * 2)


@pytest.mark.parametrize('options', [{'float32': True}, {'length': 0}], ids=['32-bit float', 'recorder without battery'])
def test_a_wav_that_only_needs_to_be_converted(setup, options):
    ws, folder, _ = setup
    wav(folder / 'Recorder.wav', 40000, **options); library.sync(ws)
    item, = queue.library(ws)
    assert transcribe(ws, item['id'])['status'] == 'COMPLETED'
    assert 4.9 < json.loads(Path(queue.library(ws)[0]['transcript_json']).read_text())['audio_duration_seconds'] < 5.1


@pytest.mark.parametrize('said', [[], [' [BLANK_AUDIO]'], ['[BLANK_AUDIO]', '[ BLANK_AUDIO ]']], ids=['nothing', 'blank', 'twice'])
def test_a_silent_recording_is_not_a_lesson(setup, tmp_path, monkeypatch, said):
    """Whisper writes [BLANK_AUDIO] where nobody speaks: no text, no notes to pay for, and the student knows why."""
    ws, folder, _ = setup
    engine = asr.WhisperCppEngine('/usr/bin/true', tmp_path)
    engine.name = 'argmax'
    report = {'result': {'language': 'it'}, 'transcription': [{'offsets': {'from': n * 1000, 'to': n * 1000 + 900}, 'text': text} for n, text in enumerate(said)]}
    monkeypatch.setattr(asr, '_run', lambda command, **_: Path(command[-1] + '.json').write_text(json.dumps(report)))
    monkeypatch.setattr(asr, 'default_engines', lambda *_: {'argmax': engine})
    audio(folder); library.sync(ws)
    item, = queue.library(ws)
    model = queue.profile(ws, item)['transcription']['primary_model']
    (tmp_path / f'ggml-{model}.bin').write_bytes(b'1')
    assert transcribe(ws, item['id'])['status'] == 'FAILED'
    job, = jobs(ws)
    assert job['error_code'] == 'NO_SPEECH' and 'non ha trovato parole' in job['error']
