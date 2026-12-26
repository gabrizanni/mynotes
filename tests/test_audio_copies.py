"""A finished transcription keeps its text, not two more copies of the recording: 115 MB of WAV for each hour of lesson."""
import json
import os
from pathlib import Path
import shutil
import signal
import time
import wave

import pytest

from mynotes import asr, asr_recovery, recording_library as library, transcription_queue as queue
from mynotes.transcription import run_transcription
from mynotes.workflow import _generation_lock
from student_helpers import Student, section
from test_queue_to_the_end import Worker, coda, jobs, lesson  # noqa: F401  (coda is a fixture)
from test_recording_library import audio, setup, transcribe  # noqa: F401  (setup is a fixture)
from test_transcription_reliability import Fake, setup as course_folder  # noqa: F401  (a fixture)


def copies(ws):
    return sorted({path for name in ('original*', '*.wav') for path in ws.runs_dir.rglob(f'asr/attempts/*/**/{name}') if path.is_file()})


@pytest.fixture
def kept(setup, monkeypatch):
    """A lesson transcribed by a version that kept everything: the workspace, its recording and its voice."""
    ws, folder, engine = setup
    audio(folder); library.sync(ws)
    with monkeypatch.context() as earlier:
        earlier.setattr(asr, 'spare_audio', lambda *_, **__: [])
        assert transcribe(ws, queue.library(ws)[0]['id'])['status'] == 'COMPLETED'
    item, = queue.library(ws)
    clip = Path(item['transcript_json']).parent / 'attempts' / json.loads(Path(item['transcript_json']).read_text())['attempt_id'] / 'repairs/window-001/part-001/input.wav'
    clip.parent.mkdir(parents=True); clip.write_bytes(b'x')
    assert {path.name for path in copies(ws)} == {'original.wav', 'input.wav'}
    return ws, Path(item['path']), engine


def test_when_it_ends_only_the_recording_of_the_student_is_left(setup):
    ws, folder, engine = setup
    content = audio(folder).read_bytes(); library.sync(ws)
    identifier = queue.library(ws)[0]['id']
    assert transcribe(ws, identifier)['status'] == 'COMPLETED'
    item, = queue.library(ws)
    assert not copies(ws) and Path(item['path']).read_bytes() == content and item['transcription_status'] == 'COMPLETED'
    # What was heard is still good for whoever asks for it again.
    assert queue.enqueue(ws, recording_id=identifier)['added'] == 0
    assert run_transcription(ws, recording_id=identifier)['cache_reused']
    course = queue.profile(ws, item)
    assert asr.transcribe_audio(ws, identifier, course, Path(item['path']), recording_id=identifier)['cache_reused']
    assert engine.calls == 1 and not list(ws.runs_dir.rglob('cache-review')) and not copies(ws)


@pytest.mark.parametrize('goes', ['deleted', 'in the cloud'])
def test_the_recording_goes_away_while_it_is_transcribed(setup, monkeypatch, goes):
    ws, folder, engine = setup
    source = audio(folder); content = source.read_bytes(); library.sync(ws)
    listen, here = engine.transcribe, library.local_audio

    def transcribe_then_lose_it(*args, **options):
        result = listen(*args, **options)
        if goes == 'deleted':
            source.unlink()
        else:
            monkeypatch.setattr(library, 'local_audio', lambda path: here(path) and ws.runs_dir in Path(path).parents)
        return result
    monkeypatch.setattr(engine, 'transcribe', transcribe_then_lose_it)
    transcribe(ws, queue.library(ws)[0]['id'])
    left = copies(ws)
    assert [path.name for path in left] == ['input.wav', 'original.wav'] and left[1].read_bytes() == content
    assert library.drop_copies(ws) == 0 and copies(ws) == left


def killed(*_, **__): os.kill(os.getpid(), signal.SIGKILL)
def told_to_stop(*_, **__): os.kill(os.getpid(), signal.SIGTERM); time.sleep(5)


@pytest.mark.skipif(os.name == 'nt', reason='fork and signals')
@pytest.mark.parametrize('stop', [killed, told_to_stop])
def test_stopped_while_the_copies_go_it_is_finished_all_the_same(coda, stop):
    ws, folder, _, heard = coda
    lesson(folder, 1); library.sync(ws)
    real = asr.spare_audio

    def in_the_child(*_):
        asr.spare_audio = lambda *args, finished: stop() if finished else real(*args, finished=finished)
    Worker.stops.append(in_the_child)
    queue.enqueue(ws)
    queue.run(ws, tick=.01)
    item, = queue.library(ws)
    assert [job['status'] for job in jobs(ws)] == ['COMPLETED'] and item['transcription_status'] == 'COMPLETED' and len(heard()) == 1
    library.drop_copies(ws)
    assert not copies(ws) and Path(item['path']).is_file()


def test_a_new_transcription_after_the_copies_are_gone(setup):
    ws, folder, engine = setup
    audio(folder); library.sync(ws)
    transcribe(ws, queue.library(ws)[0]['id'])
    job, = queue.status(ws)['jobs']
    queue.change_job(ws, job['id'], 'restart')
    with queue.database(ws) as conn:
        conn.execute("UPDATE jobs SET status='RUNNING',pid=?", (os.getpid(),))
    assert queue.run_job(ws, job['id'])['status'] == 'COMPLETED'
    assert engine.calls == 2 and not copies(ws) and queue.library(ws)[0]['transcription_status'] == 'COMPLETED'


def test_what_can_still_be_recovered_keeps_its_audio(setup, monkeypatch):
    """The voice has finished and a later check has not: the attempt is there to be recovered, or looked into."""
    ws, folder, _ = setup
    audio(folder); library.sync(ws)

    def broken(*_, **__):
        raise asr.ASRError('CONFIGURATION: x')
    with monkeypatch.context() as now:
        now.setattr(asr, 'merge_passes', broken)
        now.setattr(asr, 'save_primary_text', lambda *_, **__: None)
        assert transcribe(ws, queue.library(ws)[0]['id'])['status'] == 'FAILED'
    item, = queue.library(ws)
    assert len(copies(ws)) == 2 and asr_recovery.recovery_candidate(queue.asr_directory(ws, item))
    assert library.drop_copies(ws) == 0 and len(copies(ws)) == 2
    job, = queue.status(ws)['jobs']
    queue.change_job(ws, job['id'], 'recover')
    with queue.database(ws) as conn:
        conn.execute("UPDATE jobs SET status='RUNNING',pid=?", (os.getpid(),))
    assert queue.run_job(ws, job['id'])['status'] == 'COMPLETED' and not copies(ws)  # Of both attempts.


def test_a_text_saved_without_its_last_check_keeps_its_audio(setup, monkeypatch):
    ws, folder, _ = setup
    audio(folder); library.sync(ws)

    def broken(*_, **__):
        raise asr.ASRError('CONFIGURATION: x')
    monkeypatch.setattr(asr, 'merge_passes', broken)
    assert transcribe(ws, queue.library(ws)[0]['id'])['status'] == 'COMPLETED'
    assert len(copies(ws)) == 2 and library.drop_copies(ws) == 0 and len(copies(ws)) == 2


def test_a_lesson_of_an_earlier_version(kept):
    ws, source, engine = kept
    content, manifest = source.read_bytes(), Path(queue.library(ws)[0]['transcript_json'])
    before, size = manifest.read_bytes(), sum(path.stat().st_size for path in copies(ws))
    assert library.drop_copies(ws) == size and not copies(ws)
    assert source.read_bytes() == content and manifest.read_bytes() == before  # The notes were written from this file: its print is the same.
    assert queue.library(ws)[0]['transcription_status'] == 'COMPLETED' and library.drop_copies(ws) == 0
    assert run_transcription(ws, recording_id=queue.library(ws)[0]['id'])['cache_reused'] and engine.calls == 1


def deleted(ws, source, _): source.unlink()
def replaced(ws, source, _): source.write_bytes(source.read_bytes()[:-2] + b'zz')
def in_the_cloud(ws, source, patch): patch.setattr(library, 'local_audio', lambda _: False)
def away(ws, source, patch): shutil.rmtree(library.folder(ws))
def text_spoiled(ws, source, _): Path(queue.library(ws)[0]['transcript_json']).write_text('{"status": "COMPLETED"')


def text_changed(ws, source, _):
    path = Path(queue.library(ws)[0]['transcript_json'])
    path.write_text(path.read_text().replace('A complete', 'Another'))


def in_the_bin(ws, source, _):
    from mynotes.lesson_registry import save, snapshot
    value = snapshot(ws)
    next(iter(value['lessons'].values()))['pending_trash'] = [str(copies(ws)[0])]
    save(ws, value)


@pytest.mark.parametrize('change', [deleted, replaced, in_the_cloud, away, text_spoiled, text_changed, in_the_bin])
def test_a_copy_that_may_be_needed_is_not_touched(kept, monkeypatch, change):
    ws, source, _ = kept
    change(ws, source, monkeypatch)
    before = copies(ws)
    assert library.drop_copies(ws) == 0 and copies(ws) == before and len(before) == 3


def test_the_copy_that_became_the_recording_is_not_touched(kept):
    """The student's file is gone and the lesson points to the copy MyNotes had: nothing else is left of that hour."""
    ws, source, _ = kept
    manifest = Path(queue.library(ws)[0]['transcript_json'])
    only = next(path for path in copies(ws) if path.name.startswith('original'))
    manifest.write_text(json.dumps({**json.loads(manifest.read_text()), 'audio_path': str(only)}))
    source.unlink()
    library.drop_copies(ws)
    assert only.is_file()


def test_a_lesson_that_is_working_is_left_for_the_next_time(kept):
    ws, _, _ = kept
    with _generation_lock(ws, '_recordings/' + queue.library(ws)[0]['id']):
        assert library.drop_copies(ws) == 0 and len(copies(ws)) == 3
    assert library.drop_copies(ws) and not copies(ws)


def test_another_recording_in_an_old_attempt_may_be_the_only_copy(kept):
    ws, source, _ = kept
    other = ws.runs_dir / '_recordings' / queue.library(ws)[0]['id'] / 'asr/attempts' / ('b' * 32)
    other.mkdir()
    (other / 'original.wav').write_bytes(source.read_bytes()[:-1] + b'z'); (other / 'input.wav').write_bytes(b'x')
    assert library.drop_copies(ws) and [path.parent for path in copies(ws)] == [other, other]


def test_a_wav_without_the_recording_it_was_made_from_is_not_judged(kept):
    ws, _, _ = kept
    next(path for path in copies(ws) if path.name == 'original.wav').unlink()
    assert library.drop_copies(ws) == 0 and len(copies(ws)) == 2


def test_opening_the_app_frees_the_space(kept):
    from types import SimpleNamespace
    from mynotes.serve import Server
    ws, _, _ = kept
    Server._tidy(SimpleNamespace(workspace=str(ws.root)))
    assert not copies(ws)


@pytest.mark.parametrize('earlier', [False, True], ids=['this version', 'an earlier one'])
def test_the_notes_do_not_need_the_copies(tmp_path, monkeypatch, earlier):
    """Written before, written again and written after: the voice is heard once for each lesson, and nothing seems changed."""
    student = Student(tmp_path, monkeypatch); course = student.course()
    student.import_audio(student.audio('Uno.wav', 2), course, 1)
    with monkeypatch.context() as patch:
        if earlier:
            patch.setattr(asr, 'spare_audio', lambda *_, **__: [])
        word = student.process(course, 1).word
    assert word and bool(copies(student.workspace)) == earlier
    library.drop_copies(student.workspace)
    assert not copies(student.workspace)
    assert student.lesson(course, 1)['in_course_word'] and not student.lesson(course, 1).get('notes_outdated')
    requests = len(student.writer.requests)
    student.process(course, 1)
    assert len(student.writer.requests) == requests  # Nothing new to write, nothing paid.
    assert student.process(course, 1, regenerate=True).word == word
    student.import_audio(student.audio('Due.wav', 3), course, 2)
    assert student.process(course, 2).word == word
    assert 'VOICE2' in section(word, f'{course}-L01') and 'VOICE3' in section(word, f'{course}-L02') and student.voice.calls == 2


def test_an_hour(setup, capsys):
    """What an hour of lesson leaves behind."""
    ws, folder, _ = setup
    folder.mkdir(parents=True, exist_ok=True)
    source = folder / 'An hour.wav'
    with wave.open(str(source), 'wb') as out:
        out.setnchannels(1); out.setsampwidth(2); out.setframerate(16000)
        for _ in range(60):
            out.writeframesraw(b'\1\0' * 960000)
    library.sync(ws)
    size = source.stat().st_size
    assert transcribe(ws, queue.library(ws)[0]['id'])['status'] == 'COMPLETED'
    left = sum(path.stat().st_size for path in ws.root.rglob('*') if path.is_file())
    assert size > 115_000_000 and left < 1_000_000


def test_a_lesson_transcribed_from_the_folder_of_its_course(course_folder, monkeypatch):
    """Its audio was never in the collection of recordings: the path written in the transcript is the one to trust."""
    ws, course, source = course_folder
    with monkeypatch.context() as earlier:
        earlier.setattr(asr, 'spare_audio', lambda *_, **__: [])
        asr.transcribe_audio(ws, 'DEMO-L01', course, source, engines={'fake': Fake()})
    content = source.read_bytes()
    assert len(copies(ws)) == 2 and library.drop_copies(ws) and not copies(ws) and source.read_bytes() == content
    voice = Fake()
    assert asr.transcribe_audio(ws, 'DEMO-L01', course, source, engines={'fake': voice})['cache_reused'] and voice.calls == 0
