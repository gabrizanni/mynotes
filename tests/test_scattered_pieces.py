"""Whatever pieces a student has, and in whatever order: the right Word, or what is missing.

One case is one row. Everything goes through the methods of `mynotes serve` (see student_helpers).
"""
from pathlib import Path

import pytest

from student_helpers import Student, plain, section, words


@pytest.fixture
def student(tmp_path, monkeypatch):
    return Student(tmp_path, monkeypatch)


# --- The recording is transcribed: what the student does before and after must not matter ------

ORDERS = {
    # case: (collection chosen: never / before / after the transcription, when the course is known, when the number is known)
    'no collection, all known before': ('never', 'before', 'before'),
    'no collection, number given after': ('never', 'before', 'after'),
    'no collection, course and number after': ('never', 'after', 'after'),
    'collection first, all known before': ('before', 'before', 'before'),
    'collection first, number given after': ('before', 'before', 'after'),
    'collection first, course and number after': ('before', 'after', 'after'),
    'collection chosen after the transcription': ('after', 'before', 'before'),
    'collection chosen after, then the number': ('after', 'before', 'after'),
    'collection chosen after, then the course': ('after', 'after', 'after'),
}


@pytest.mark.parametrize('collection,course_known,number_known', ORDERS.values(), ids=ORDERS)
def test_a_transcribed_recording_becomes_notes_in_any_order(student, collection, course_known, number_known):
    choose = lambda: student.call('library.folder', path=str(student.root / 'Raccolta'))
    if collection == 'before':
        choose()
    course = student.course() if course_known == 'before' else None
    recording = student.import_audio(student.audio('Registrazione.wav', 4), course, 7 if number_known == 'before' else None)
    assert student.transcribe(recording).status == 'COMPLETED'
    if collection == 'after':
        assert choose().data['transcripts_copied'] == 1
    course = course or student.course()
    if number_known == 'after':
        row = next(row for row in student.library()['lessons'] if recording in row['recording_ids'])
        assert student.edit_lesson(row['id'], course=course, number=7).status == 'OK'
    item, = student.library()['recordings']
    assert item['transcription_status'] == 'COMPLETED' and Path(item['transcript_text']).is_file()
    if collection != 'never':
        assert 'VOICE4' in Path(item['export_text']).read_text() and len(student.library()['transcripts']) == 1
    done = student.notes(course, 7)
    assert done.code == 0 and 'VOICE4' in section(done.word, f'{course}-L07')
    assert student.voice.calls == 1 and len(student.writer.requests) == 1


def test_lessons_numbered_together_after_the_transcription_go_to_their_own_place(student):
    course = student.course()
    recordings = [student.import_audio(student.audio(f'Audio {number}.wav', number + 3), course) for number in (1, 2, 3)]
    for recording in recordings:
        student.transcribe(recording)
    for number, recording in enumerate(recordings, 1):
        row = next(row for row in student.library()['lessons'] if recording in row['recording_ids'])
        student.edit_lesson(row['id'], course=course, number=number)
    done = student.notes(course, 1, 2, 3)
    assert done.code == 0
    assert all(f'VOICE{number + 3}' in section(done.word, f'{course}-L{number:02d}') for number in (1, 2, 3))


def test_a_txt_copy_deleted_by_the_student_stays_deleted_and_the_notes_still_come(student):
    course = student.course()
    student.call('library.folder', path=str(student.root / 'Raccolta'))
    recording = student.import_audio(student.audio('Lezione.wav', 4), course, 3)
    student.transcribe(recording)
    copy = Path(student.library()['recordings'][0]['export_text'])
    copy.unlink()
    student.call('library.verify')
    assert not copy.exists() and not student.library()['transcripts']
    assert 'VOICE4' in section(student.notes(course, 3).word, f'{course}-L03')
