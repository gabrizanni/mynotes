"""A phone or a recorder may save any of these: each is encoded here for real, then read by the converter of every system."""
import os
import re
import shutil
import wave
from fractions import Fraction
from math import pi, sin
from pathlib import Path
from array import array

import av
import pytest

from mynotes import asr, transcription_queue as queue
from mynotes.audio_sources import import_audio, inspect_audio, playable
from mynotes.configuration import AUDIO_TYPES, course_template
from mynotes.course_links import OTHER_AUDIO, link_course_folder
from mynotes.resources import default_configuration
from mynotes.workspace import Workspace

SECONDS = 3
# Encoder, container, rate, layout; the ones not here are AAC in the container of their name. `video`: a picture comes first.
MADE = {'.mp3': ('libmp3lame', 'mp3', 44100, 'mono'), '.mp2': ('mp2', 'mp2', 44100, 'mono'), '.wav': ('pcm_s16le', 'wav', 44100, 'mono'),
        '.aac': ('aac', 'adts', 44100, 'mono'), '.aif': ('pcm_s16be', 'aiff', 44100, 'mono'), '.aiff': ('pcm_s16be', 'aiff', 44100, 'mono'),
        '.amr': ('libopencore_amrnb', 'amr', 8000, 'mono'), '.caf': ('pcm_s16le', 'caf', 44100, 'mono'), '.flac': ('flac', 'flac', 44100, 'mono'),
        '.oga': ('libvorbis', 'ogg', 44100, 'stereo'), '.ogg': ('libvorbis', 'ogg', 44100, 'stereo'), '.opus': ('libopus', 'ogg', 48000, 'mono'),
        '.wma': ('wmav2', 'asf', 44100, 'stereo'), '.wmv': ('wmav2', 'asf', 44100, 'stereo'), '.webm': ('libopus', 'webm', 48000, 'mono'),
        '.avi': ('libmp3lame', 'avi', 44100, 'mono'), '.3ga': ('aac', '3gp', 44100, 'mono'), '.3gp': ('libopencore_amrnb', '3gp', 8000, 'mono'),
        '.mka': ('aac', 'matroska', 44100, 'mono'), '.mkv': ('aac', 'matroska', 44100, 'mono'), '.mov': ('aac', 'mov', 44100, 'mono')}
VIDEO = {'.avi', '.m4v', '.mkv', '.mov', '.mp4', '.wmv'}
# The PyAV of the Windows installer reads all of them and cannot write some: there, recordings made before by the other one.
READY = os.environ.get('MYNOTES_TEST_RECORDINGS')


def record(path):
    """Three seconds of a 440 Hz tone, in the format that the name says."""
    if READY:
        shutil.copyfile(Path(READY) / f'tone{path.suffix}', path)
        return path
    codec, container, rate, layout = MADE.get(path.suffix, ('aac', 'mp4', 44100, 'mono'))
    tone = av.AudioFrame(format='s16', layout='mono', samples=rate * SECONDS)
    tone.sample_rate = rate
    tone.planes[0].update(array('h', (int(12000 * sin(2 * pi * 440 * n / rate)) for n in range(rate * SECONDS))).tobytes())
    with av.open(str(path), 'w', format=container) as out:
        if path.suffix in VIDEO:
            film = out.add_stream('mpeg4', rate=5)
            film.width = film.height = 64
            film.pix_fmt = 'yuv420p'
        sound = out.add_stream(codec, rate=rate)
        sound.layout = layout
        sound.bit_rate = 12200 if 'amr' in codec else 96000
        if path.suffix in VIDEO:
            for _ in range(5 * SECONDS):
                out.mux(film.encode(av.VideoFrame(64, 64, 'yuv420p')))
            out.mux(film.encode(None))
        sound.codec_context.open(strict=False)
        # Some encoders want frames of their own size only.
        pieces = av.AudioResampler(format=sound.format.name, layout=layout, rate=rate, frame_size=sound.frame_size or 1024)
        at = 0
        for frame in [*pieces.resample(tone), *pieces.resample(None)]:
            frame.pts, frame.time_base, at = at, Fraction(1, rate), at + frame.samples
            out.mux(sound.encode(frame))
        out.mux(sound.encode(None))
    return path


def heard(path):
    """How long it lasts, and the note: a tone crosses zero twice for each wave."""
    with wave.open(str(path)) as sound:
        assert sound.getnchannels() == 1 and sound.getsampwidth() == 2
        rate, values = sound.getframerate(), array('h', sound.readframes(sound.getnframes()))
    middle = values[rate // 2:rate * 5 // 2]
    assert max(middle) > 3000
    return len(values) / rate, sum((a < 0) != (b < 0) for a, b in zip(middle, middle[1:])) / 2 / (len(middle) / rate)


@pytest.fixture
def ws(tmp_path):
    value = Workspace.from_value(tmp_path / 'workspace')
    value.initialize()
    config = value.configuration_store().load()
    course = course_template()
    course.update(code='HIST', name='Storia')
    config['courses'].append(course)
    config['ingestion']['stable_seconds'] = 0
    value.configuration_store().save(config)
    (tmp_path / 'HIST').mkdir()
    return value


@pytest.mark.parametrize('suffix', AUDIO_TYPES)
def test_every_type_in_the_list_is_really_read(tmp_path, suffix):
    source = record(tmp_path / f'Storia 1{suffix}')
    asr._normalize_with_pyav(source, tmp_path / 'pyav.wav')  # Windows and Linux.
    for converted in (tmp_path / 'pyav.wav', asr.normalize_audio(source, tmp_path / 'here.wav')):
        seconds, note = heard(converted)
        assert abs(seconds - SECONDS) < 0.2 and abs(note - 440) < 5


def test_the_library_an_import_and_a_linked_folder_take_the_same_types(ws, tmp_path, monkeypatch):
    monkeypatch.setattr('mynotes.ingestion.SETTLE_SECONDS', 0)
    audio = tmp_path / 'Audio'
    audio.mkdir()
    files = {record(audio / f'Storia {number}{suffix}') for number, suffix in enumerate(AUDIO_TYPES, 1)}
    for path in files:
        assert abs(inspect_audio(ws, path)['duration'] - SECONDS) < 0.3, path.name
    report = link_course_folder(ws, 'HIST', tmp_path / 'HIST', recordings=audio)
    assert report['recordings_found'] == {'folder': str(audio), 'total': len(files), 'by_course': {'HIST': len(files)}, 'unknown': 0}
    assert {item['path'] for item in queue.library(ws)} == {str(path) for path in files}
    assert len(import_audio(ws, [str(path) for path in files])['imported']) == len(files)


def test_a_workspace_made_before_gets_the_new_types_and_keeps_its_own(ws):
    config = ws.configuration_store().load()
    config['ingestion']['audio_extensions'] = ['.m4a', '.wav', '.mp3', '.caf', 'XYZ']
    ws.configuration_store().save(config)
    assert ws.configuration_store().load()['ingestion']['audio_extensions'] == [*AUDIO_TYPES, '.xyz']


def test_the_app_has_the_same_list():
    types = {suffix.lstrip('.') for suffix in default_configuration()['ingestion']['audio_extensions']}
    app = Path(__file__).parents[1] / 'desktop'
    for file, name in (('src-tauri/src/paths.rs', 'PLAYABLE_EXTENSIONS'), ('src/features/library/model.ts', 'DEFAULT_AUDIO_EXTENSIONS')):
        listed = re.search(rf'const {name}[^=]*=\s*&?\[(.*?)\]', (app / file).read_text(encoding='utf-8'), re.S)[1]
        assert set(re.findall(r'"(\w+)"', listed)) == types, file


def test_a_folder_of_files_that_are_not_read_says_why(ws, tmp_path):
    assert not OTHER_AUDIO & set(AUDIO_TYPES)
    audio = tmp_path / 'Audio'
    (audio / 'Storia').mkdir(parents=True)
    for name in ('Storia 1.dss', 'Storia/lez 2.DSS', 'Storia/lez 3.dvf', '.nascosto.dss', 'slide.pdf'):
        (audio / name).write_bytes(b'x')
    found = link_course_folder(ws, 'HIST', tmp_path / 'HIST', recordings=audio, dry_run=True)['recordings_found']
    assert found['total'] == 0 and found['unsupported'] == {'.dss': 2, '.dvf': 1}
    assert found['message'] == 'MyNotes non legge 3 file audio di questa cartella (.dss, .dvf): convertili in M4A o MP3.'
    (audio / 'Storia 1.dss').unlink()
    (audio / 'Storia/lez 2.DSS').unlink()
    record(audio / 'Storia 4.amr')
    found = link_course_folder(ws, 'HIST', tmp_path / 'HIST', recordings=audio)['recordings_found']
    assert found['total'] == 1 and found['message'] == 'MyNotes non legge un file audio di questa cartella (.dvf): convertilo in M4A o MP3.'


def test_a_recording_is_heard_also_where_the_player_does_not_know_its_format(ws, tmp_path):
    """The AppImage has no decoder for AAC. The copy is not a recording of the library, and only the last one takes space."""
    first, second = record(tmp_path / 'Storia 1.m4a'), record(tmp_path / 'Storia 2.m4a')
    copy = playable(ws, str(first))
    seconds, note = heard(copy)
    assert abs(seconds - SECONDS) < 0.2 and abs(note - 440) < 5 and copy.parent == ws.state_dir / 'listening'
    made = copy.stat().st_mtime_ns
    assert playable(ws, str(first)) == copy and copy.stat().st_mtime_ns == made
    other = playable(ws, str(second))
    assert other != copy and list(copy.parent.iterdir()) == [other]
    second.write_bytes(first.read_bytes() + b'\0')  # Another sound in the same place.
    assert playable(ws, str(second)) != other
    (tmp_path / 'Storia 3.m4a').write_bytes(b'not a sound')
    with pytest.raises(asr.ASRError):
        playable(ws, str(tmp_path / 'Storia 3.m4a'))
    with pytest.raises(ValueError, match='non supportato'):
        playable(ws, str(Path(__file__)))
    assert len(list(copy.parent.iterdir())) == 1


if __name__ == '__main__':  # Makes the recordings of MYNOTES_TEST_RECORDINGS.
    folder, READY = Path(READY), None
    for suffix in AUDIO_TYPES:
        record(folder / f'tone{suffix}')
