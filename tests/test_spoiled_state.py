"""A broken copy or sync spoils one file of MyNotes: nothing the student did is lost, and nothing is paid again.

Every file is spoiled in turn, in the same workspace: what is asked after it answers as before.
"""
from contextlib import closing
import json
import sqlite3

import pytest

from student_helpers import Student, plain, section

FILES = ['state/recording-library/lessons.json', 'state/recording-library/transcripts.json', 'state/recording-library/audio-sources.json',
         'state/recording-library/verified-audio.json', 'config/capture.json', 'state/transcription-queue/queue.sqlite3', 'state/mynotes.sqlite3',
         'runs/*/source_pack.json', 'runs/*/lecture_notes.candidate.json', 'runs/_recordings/*/asr/transcript.json', 'runs/_recordings/*/asr/status.json',
         'runs/_batches/*/notes-run.json', 'runs/_batches/*/manifest.json', 'state/published-baselines/*.json', 'state/publication-transactions/*.json',
         'state/asr-active.json', 'archives/word/*/*.json']
SPOIL = {
    'gone': lambda path: path.unlink(),
    'empty': lambda path: path.write_bytes(b''),
    'half': lambda path: path.write_bytes(path.read_bytes()[:path.stat().st_size // 2]),
}


@pytest.mark.parametrize('spoil', SPOIL.values(), ids=SPOIL)
def test_one_file_at_a_time(tmp_path, monkeypatch, spoil):
    student = Student(tmp_path, monkeypatch)
    course = student.course()
    student.import_audio(student.audio('Lezione uno.wav', 2), course, 1)
    assert student.process(course, 1).word
    student.call('library.importTranscript', path=str(student.text('Due.txt', 'TEXTDUE')), course=course, lesson=2)
    word = student.notes(course, 2).word
    student.call('library.importTranscript', path=str(student.text('Tre.txt', 'TEXTTRE')), course=course, lesson=3)
    student.edit_lesson(student.lesson(course, 3)['id'], title='Le scorte')
    student.call('capture.configure', config={'recordBeforeSeconds': 60})

    def seen():
        for method in ('library.lessons', 'queue.status', 'capture.dashboard', 'notes.history'):
            reply = student.call(method)
            assert not reply.error and (not reply.message or plain(reply.message)), (method, reply.message)
        rows = sorted((row['number'], row['title']) for row in student.library()['lessons'] if not row['hidden'])
        return rows, json.loads((student.workspace.config_dir / 'capture.json').read_text())['recordBeforeSeconds']

    before = seen()
    assert (3, 'Le scorte') in before[0] and before[1] == 60
    for name in FILES:
        found = list(student.workspace.root.glob(name))
        assert found, name
        for path in found:
            spoil(path)
        assert seen() == before, name
    reply = student.notes(course, 1, 2, 3)
    assert reply.word == word and (student.voice.calls, len(student.writer.requests)) == (1, 3), reply
    assert [keyword in section(word, f'{course}-L{number:02d}') for number, keyword in enumerate(('VOICE2', 'TEXTDUE', 'TEXTTRE'), 1)] == [True] * 3


@pytest.mark.parametrize('so_far', ['', 'PRAGMA journal_mode=WAL', 'CREATE TABLE recordings (id TEXT PRIMARY KEY, metadata TEXT NOT NULL)'])
def test_a_queue_that_another_process_is_making_now_is_not_a_damaged_one(tmp_path, monkeypatch, so_far):
    """The first time the app opens, the window and the commands it starts arrive together."""
    student = Student(tmp_path, monkeypatch)
    path = student.workspace.state_dir / 'transcription-queue/queue.sqlite3'
    path.parent.mkdir(parents=True, exist_ok=True); path.unlink(missing_ok=True); path.touch()
    with closing(sqlite3.connect(path)) as maker:
        maker.execute(so_far)
        student.workspace.mend()
        for method in ('queue.status', 'library.list'):
            assert not student.call(method).error, method
    assert not list(path.parent.glob('*.damaged*'))
