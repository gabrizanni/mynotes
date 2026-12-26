"""The disk, the database or the student's own hands spoil a file: the Word comes out all the same, or a sentence says what to do.

One row, one fault, between lesson 1 (in the Word, with a remark of the student) and the request for lesson 2.
"""
import json
import os
from pathlib import Path
import shutil
import sqlite3
import time

from docx import Document
import pytest

from mynotes import publication, refusals
from mynotes.batch_recovery import batch_status
from mynotes.cli import main
from mynotes.course_restore import restore_course_word
from student_helpers import Student, words
from test_restore_course_word import word
from test_stops_and_resumes import DONE, desk, pytestmark  # noqa: F401  (a fixture)

ALL = ['OPS-L01', 'OPS-L02', 'My own remark']


def cut(path):
    path.write_bytes(path.read_bytes()[:path.stat().st_size // 2])


def each(pattern, spoil):
    def fault(desk):
        found = list(desk.ws.root.glob(pattern))
        assert found, pattern
        for path in found:
            spoil(path)
    return fault


def clock_back(desk):
    """Everything saved so far comes from two days ahead."""
    ahead = time.time() + 2 * 86400
    for path in filter(lambda path: path.is_file(), desk.ws.root.rglob('*')):
        os.utime(path, (ahead, ahead))


FAULTS = {
    'nothing': lambda desk: None,
    'the database is not a database': each('state/mynotes.sqlite3', lambda path: path.write_bytes(b'something else ' * 99)),
    'half a database': each('state/mynotes.sqlite3', cut),
    'an empty database': each('state/mynotes.sqlite3', lambda path: path.write_bytes(b'')),
    'no database': each('state/mynotes.sqlite3', lambda path: path.unlink()),
    'half the index of the Word': each('state/published-baselines/*.json', cut),
    'half the journal of an update': each('state/publication-transactions/*.json', cut),
    'no state folder': each('state', shutil.rmtree),
    'half a request': each('runs/_batches/*/manifest.json', cut),
    'half the state of a job': each('runs/_batches/*/notes-run.json', cut),
    'no jobs folder': each('runs/_batches', shutil.rmtree),
    'half the notes of lesson 1': each('runs/OPS-L01/lecture_notes.candidate.json', cut),
    'no notes of lesson 1': each('runs/OPS-L01/lecture_notes.candidate.json', lambda path: path.unlink()),
    'no copies of the Word': each('archives', shutil.rmtree),
    'a read-only Word': lambda desk: word(desk).chmod(0o444),
    'the clock went back': clock_back,
}


@pytest.fixture
def written(desk):
    desk.notes([1])
    document = Document(word(desk))
    document.paragraphs[0].insert_paragraph_before('My own remark.')
    document.save(word(desk))
    return desk


def inside(desk):
    text = '\n'.join(paragraph.text for paragraph in Document(word(desk)).paragraphs)
    return [part for part in ALL if part in text]


@pytest.mark.parametrize('fault', FAULTS)
def test_a_spoiled_file_never_stops_the_course(written, fault):
    FAULTS[fault](written)
    assert written.notes([2])['status'] in DONE and inside(written) == ALL
    both = written.notes([1, 2])
    assert both['status'] in DONE and inside(written) == ALL and written.calls() == 2, both.get('problem')


# what happens to the Word, the code, part of the sentence, how it is put right
WORDS = [
    ('cut by a sync', lambda desk: cut(word(desk)), 'course_word_unreadable', 'spostalo o cambiagli nome', 'restore'),
    ('emptied', lambda desk: word(desk).write_bytes(b''), 'course_word_unreadable', 'non si apre', 'restore'),
    ('not writable', lambda desk: word(desk).parent.chmod(0o555), 'course_word_not_writable', 'controlla i permessi', 'resume'),
]


@pytest.mark.parametrize('spoil,code,says,way', [row[1:] for row in WORDS], ids=[row[0] for row in WORDS])
def test_a_word_that_cannot_be_updated_is_never_replaced(written, spoil, code, says, way):
    kept = word(written).read_bytes()
    spoil(written)
    spoiled = word(written).read_bytes()
    stopped = written.notes([2])
    stop = stopped['stop']
    assert (stop['code'], stop['next'], stop['cost']) == (code, 'resume', 'free') and says in stop['message']
    assert batch_status(written.ws, stopped['batch_id'])['stop'] == stop
    assert word(written).read_bytes() == spoiled
    word(written).parent.chmod(0o755)
    if way == 'restore':
        assert stop['can_restore'] and 'non si apre' in restore_course_word(written.ws, 'OPS')['message'] and word(written).read_bytes() == spoiled
        word(written).write_bytes(kept)  # The student had a copy.
    assert written.notes(resume=stopped['batch_id'])['status'] in DONE and inside(written) == ALL and written.calls() == 2


def without_list(**put):
    def spoil(path):
        pack = json.loads(path.read_text()); del pack['sources']
        path.write_text(json.dumps({**pack, **put}))
    return spoil


UNLISTED = {'half a file': cut, 'no file': lambda path: path.unlink(), 'something else': lambda path: path.write_text('[]'),
            'no list': without_list(), 'nothing in the list': without_list(sources=None), 'files without a name': without_list(sources=[{}, 'x'])}


@pytest.mark.parametrize('text,calls', [('as it was', 0), ('corrected', 1), ('deleted', 0)])
@pytest.mark.parametrize('spoil', UNLISTED)
def test_what_a_finished_lesson_was_read_from_is_not_known_any_more(tmp_path, monkeypatch, spoil, text, calls):
    """Not knowing is not a change: only a text that says something else is written again, and the next lesson never waits."""
    student = Student(tmp_path, monkeypatch); course = student.course()
    student.call('library.importTranscript', path=str(student.text('One.txt', 'TEXTONE')), course=course, lesson=1)
    first = student.notes(course, 1)
    student.call('library.importTranscript', path=str(student.text('Two.txt', 'TEXTTWO')), course=course, lesson=2)
    copy, = (Path(row['path']) for row in student.library()['transcripts'] if Path(row['path']).stem == 'One')
    if text == 'corrected':
        copy.write_text(copy.read_text().replace('TEXTONE', 'TEXTNEW'))
    elif text == 'deleted':
        copy.unlink()
    UNLISTED[spoil](student.workspace.runs_dir / f'{course}-L01/source_pack.json')
    assert student.library()['lessons'] and not student.call('notes.plan', course=course, lessons='1,2').error
    asked = len(student.writer.requests)
    done = student.notes(course, 1, 2)
    assert done.status in DONE, done.error
    assert sum(f'{course}-L01' in request.batch_context['lessons'] for request in student.writer.requests[asked:]) == calls
    inside = words(Path(first.data['publication']['output']))
    assert ('TEXTNEW' if calls else 'TEXTONE') in inside and 'TEXTTWO' in inside


def test_a_lost_database_and_a_lost_word_do_not_start_a_new_word(written):
    written.ws.database_path.unlink(); word(written).unlink()
    assert written.notes([2])['stop']['code'] == 'course_word_missing' and not word(written).exists()
    assert restore_course_word(written.ws, 'OPS')['lectures'] == ['OPS-L01', 'OPS-L02'] and written.calls() == 2


def test_a_busy_database_is_waited_for_and_never_set_aside(written, monkeypatch):
    from mynotes.workflow import settle_database
    connect = sqlite3.connect
    monkeypatch.setattr(sqlite3, 'connect', lambda *args, **options: connect(*args, **{'timeout': .2, **options}))  # Not SQLite's own 5 seconds.
    with sqlite3.connect(written.ws.database_path) as busy:
        busy.execute('BEGIN EXCLUSIVE')
        settle_database(written.ws.database_path)
    assert written.ws.database_path.is_file() and not list(written.ws.state_dir.glob('*.damaged-*'))


def test_the_disk_is_full_for_an_instant_after_the_word_was_replaced(written, monkeypatch):
    """MyNotes tries again by itself, and does not take its own lines for the student's."""
    real, failed = publication._journal, []
    def journal(workspace, transaction):
        if transaction['status'] == 'PUBLISHED' and not failed:
            failed.append(1)
            raise OSError(28, 'No space left on device', 'journal')
        return real(workspace, transaction)
    monkeypatch.setattr(publication, '_journal', journal)
    assert written.notes([2])['status'] in DONE and failed and inside(written) == ALL and written.calls() == 2


def test_a_command_never_shows_an_errno(written, monkeypatch, capsys):
    def full(*_, **__): raise OSError(28, 'No space left on device', str(written.ws.root / 'x'))
    monkeypatch.setattr('mynotes.notes_run.run_notes', full)
    assert main(['notes', 'OPS', '--lessons', '2', '--workspace', str(written.ws.root)]) == 2
    said = capsys.readouterr().out
    assert 'Lo spazio sul disco è finito' in said and 'Errno' not in said
    assert 'controlla i permessi' in refusals.said(PermissionError(13, 'Permission denied', '/a/b.docx'))
