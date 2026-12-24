"""A damaged or empty recording: one sentence that says what to do, the same code everywhere, no technical text."""
import os
import time

import av
import pytest

from mynotes import asr, audio_sources as sources, ingestion, recording_library as library, transcription_queue as queue
from mynotes.asr_outcome import DAMAGED, explain
from test_recording_library import audio, setup, transcribe  # noqa: F401  (setup is a fixture)


@pytest.fixture(scope='module')
def m4a(tmp_path_factory):
    """A minute of noise as a phone saves it, and as an app sends it (the index at the start)."""
    folder = tmp_path_factory.mktemp('m4a')
    made = {}
    for name, options in (('phone', {}), ('sent', {'movflags': 'faststart'})):
        path = folder / f'{name}.m4a'
        with av.open(str(path), 'w', options=options) as out:
            stream = out.add_stream('aac', rate=16000); stream.layout = 'mono'
            for second in range(60):
                frame = av.AudioFrame(format='s16', layout='mono', samples=16000)
                frame.planes[0].update(os.urandom(32000)); frame.sample_rate = 16000; frame.pts = second * 16000
                for packet in stream.encode(frame): out.mux(packet)
            for packet in stream.encode(None): out.mux(packet)
        made[name] = path.read_bytes()
    return made


def saved(folder, content, name='Lezione.m4a'):
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / name; path.write_bytes(content); os.utime(path, (1_700_000_000,) * 2)
    return path


def cut(data, part): return data[:int(len(data) * part)]
def hole(data): return data[:len(data) // 3] + bytes(20000) + data[len(data) // 3 + 20000:]


@pytest.mark.parametrize('name,part', [('phone', .6), ('phone', .99), ('sent', .6), ('sent', .9)])
def test_a_file_cut_short_is_refused_when_it_is_chosen(setup, tmp_path, m4a, name, part):
    ws, folder, _ = setup
    path = saved(tmp_path / 'Phone', cut(m4a[name], part))
    with pytest.raises(ValueError, match='incompleto o rovinato') as error:
        sources.import_audio(ws, [str(path)])
    assert str(error.value) == f'Lezione.m4a: {DAMAGED}' and path.is_file() and queue.library(ws) == []


@pytest.mark.parametrize('name', ['phone', 'sent'])
def test_a_whole_file_is_accepted_at_once(setup, tmp_path, m4a, name):
    ws, _, _ = setup
    path = saved(tmp_path / 'Phone', m4a[name])
    ready = ingestion.settle([path], 0)
    started = time.monotonic()
    assert 59 < sources.inspect_audio(ws, path, ready)['duration'] < 61 and time.monotonic() - started < 2  # It would wait 3.
    assert sources.import_audio(ws, [str(path)])['status'] == 'OK'


@pytest.mark.parametrize('spoil', [lambda data: cut(data, .6), hole], ids=['cut', 'hole'])
def test_a_damaged_file_already_in_the_folder_is_said_once_and_plainly(setup, m4a, spoil):
    ws, folder, _ = setup
    path = saved(folder, spoil(m4a['sent'])); library.sync(ws)
    identifier = queue.library(ws)[0]['id']
    assert transcribe(ws, identifier)['message'] == DAMAGED
    item = queue.library(ws)[0]
    assert [(row['cause'], row['message']) for row in item['warnings'] if row['code'] == 'TRANSCRIPTION_FAILED'] == [
        ('AUDIO_DAMAGED', 'Trascrizione non riuscita. ' + DAMAGED)]
    job, = queue.status(ws)['jobs']
    assert (job['error_code'], job['error']) == ('AUDIO_DAMAGED', DAMAGED) and path.is_file()
    logs = ''.join(log.read_text(errors='replace') for log in ws.runs_dir.rglob('*.log'))
    assert 'Invalid data' in logs  # The technical detail is kept for whoever has to look into it.


def test_an_empty_file_says_that_waiting_is_useless(setup, tmp_path, monkeypatch):
    monkeypatch.setattr(ingestion, 'SETTLE_SECONDS', .8)
    ws, folder, _ = setup
    with pytest.raises(ValueError, match='Aspettare non serve'):
        sources.import_audio(ws, [str(saved(tmp_path / 'Phone', b''))])
    fresh = saved(tmp_path / 'Phone', b'', 'Adesso.m4a'); os.utime(fresh)
    with pytest.raises(ValueError, match='Se lo stai ancora scaricando aspetta'):
        sources.import_audio(ws, [str(fresh)])
    saved(folder, b'')
    item, = queue.library(ws)
    assert [row['code'] for row in item['blocking_reasons']] == ['AUDIO_EMPTY'] and not item['can_transcribe']
    os.utime(item['path'])
    assert [row['code'] for row in queue.library(ws)[0]['blocking_reasons']] == ['AUDIO_NOT_FINAL']


@pytest.mark.parametrize('error,code', [
    ('Audio normalization failed with afconvert and PyAV: [Errno 1094995529] Invalid data found when processing input', 'AUDIO_DAMAGED'),
    ('Audio normalization failed with afconvert and PyAV: [Errno 28] No space left on device', 'DISK_FULL'),
    ('ENGINE_ERROR: argmax-cli: Fatal error: Unexpectedly found nil', 'ENGINE_FAILED'),
    ('ENGINE_START: argmax-cli: [Errno 2] No such file or directory', 'ENGINE_FAILED'),
    ('TIMEOUT: argmax-cli exceeded 7200 seconds', 'ENGINE_TIMEOUT'),
    ('Worker stopped before completion', 'INTERRUPTED'),
    ('INPUT_CHANGED: audio changed while transcribing; previous transcript preserved', 'AUDIO_CHANGED'),
    ('Argmax finished without a readable timestamped transcript', 'NO_SPEECH'),
    ('MODEL_NOT_READY: completa o ripara i componenti locali nel setup; nessun motore avviato', 'MODEL_NOT_READY'),
    ('Completa il setup della trascrizione locale', None)])
def test_every_failure_has_a_sentence_and_a_code(error, code):
    found, sentence = explain(error)
    assert found == code and not any(word in sentence for word in ('Errno', 'argmax', 'PyAV', 'exceeded', 'changed', '_'))
