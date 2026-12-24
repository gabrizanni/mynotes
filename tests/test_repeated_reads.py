"""What MyNotes does by itself reads a file again only when it changed, and a request looks at the course once, not once for each lesson."""
import json
import os

import pytest

from mynotes import batch, notes_scope, recording_library, transcript_library, transcription_queue, utils
from student_helpers import Student


@pytest.fixture
def student(tmp_path, monkeypatch):
    return Student(tmp_path, monkeypatch)


def counted(monkeypatch, module, name):
    calls, real = [], getattr(module, name)
    monkeypatch.setattr(module, name, lambda *args, **options: calls.append(1) or real(*args, **options))
    return calls


def lessons(student, count):
    code = student.course()
    for number in range(1, count + 1):
        path = student.text(f'lezione {number}.txt', f'TEXT{number}')
        assert not student.call('library.importTranscript', path=str(path), course=code, lesson=number).error
    return code


def test_a_plan_for_many_lessons_looks_at_the_course_once(student, monkeypatch):
    code = lessons(student, 6)
    scans, looks = counted(monkeypatch, transcript_library, 'scan'), counted(monkeypatch, recording_library, 'discover')
    def cost(asked):
        scans.clear(); looks.clear()
        reply = student.call('notes.plan', course=code, lessons=asked)
        assert reply.data['requests'] == len(asked.split(',')), reply.error
        return len(scans), len(looks)
    assert cost('1,2,3,4,5,6') == cost('1')


def test_the_library_lists_recordings_lessons_and_texts_from_one_look(student, monkeypatch):
    lessons(student, 2)
    scans, looks = counted(monkeypatch, transcript_library, 'scan'), counted(monkeypatch, recording_library, 'discover')
    assert len(student.library()['transcripts']) == 2
    assert (len(scans), len(looks)) == (1, 1)


def test_a_saved_transcript_is_checked_again_when_it_changes(student, monkeypatch):
    code = student.course()
    recording = student.import_audio(student.audio('lezione.wav', 3), code, 1)
    assert not student.transcribe(recording).error
    checks = counted(monkeypatch, transcription_queue.json, 'loads')
    row = lambda: next(row for row in student.library()['recordings'] if row['id'] == recording)
    assert row()['transcription_status'] == 'COMPLETED'
    first = len(checks); checks.clear()
    assert row()['transcription_status'] == 'COMPLETED'
    assert len(checks) < first
    path = student.workspace.runs_dir / '_recordings' / recording / 'asr/transcript.json'
    text = path.read_text(); before = path.stat()
    path.write_text(text.replace('scorta', 'scorte'))  # As long as before, and with the date it had.
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns + 1))
    assert row()['transcription_status'] == 'NEEDS_REVIEW'
    path.write_text(text)
    assert row()['transcription_status'] == 'COMPLETED'


def test_a_digest_is_never_older_than_its_file(tmp_path, monkeypatch):
    path = tmp_path / 'slides.pdf'
    path.write_bytes(b'one'); os.utime(path, (1_700_000_000, 1_700_000_000))
    monkeypatch.setattr(utils, 'settled', lambda _state: True)
    reads = counted(monkeypatch, utils, 'file_sha256')
    one = utils.known_sha256(path)
    assert utils.known_sha256(path) == one and len(reads) == 1
    path.write_bytes(b'two'); os.utime(path, (1_700_000_000, 1_700_000_000))
    assert utils.known_sha256(path) != one


def test_a_file_written_just_now_is_read_again(tmp_path, monkeypatch):
    path = tmp_path / 'slides.pdf'
    path.write_bytes(b'one')
    reads = counted(monkeypatch, utils, 'file_sha256')
    utils.known_sha256(path); utils.known_sha256(path)
    assert len(reads) == 2


def test_a_job_edited_after_it_was_checked_is_still_refused(tmp_path, monkeypatch):
    path = tmp_path / 'manifest.json'
    batch._save(path, {'lectures': ['OPS-L01']})
    monkeypatch.setattr(batch, 'settled', lambda _state: True)
    assert batch._read(path) == batch._read(path) == {'lectures': ['OPS-L01']}
    saved = json.loads(path.read_text()); saved['payload']['lectures'] = ['OPS-L02']
    path.write_text(json.dumps(saved))
    with pytest.raises(batch.WorkflowError):
        batch._read(path)


def test_a_lesson_taken_out_of_the_word_is_noticed(student):
    from docx import Document
    code = lessons(student, 1)
    word = student.notes(code, 1).word
    assert notes_scope._in_word(student.workspace, str(word), f'{code}-L01')
    document = Document(word)
    for paragraph in list(document.paragraphs):
        paragraph._element.getparent().remove(paragraph._element)
    document.save(word)
    assert not notes_scope._in_word(student.workspace, str(word), f'{code}-L01')


def test_a_finished_lesson_is_not_planned_again(student, monkeypatch):
    code = lessons(student, 3)
    for number in (1, 2):
        assert student.notes(code, number).word
    plans = counted(monkeypatch, batch, 'plan_batch')
    reply = student.call('notes.plan', course=code, lessons='1,2,3')
    assert reply.data['already_in_word'] == [f'{code}-L01', f'{code}-L02'] and reply.data['requests'] == 1
    assert len(plans) == 1


def test_an_import_does_not_save_settings_that_are_already_right(student, monkeypatch):
    code = lessons(student, 3)
    from mynotes.configuration import ConfigurationStore
    saves = counted(monkeypatch, ConfigurationStore, 'update')
    path = student.text('altra.txt', 'TEXT9')
    assert not student.call('library.importTranscript', path=str(path), course=code, lesson=9).error
    assert len(saves) <= 1
    folder = student.folder(code, 'transcripts')
    student.workspace.configuration_store().update(lambda settings: settings['courses'][0]['folders'].update(transcripts='') or settings)
    path = student.text('ultima.txt', 'TEXT10')
    assert not student.call('library.importTranscript', path=str(path), course=code, lesson=10).error
    assert student.folder(code, 'transcripts') == folder
