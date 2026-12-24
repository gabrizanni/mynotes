"""A stopped import, move or transcription leaves nothing big behind, and what another MyNotes is copying is never touched."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import time

import pytest

from mynotes import asr, audio_sources as sources, file_lock, recording_library as library, transcription_queue as queue
from mynotes.utils import forget_temporaries, temporary_beside
from test_recording_library import audio, setup, transcribe  # noqa: F401  (setup is a fixture)

pytestmark = pytest.mark.skipif(os.name == 'nt', reason='kill -9')
IMPORT = """
import os, signal, sys
from mynotes import audio_sources
from mynotes.workspace import Workspace
def die(*_, **__): os.kill(os.getpid(), signal.SIGKILL)
{}
audio_sources.import_audio(Workspace(__import__('pathlib').Path(sys.argv[1])), [sys.argv[2]])
"""
WHEN = {'while copying': 'os.fsync = die', 'before the copy has its name': 'audio_sources.give_name = die',
        'before the copy is in the list': 'audio_sources.save_policy = die'}


def hidden(folder):
    return [path.name for path in folder.rglob('.*') if path.name.startswith(('.import-', '.mynotes-'))]


@pytest.mark.parametrize('when', WHEN)
def test_an_import_killed_halfway_is_cleaned_up_and_done_again(setup, tmp_path, when):
    ws, folder, _ = setup
    source = audio(tmp_path / 'Phone')
    child = subprocess.run([sys.executable, '-c', IMPORT.format(WHEN[when]), str(ws.root), str(source)], capture_output=True)
    assert child.returncode == -signal.SIGKILL and len(hidden(folder)) == 1, child.stderr
    assert sources.import_audio(ws, [str(source)])['status'] == 'OK'
    assert not hidden(folder) and source.is_file()
    assert [Path(item['path']).read_bytes() for item in queue.library(ws)] == [source.read_bytes()]


def test_opening_the_library_cleans_up_only_what_is_certainly_abandoned(setup, tmp_path):
    ws, folder, _ = setup
    with library.locked(lambda ws: library.temporary_copy(folder, 'import'))(ws) as mine:
        mine.write(b'half')
    names = {'.import-abcd1234': False, '.import-0123abcd-abcd1234': False,  # Just written by an earlier version, by another computer.
             '.import-old_1234': True, '.mynotes-0123abcd-old_1234': True,  # A day ago.
             '.import-notes.txt': True, '.mynotes-backup': True, 'import-abcd1234': True}  # Not names of ours.
    for name, old in names.items():
        (folder / name).write_bytes(b'half')
        if old:
            os.utime(folder / name, (1, 1))
    real = time.time
    # The date of the last change on this disk cannot be set back: look from two days ahead at the old ones.
    kept = {name for name, old in names.items() if not old}
    assert library.tidy(ws) == 4 and {path.name for path in folder.iterdir() if path.is_file()} == set(names)
    library.time = type('Later', (), {'time': staticmethod(lambda: real() + 2 * 86400)})
    try:
        assert library.tidy(ws) == 4 * 4
    finally:
        library.time = time
    assert {path.name for path in folder.iterdir() if path.is_file()} == {'.import-notes.txt', '.mynotes-backup', 'import-abcd1234'}
    assert kept  # Kept while they were recent.


def test_an_import_that_is_working_is_left_alone(setup):
    ws, folder, _ = setup
    with library.locked(lambda ws: library.temporary_copy(folder, 'import'))(ws) as mine:
        mine.write(b'half')
    with (library.directory(ws) / 'operation.lock').open('a+') as lease:
        file_lock.flock(lease, file_lock.LOCK_EX)  # The other app.
        started = time.monotonic()
        assert library.tidy(ws) == 0 and time.monotonic() - started < 10 and hidden(folder)
    assert library.tidy(ws) == 4 and not hidden(folder)


def test_a_stopped_transcription_does_not_keep_copies_of_the_audio(setup, monkeypatch):
    ws, folder, engine = setup
    source = audio(folder); library.sync(ws)
    identifier = queue.library(ws)[0]['id']
    attempts = ws.runs_dir / '_recordings' / identifier / 'asr' / 'attempts'
    real = engine.transcribe
    def stopped(*args, **kwargs):
        raise SystemExit('Transcription interrupted by SIGTERM')
    monkeypatch.setattr(engine, 'transcribe', stopped)
    assert transcribe(ws, identifier)['status'] == 'INTERRUPTED'
    assert not list(attempts.glob('*/original.*')) and not list(attempts.glob('*/input.wav'))
    # Killed: nobody could clean up. One attempt has the same audio, one another audio that may be the only copy left.
    for name, content in (('a' * 32, source.read_bytes()), ('b' * 32, b'another recording')):
        (attempts / name).mkdir()
        (attempts / name / 'original.wav').write_bytes(content); (attempts / name / 'input.wav').write_bytes(b'x')
    monkeypatch.setattr(engine, 'transcribe', real)
    with queue.database(ws) as conn:
        conn.execute("UPDATE jobs SET status='CANCELLED'")
    assert transcribe(ws, identifier)['status'] == 'COMPLETED'
    assert not (attempts / ('a' * 32) / 'original.wav').exists() and not (attempts / ('a' * 32) / 'input.wav').exists()
    assert (attempts / ('b' * 32) / 'original.wav').read_bytes() == b'another recording'
    assert Path(queue.library(ws)[0]['path']).is_file()


def test_a_word_that_was_being_written_leaves_only_a_hidden_file_and_goes_at_the_next_update(tmp_path):
    from mynotes.publication import _lock
    target, other = tmp_path / 'Notes.docx', tmp_path / 'Other.docx'
    mine, of_another = temporary_beside(target), temporary_beside(other)
    mine_of_the_student = tmp_path / '.mynotes-mine.docx'; mine_of_the_student.write_bytes(b'x')
    assert mine.name.startswith('.') and mine.suffix == '.docx'
    with _lock(target):
        assert not mine.exists() and of_another.exists() and mine_of_the_student.exists()
    forget_temporaries(other)
    assert not of_another.exists() and mine_of_the_student.exists()


def test_disks_without_hard_links_get_whole_files_only(setup, tmp_path, monkeypatch):
    ws, folder, _ = setup
    def no_links(*_, **__):
        raise OSError(45, 'Operation not supported')
    monkeypatch.setattr(os, 'link', no_links)
    source = audio(tmp_path / 'Phone')
    seen = []
    real = sources.give_name
    monkeypatch.setattr(sources, 'give_name', lambda a, b: (seen.append((Path(b).exists(), a.stat().st_size)), real(a, b)))
    sources.import_audio(ws, [str(source)])
    assert seen == [(False, source.stat().st_size)] and not hidden(folder)
    identifier = queue.library(ws)[0]['id']
    assert transcribe(ws, identifier)['archive_status'] == 'COMPLETED'  # Moved to "processate" without links too.
    assert Path(queue.library(ws)[0]['path']).read_bytes() == source.read_bytes()
