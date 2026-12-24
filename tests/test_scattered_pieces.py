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


# --- The collection folder changes when there is already work in it -------------------------------

def chosen_again(student):
    student.call('library.folder', path=str(student.root / 'Altra'))
    return student.call('library.folder', path=str(student.root / 'Raccolta'))


def renamed_by_hand(student):
    (student.root / 'Raccolta').rename(student.root / 'Raccolta 2')
    away = student.call('library.list')
    assert away.code == 2 and plain(away.error) and 'ricollegalo' in away.error
    assert student.notes('GESTIONEOPER', 3).error == away.error
    return student.call('library.folder', path=str(student.root / 'Raccolta 2'))


FOLDERS = {
    'another folder': lambda student: student.call('library.folder', path=str(student.root / 'Altra')),
    'another folder, then the first again': chosen_again,
    'the folder was renamed in the Finder': renamed_by_hand,
}


@pytest.mark.parametrize('change', FOLDERS.values(), ids=FOLDERS)
def test_the_lessons_stay_the_same_when_the_collection_folder_changes(student, change):
    student.call('library.folder', path=str(student.root / 'Raccolta'))
    course = student.course()
    done = student.import_audio(student.audio('Fatta.wav', 4), course, 3)
    waiting = student.import_audio(student.audio('Da fare.wav', 5), course, 4)
    student.transcribe(done)
    student.text('Portato da me.txt', 'TEXTMIO', student.root / 'Raccolta/Trascrizioni' / course)
    student.call('library.verify')
    before = student.library()
    reply = change(student)
    assert reply.status == 'OK', reply.error
    after = student.library()
    assert {row['id'] for row in after['recordings']} == {done, waiting}
    same = lambda view: {(row['id'], row['number'], *row['recording_ids'], *row['transcript_ids']) for row in view['lessons'] if not row['hidden']}
    assert same(after) == same(before)
    assert all(Path(row['path']).is_relative_to(reply.data['folder']) for row in [*after['recordings'], *after['transcripts']])
    assert 'VOICE4' in section(student.notes(course, 3).word, f'{course}-L03')
    assert student.transcribe(waiting).status == 'COMPLETED' and student.voice.calls == 2


def test_a_folder_that_cannot_be_written_changes_nothing(student):
    course = student.course()
    student.transcribe(student.import_audio(student.audio('Lezione.wav', 4), course, 3))
    closed = student.root / 'Solo lettura'
    closed.mkdir()
    closed.chmod(0o500)
    try:
        reply = student.call('library.folder', path=str(closed))
    finally:
        closed.chmod(0o700)
    assert reply.code == 2 and plain(reply.error) and 'Non è cambiato nulla' in reply.error
    assert not student.library()['folder_configured']
    assert 'VOICE4' in section(student.notes(course, 3).word, f'{course}-L03')


# --- The languages of a new course -----------------------------------------------------------------

LANGUAGES = {
    # case: (what the app sends, spoken in class, of the notes, told to the speech engine)
    'both': ({'lessonLanguage': 'en', 'notesLanguage': 'it'}, 'en', 'it', 'en'),
    'only the notes': ({'notesLanguage': 'it'}, 'it', 'it', 'auto'),
    'only the lessons': ({'lessonLanguage': 'it'}, 'it', 'en', 'it'),
    'a language that is not a code': ({'lessonLanguage': 'Italian and English', 'notesLanguage': 'it'}, 'Italian and English', 'it', 'auto'),
}


@pytest.mark.parametrize('by_name_only', [True, False], ids=['name only', 'first setup'])
@pytest.mark.parametrize('sent,lesson,notes,engine', LANGUAGES.values(), ids=LANGUAGES)
def test_a_new_course_has_the_languages_the_student_chose(student, sent, lesson, notes, engine, by_name_only):
    reply = student.call('course.add', name='Gestione operativa', deferContext=by_name_only, **sent)
    course = reply.data['course'] if by_name_only else reply.data
    assert course['languages'] == {'lesson': lesson, 'notes': notes}
    recording = student.import_audio(student.audio('Lezione.wav', 4), course['code'], 1)
    student.transcribe(recording)
    assert student.voice.languages == [engine]
    student.call('course.add', name='Gestione operativa', deferContext=True, lessonLanguage='fr', notesLanguage='fr')
    saved, = student.workspace.configuration_store().load()['courses']
    assert saved['languages'] == course['languages']


def test_without_any_language_the_defaults_stay_as_they_were(student):
    by_name = student.call('course.add', name='First', deferContext=True).data['course']
    first_setup = student.call('course.add', name='Second').data
    assert by_name['languages'] == first_setup['languages'] == {'lesson': 'en', 'notes': 'en'}
    assert (by_name['transcription']['language'], first_setup['transcription']['language']) == ('auto', 'en')
