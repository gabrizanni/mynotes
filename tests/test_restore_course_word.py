"""A course Word that was deleted for good comes back from the kept copies, with the lessons written meanwhile."""
import errno
import json
from pathlib import Path
import shutil

from docx import Document
import pytest

from mynotes import course_restore, publication
from mynotes.batch_recovery import batch_status
from mynotes.cli import main
from mynotes.course_restore import can_restore, restore_course_word
from mynotes.lesson_registry import listing
from test_stops_and_resumes import desk, pytestmark  # noqa: F401  (a fixture)


def word(desk):
    return publication._target(publication._course(desk.ws.configuration_store().load(), 'OPS'), desk.ws)


def edit(desk, text):
    document = Document(word(desk))
    next(p for p in document.paragraphs if 'settles' in p.text).insert_paragraph_before(text)
    document.save(word(desk))


@pytest.fixture
def course(desk, tmp_path):
    """Lesson 1 and a remark of the student are in the last copy; another remark came after it. The Word has its own folder."""
    folder = tmp_path / 'cloud' / 'course'
    config = desk.ws.configuration_store().load()
    config['courses'][0].setdefault('files', {})['handout'] = str(folder / 'Notes.docx')
    desk.ws.configuration_store().save(config)
    desk.notes([1])
    edit(desk, 'Before the last update.')
    desk.notes([1], regenerate=True)
    edit(desk, 'After the last update.')
    desk.does('write')
    return desk


def spoil_copies(desk):
    for path in [*(desk.ws.runs_dir / '_course_updates').rglob('*.docx'), *desk.ws.archives_dir.rglob('*.docx')]:
        path.write_bytes(path.read_bytes()[:200])


def spoil_last_copy(desk):
    for path in (desk.ws.runs_dir / '_course_updates').rglob('*.docx'):
        path.write_bytes(b'half a file')


def move_course(desk):
    config = desk.ws.configuration_store().load()
    config['courses'][0]['files']['handout'] = str(word(desk).parent.parent.with_name('new cloud') / 'Notes.docx')
    desk.ws.configuration_store().save(config)


def lose_notes(desk):
    spoil_copies(desk)
    for path in desk.ws.runs_dir.glob('OPS-L*/lecture_notes.candidate.json'):
        path.unlink()


# what happened to the Word; what else; the outcome; the student's remarks that come back; its lessons
LOST = [
    ('the file was deleted', lambda d: word(d).unlink(), 'RESTORED', ['Before the last update.'], [1, 2]),
    ('its whole folder was deleted', lambda d: shutil.rmtree(word(d).parent.parent), 'RESTORED', ['Before the last update.'], [1, 2]),
    ('the course has another folder now', lambda d: (shutil.rmtree(word(d).parent), move_course(d)), 'RESTORED', ['Before the last update.'], [1, 2]),
    ('the last copy is damaged', lambda d: (word(d).unlink(), spoil_last_copy(d)), 'RESTORED', ['Before the last update.'], [1, 2]),
    ('every copy is damaged', lambda d: (word(d).unlink(), spoil_copies(d)), 'REBUILT', [], [1, 2]),
]


@pytest.mark.parametrize('lose,status,remarks,lessons', [row[1:] for row in LOST], ids=[row[0] for row in LOST])
def test_a_lost_word_comes_back_with_what_was_written_meanwhile(course, lose, status, remarks, lessons):
    lose(course)
    second = course.notes([2])
    stop = second['stop']
    assert second['status'] == 'COURSE_WORD_MISSING' and stop['can_restore'] and '«Ripristina il Word»' in stop['message']
    row = next(row for row in listing(course.ws) if row['in_course_word'])
    assert row['course_word'] is None and row['can_restore_word'] is True
    paid = course.calls()
    result = restore_course_word(course.ws, 'ops')
    print(result['message'])
    assert result['status'] == status and course.calls() == paid and not result['not_restored']
    assert Path(result['output']) == word(course) and result['lectures'] == [f'OPS-L{n:02d}' for n in lessons]
    text = '\n'.join(p.text for p in Document(word(course)).paragraphs)
    assert all(f'how OPS-L{n:02d} settles' in text for n in lessons)
    assert [remark for remark in ('Before the last update.', 'After the last update.') if remark in text] == remarks
    assert (result['copy_date'] is not None) == (status == 'RESTORED') and 'modifiche fatte a mano' in result['message']
    assert batch_status(course.ws, second['batch_id'])['stop'] is None  # Nothing is left to resume.
    assert not any(row['can_restore_word'] for row in listing(course.ws))
    assert course.notes([1, 2])['already_in_word'] == ['OPS-L01', 'OPS-L02'] and course.calls() == paid
    assert restore_course_word(course.ws, 'OPS')['status'] == 'ALREADY_THERE'


def test_a_word_that_came_back_is_left_alone(course):
    kept = word(course).read_bytes()
    assert restore_course_word(course.ws, 'OPS')['status'] == 'ALREADY_THERE' and word(course).read_bytes() == kept


def test_a_word_that_comes_back_during_the_restore_is_left_alone(course, monkeypatch):
    word(course).unlink()
    real = shutil.copyfile
    def slow(source, target):
        real(source, target)
        word(course).write_bytes(b'the cloud brought it back')
    monkeypatch.setattr(course_restore.shutil, 'copyfile', slow)
    assert restore_course_word(course.ws, 'OPS')['status'] == 'ALREADY_THERE'
    assert word(course).read_bytes() == b'the cloud brought it back'


def test_with_nothing_kept_it_says_so(course, capsys):
    word(course).unlink(); lose_notes(course)
    assert not can_restore(course.ws, 'OPS')
    assert main(['course', 'restore-word', 'OPS', '--workspace', str(course.ws.root), '--json']) == 2
    result = json.loads(capsys.readouterr().out)
    assert result['status'] == 'NOTHING_TO_RESTORE' and result['not_restored'] == ['OPS-L01'] and not word(course).exists()


@pytest.mark.parametrize('spoiled', [False, True], ids=['from a copy', 'from the notes'])
def test_a_full_disk_changes_nothing_and_the_command_can_be_repeated(course, monkeypatch, spoiled):
    word(course).unlink()
    if spoiled:
        spoil_copies(course)
    def full(*_): raise OSError(errno.ENOSPC, 'No space left on device')
    with monkeypatch.context() as patch:
        patch.setattr(course_restore.shutil, 'copyfile', full)
        patch.setattr(publication, '_journal', full)
        with pytest.raises(publication.PublicationError, match='Lo spazio sul disco è finito'):
            restore_course_word(course.ws, 'OPS')
    assert not list(word(course).parent.glob('*.docx')) and can_restore(course.ws, 'OPS')
    assert course.notes([2])['status'] == 'COURSE_WORD_MISSING'
    assert restore_course_word(course.ws, 'OPS')['status'] == ('REBUILT' if spoiled else 'RESTORED')


def test_two_courses_are_restored_each_by_itself(course):
    other = json.loads(json.dumps(course.ws.configuration_store().load()))
    other['courses'].append({**other['courses'][0], 'code': 'LAW', 'files': {'handout': str(word(course).with_name('Law.docx'))}})
    course.ws.configuration_store().save(other)
    pack = json.loads((course.ws.runs_dir / 'OPS-L02/source_pack.json').read_text().replace('OPS-L02', 'LAW-L01'))
    (course.ws.runs_dir / 'LAW-L01').mkdir()
    (course.ws.runs_dir / 'LAW-L01/source_pack.json').write_text(json.dumps(pack))
    from mynotes.notes_run import run_notes
    law = Path(run_notes(course.ws, 'LAW', [1])['publication']['output'])
    law.unlink(); word(course).unlink()
    assert restore_course_word(course.ws, 'OPS')['lectures'] == ['OPS-L01'] and not law.exists()
    assert restore_course_word(course.ws, 'LAW')['lectures'] == ['LAW-L01'] and law.is_file()
