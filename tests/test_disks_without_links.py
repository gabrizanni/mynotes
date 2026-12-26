"""A USB stick, a cloud disk, or a collection taken to another disk: files cannot be linked there, only copied and renamed."""
import errno
import os
from pathlib import Path

import pytest

from mynotes.integrations import install_shared_chat_rules
from student_helpers import Student, words


@pytest.fixture
def student(tmp_path, monkeypatch):
    return on_a_disk_without_links(tmp_path, monkeypatch, tmp_path)


def on_a_disk_without_links(tmp_path, monkeypatch, disk):
    def refused(source, target, **_):
        if os.path.lexists(target):
            raise FileExistsError(errno.EEXIST, 'File exists', str(target))
        raise OSError(errno.ENOTSUP, 'Operation not supported', str(target))
    monkeypatch.setattr(os, 'link', refused)
    student = Student(tmp_path, monkeypatch)
    student.disk = disk
    assert student.call('library.folder', path=str(disk / 'Raccolta')).status == 'OK'
    return student


def test_a_text_is_renamed_and_follows_the_collection(student):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Prima.txt', 'TEXTONE')), course=course, lesson=1)
    word = Path(student.notes(course, 1).data['publication']['output'])
    text, = student.library()['transcripts']
    written = Path(text['path']).stat().st_mtime
    taken = Path(text['path']).with_name('Nuovo nome.txt')
    taken.write_text('Appunti miei, un altro file.')
    renamed = student.call('library.renameTranscript', transcript=text['id'], name='Nuovo nome')
    assert renamed.status == 'OK', renamed.error
    assert taken.read_text() == 'Appunti miei, un altro file.' and not Path(text['path']).exists()
    moved = student.call('library.folder', path=str(student.disk / 'Altra raccolta'))
    assert moved.status == 'OK', moved.error
    now = next(row for row in student.library()['transcripts'] if row['id'] == text['id'])
    assert Path(now['path']).is_relative_to(student.disk / 'Altra raccolta') and 'TEXTONE' in Path(now['path']).read_text()
    assert abs(Path(now['path']).stat().st_mtime - written) <= 2 and student.lesson(course, 1)['transcript_ids'] == [text['id']]
    asked = len(student.writer.requests)
    assert student.notes(course, 1).status.startswith('COMPLETED') and len(student.writer.requests) == asked and 'TEXTONE' in words(word)
    left = [path.name for path in student.disk.rglob('.*mynotes-*') if path.is_file()]
    assert not left


def test_a_transcribed_recording_follows_the_collection(student):
    course = student.course()
    recording = student.import_audio(student.audio('Lezione.wav', 4), course, 1)
    assert student.transcribe(recording).status == 'COMPLETED'
    before, = student.library()['recordings']
    content = Path(before['path']).read_bytes()
    assert student.call('library.folder', path=str(student.disk / 'Altra raccolta')).status == 'OK'
    after, = student.library()['recordings']
    assert after['id'] == before['id'] and Path(after['path']).read_bytes() == content and not Path(before['path']).exists()
    assert Path(after['path']).is_relative_to(student.disk / 'Altra raccolta') and student.lesson(course, 1)['recording_ids'] == [recording]
    assert student.notes(course, 1).status.startswith('COMPLETED') and student.voice.calls == 1


def test_the_instructions_for_the_assistant_never_replace_those_of_the_student(student):
    here = student.disk / 'Corso'; here.mkdir()
    assert install_shared_chat_rules(here) and 'MyNotes' in (here / 'AGENTS.md').read_text()
    (here / 'AGENTS.md').write_text('Le mie istruzioni.')
    assert not install_shared_chat_rules(here) and (here / 'AGENTS.md').read_text() == 'Le mie istruzioni.'
