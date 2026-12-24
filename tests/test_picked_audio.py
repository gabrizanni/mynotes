"""A lesson the student just downloaded is imported and transcribed now, not in ninety seconds."""
import os
import shutil
import threading
import time
from pathlib import Path

import pytest

from mynotes import audio_sources as sources, ingestion, lesson_registry as registry, recording_library as library, transcription_queue as queue
from mynotes.capture_courses import add_course
from mynotes.transcription import run_transcription
from test_recording_library import audio, setup, transcribe  # noqa: F401


@pytest.fixture
def picked(setup, tmp_path, monkeypatch):
    """The student's own settings (90 seconds) and a shorter wait for the tests."""
    ws, folder, engine = setup
    ws.configuration_store().update(lambda config: config['ingestion'].update(stable_seconds=90) or config)
    monkeypatch.setattr(ingestion, 'SETTLE_SECONDS', 0.8)
    monkeypatch.setattr(ingestion, 'SETTLE_LIMIT', 2.5)
    return ws, folder, engine, tmp_path / 'Downloads'


def distinct(folder, count):
    paths = []
    for number in range(count):
        path = audio(folder, f'Lesson {number}.wav')
        content = bytearray(path.read_bytes())
        content[-2] = number + 1
        path.write_bytes(content)
        paths.append(str(path))
    return paths


class Copying(threading.Thread):
    """Another program that is still writing the file."""

    def __init__(self, path, seconds):
        super().__init__(daemon=True)
        self.path, self.until, self.stopped = Path(path), time.monotonic() + seconds, threading.Event()
        self.start()

    def run(self):
        while time.monotonic() < self.until and not self.stopped.wait(0.1):
            with self.path.open('ab') as out:
                out.write(b'\0\0' * 100)


def test_a_file_saved_a_moment_ago_is_imported_and_transcribed_at_once(setup, tmp_path):
    ws, _, engine = setup
    ws.configuration_store().update(lambda config: config['ingestion'].update(stable_seconds=90) or config)
    source = audio(tmp_path / 'Downloads')
    started = time.monotonic()
    assert registry.inspect_imports(ws, [str(source)])[0]['duration'] == 4
    result = registry.import_items(ws, [{'path': str(source)}])
    assert 2.5 < time.monotonic() - started < 45  # Not the 90 seconds of a watched folder.
    item, = queue.library(ws)
    assert item['stable'] and item['can_transcribe'] and 'enqueue' in item['actions'] and not item['blocking_reasons']
    assert Path(item['path']).stat().st_mtime_ns == source.stat().st_mtime_ns  # The lesson keeps its own date.
    done = run_transcription(ws, recording_id=result['imported'][0]['recording_id'], engines={'argmax': engine})
    assert done['status'] == 'COMPLETED' and engine.calls == 1


def test_an_imported_copy_can_be_queued_and_tried_again_at_once(picked):
    ws, _, engine, downloads = picked
    sources.import_audio(ws, [str(audio(downloads))])
    item, = queue.library(ws)
    assert queue.enqueue(ws, recording_id=item['id'])['added'] == 1
    job = queue.status(ws)['jobs'][0]
    with queue.database(ws) as conn:
        conn.execute("UPDATE jobs SET status='FAILED',error='x' WHERE id=?", (job['id'],))
    queue.change_job(ws, job['id'], 'retry')
    assert queue.status(ws)['jobs'][0]['status'] == 'QUEUED'


def test_the_lesson_that_received_the_copy_can_be_transcribed_at_once(picked):
    ws, _, engine, downloads = picked
    code = add_course(ws, 'Mathematics')['course']['code']
    sources.import_audio(ws, [str(audio(downloads, f'{code}_L01.wav'))], course=code, lesson=1)
    assert run_transcription(ws, f'{code}-L01', engines={'argmax': engine})['status'] == 'COMPLETED'


def test_several_files_wait_together(picked):
    ws, _, _, downloads = picked
    paths = distinct(downloads, 5)
    started = time.monotonic()
    result = registry.import_items(ws, [{'path': path} for path in paths])
    assert len(result['imported']) == 5 and time.monotonic() - started < 3.8  # One after the other they would take 4.
    assert result['message'] == '5 audio riconosciuti nella raccolta.'


def test_a_file_that_is_still_growing_is_refused_by_name(picked):
    ws, folder, _, downloads = picked
    ready, growing = distinct(downloads, 2)
    copying = Copying(growing, 30)
    try:
        for attempt in (lambda: registry.inspect_imports(ws, [ready, growing]),
                        lambda: registry.import_items(ws, [{'path': ready}, {'path': growing}])):
            with pytest.raises(ValueError, match='Il file è ancora in copia: Lesson 1.wav') as error:
                attempt()
            assert 'Aspetta che finisca e riprova' in str(error.value)
    finally:
        copying.stopped.set()
        copying.join()
    assert queue.library(ws) == [] and not list(folder.glob('.import-*'))


def test_a_copy_that_ends_while_mynotes_waits_is_accepted(picked):
    ws, _, _, downloads = picked
    source = audio(downloads)
    Copying(source, 0.6)
    assert sources.import_audio(ws, [str(source)])['imported'][0]['duplicate'] is False


def test_a_file_that_changes_after_the_wait_is_not_imported(picked, monkeypatch):
    ws, _, _, downloads = picked
    source = audio(downloads)
    ready = sources.settled(ws, [str(source)])
    with source.open('ab') as out:
        out.write(b'\0\0')
    with pytest.raises(ValueError, match='Il file è ancora in copia'):
        sources.import_audio(ws, [str(source)], ready=ready)
    assert queue.library(ws) == []


def test_an_empty_file_says_so(picked):
    ws, _, _, downloads = picked
    source = audio(downloads)
    source.write_bytes(b'')
    with pytest.raises(ValueError, match='Il file è vuoto: A lecture from my phone.wav'):
        sources.inspect_audio(ws, str(source))


def test_a_recorder_with_its_clock_ahead_is_not_refused_for_ever(picked):
    ws, _, _, downloads = picked
    source = audio(downloads)
    future = time.time() + 86_400
    os.utime(source, (future, future))
    sources.import_audio(ws, [str(source)])
    assert queue.library(ws)[0]['can_transcribe']


def test_watched_folders_and_rewritten_copies_keep_the_longer_rule(picked):
    ws, folder, _, downloads = picked
    dropped = audio(folder, 'Dropped in the folder.wav')
    assert not queue.library(ws)[0]['can_transcribe']
    dropped.unlink()
    sources.import_audio(ws, [str(audio(downloads))])
    copy = Path(queue.library(ws)[0]['path'])
    with copy.open('ab') as out:
        out.write(b'\0\0')
    item, = queue.library(ws)
    assert not item['stable'] and [reason['code'] for reason in item['blocking_reasons']] == ['AUDIO_NOT_FINAL']


def test_the_wait_does_not_hold_the_library(picked):
    ws, _, _, downloads = picked
    source = audio(downloads)
    results = []
    importing = threading.Thread(target=lambda: results.append(sources.import_audio(ws, [str(source)])))
    importing.start()
    time.sleep(0.1)
    library.sync(ws)
    assert not results
    importing.join()
    assert results[0]['status'] == 'OK'


def test_audio_given_to_a_lesson_waits_a_moment_too(picked):
    ws, _, engine, downloads = picked
    code = add_course(ws, 'Mathematics')['course']['code']
    source = audio(downloads)
    assert run_transcription(ws, f'{code}-L01', source, engines={'argmax': engine})['status'] == 'COMPLETED'
    growing = audio(downloads, 'Growing.wav')
    copying = Copying(growing, 30)
    try:
        with pytest.raises(RuntimeError, match='AUDIO_UNAVAILABLE: Il file è ancora in copia'):
            run_transcription(ws, f'{code}-L02', growing, engines={'argmax': engine})
    finally:
        copying.stopped.set()
        copying.join()


@pytest.mark.parametrize('duplicates,message', [
    ([False], '1 audio riconosciuto nella raccolta.'),
    ([True], '1 audio riconosciuto nella raccolta. Era già presente: non è stato copiato di nuovo.'),
    ([False, True], '2 audio riconosciuti nella raccolta. Uno era già presente e non è stato copiato di nuovo.'),
    ([True, True, False], '3 audio riconosciuti nella raccolta. 2 erano già presenti e non sono stati copiati di nuovo.')])
def test_the_message_counts_in_plain_italian(duplicates, message):
    assert sources.recognised([{'duplicate': value} for value in duplicates]) == message


def test_notes_find_the_text_of_an_imported_lesson_when_no_collection_was_chosen(picked):
    """On a new installation nobody has chosen a collection yet, so no TXT is exported."""
    from mynotes.notes_sources import prepare
    from mynotes.capture import read_json
    ws, _, engine, downloads = picked
    (library.directory(ws) / 'settings.json').unlink()
    shutil.rmtree(ws.state_dir / 'last-good')  # Never chosen, so there is no copy to bring back.
    code = add_course(ws, 'Mathematics')['course']['code']
    lesson = f'{code}-L03'
    imported = sources.import_audio(ws, [str(audio(downloads))], course=code, lesson=3)['imported'][0]['recording_id']
    assert prepare(ws, [lesson])[0][0]['reason'] == 'MISSING_TRANSCRIPT'  # Never transcribes by itself.
    assert engine.calls == 0
    run_transcription(ws, recording_id=imported, engines={'argmax': engine})
    assert prepare(ws, [lesson])[0] == [] and engine.calls == 1
    pack = read_json(ws.runs_dir / lesson / 'source_pack.json')
    assert pack['transcription']['capture_recording_id'] == imported and pack['availability']['transcript']
