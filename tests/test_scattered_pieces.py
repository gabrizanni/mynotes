"""Whatever pieces a student has, and in whatever order: the right Word, or what is missing.

One case is one row. Everything goes through the methods of `mynotes serve` (see student_helpers).
Every combination takes minutes: `MYNOTES_EVERY_CASE=1` runs them all, the ordinary suite one row for each rule.
"""
import json
import os
import re
import shutil
import sqlite3
import textwrap
from pathlib import Path

import pytest
from docx import Document

from mynotes import providers, transcription_queue as queue
from mynotes.transcript_text import decode
from student_helpers import Student, plain, section, words


ALL = bool(os.environ.get('MYNOTES_EVERY_CASE'))


def rows(names, table, *daily):
    """The rows of a table, or only the daily ones: another row of the same rule adds minutes, not certainty."""
    chosen = table if ALL else {name: table[name] for name in daily}
    return pytest.mark.parametrize(names, chosen.values(), ids=chosen)


def also(name, daily, *others, ids=str):
    """A second question about the same rows, asked with every answer only when every case runs."""
    return pytest.mark.parametrize(name, [daily, *others] if ALL else [daily], ids=ids)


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


@rows('collection,course_known,number_known', ORDERS, 'no collection, course and number after', 'collection first, number given after', 'collection chosen after the transcription', 'collection chosen after, then the course')
def test_a_transcribed_recording_becomes_notes_in_any_order(student, collection, course_known, number_known):
    choose = lambda: student.call('library.folder', path=str(student.root / 'Raccolta'))
    if collection == 'before':
        choose()
    course = student.course() if course_known == 'before' else None
    recording = student.import_audio(student.audio('Registrazione.wav', 4), course, 7 if number_known == 'before' else None)
    assert student.transcribe(recording).status == 'COMPLETED'
    if collection == 'after':
        assert choose().status == 'OK'
    course = course or student.course()
    if number_known == 'after':
        row = next(row for row in student.library()['lessons'] if recording in row['recording_ids'])
        assert student.edit_lesson(row['id'], course=course, number=7).status == 'OK'
    item, = student.library()['recordings']
    assert item['transcription_status'] == 'COMPLETED' and Path(item['transcript_text']).is_file()
    copy, = student.library()['transcripts']
    assert copy['path'] == item['export_text'] and 'VOICE4' in Path(copy['path']).read_text()
    assert Path(copy['path']).is_relative_to(student.workspace.root if collection == 'never' else student.root / 'Raccolta')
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


def test_a_text_made_by_a_version_without_copies_gets_one_with_the_folder(student):
    course = student.course()
    student.transcribe(student.import_audio(student.audio('Lezione.wav', 4), course, 3))
    old, = student.library()['transcripts']
    Path(old['path']).unlink()
    with queue.database(student.workspace) as connection:
        connection.execute('DELETE FROM recordings')
    student.call('library.folder', path=str(student.root / 'Raccolta'))
    copy, = student.library()['transcripts']
    assert 'VOICE4' in Path(copy['path']).read_text() and copy['lecture_id'] == f'{course}-L03'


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


# --- The transcript is a file the student already has ----------------------------------------------

@pytest.mark.parametrize('folder', [False, True], ids=['no collection yet', 'collection chosen'])
@pytest.mark.parametrize('assigned', ['with course and number', 'without'])
def test_a_transcript_from_any_place_becomes_a_lesson_with_notes(student, folder, assigned):
    if folder:
        student.call('library.folder', path=str(student.root / 'Raccolta'))
    course = student.course()
    original = student.text('Lezione del professore.txt', 'TEXTMINE')
    before = original.read_bytes(), original.stat().st_mtime_ns
    known = {'course': course, 'lesson': 7} if assigned != 'without' else {}
    reply = student.call('library.importTranscript', path=str(original), **known)
    assert reply.status == 'OK' and plain(reply.message) and 'L’originale resta dov’era' in reply.message
    if not known:
        row, = student.library()['lessons']
        assert (row['course'], row['number'], row['transcript_ids']) == (None, None, [reply.data['transcript']['id']])
        assert student.edit_lesson(row['id'], course=course, number=7).status == 'OK'
    row = student.lesson(course, 7)
    assert row['title'] == 'Lezione del professore' and row['transcript_ids'] == [reply.data['transcript']['id']]
    assert not row['revision_required']
    assert 'TEXTMINE' in student.call('library.transcript', lectureId=f'{course}-L07').data['text']
    assert 'TEXTMINE' in section(student.notes(course, 7).word, f'{course}-L07')
    assert (original.read_bytes(), original.stat().st_mtime_ns) == before
    again = student.call('library.importTranscript', path=str(original), course=course, lesson=7)
    assert again.status == 'OK' and again.data['duplicate'] and len(student.library()['transcripts']) == 1


def with_a_recording(student, course):
    student.transcribe(student.import_audio(student.audio('Lezione.wav', 4), course, 3))


def with_another_text(student, course):
    student.call('library.importTranscript', path=str(student.text('Prima.txt', 'TEXTONE')), course=course, lesson=3)


def with_notes_only(student, course):
    student.process(course, 3, transcript=student.text('Prima.txt', 'TEXTONE'))
    student.workspace.state_dir.joinpath('recording-library/lessons.json').unlink(missing_ok=True)


@pytest.mark.parametrize('already', [with_a_recording, with_another_text, with_notes_only])
def test_a_second_text_for_a_lesson_is_declared_and_the_student_chooses(student, already):
    course = student.course()
    already(student, course)
    before = student.library()
    second = dict(path=str(student.text('Seconda.txt', 'TEXTTWO')), course=course, lesson=3)
    reply = student.call('library.importTranscript', **second)
    assert (reply.code, reply.status, reply.data['code']) == (0, 'CONFLICT', 'LESSON_HAS_TRANSCRIPT') and plain(reply.message)
    assert student.library() == before
    assert student.call('library.importTranscript', **second, replace=True).status == 'OK'
    done = student.notes(course, 3, regenerate=True)
    text = section(done.word, f'{course}-L03')
    assert 'TEXTTWO' in text and 'TEXTONE' not in text and 'VOICE4' not in text


PLACES = {
    # case: (where the TXT is put, name, course shown, number shown)
    'the collection itself': ('', 'Appunti di oggi.txt', None, None),
    'the folder of the unassigned': ('Trascrizioni/Dubbi', 'Appunti di oggi.txt', None, None),
    'the folder of the course': ('Trascrizioni/GESTIONEOPER', 'Appunti di oggi.txt', 'GESTIONEOPER', None),
    'the folder of the course, with its number': ('Trascrizioni/GESTIONEOPER', 'Lezione 4.txt', 'GESTIONEOPER', 4),
    'the folder of the course, with course and number': ('Trascrizioni/GESTIONEOPER', 'GESTIONEOPER_L04.TXT', 'GESTIONEOPER', 4),
}


@rows('place,name,course,number', PLACES, 'the collection itself', 'the folder of the course, with course and number')
def test_a_txt_put_by_hand_in_the_collection_appears_with_its_text(student, place, name, course, number):
    student.call('library.folder', path=str(student.root / 'Raccolta'))
    code = student.course()
    student.text(name, 'TEXTMINE', student.root / 'Raccolta' / place)
    student.call('library.verify')
    row, = student.library()['lessons']
    assert (row['course'], row['number'], len(row['transcript_ids'])) == (course, number, 1)
    if number is None:
        student.edit_lesson(row['id'], course=code, number=4)
    assert 'TEXTMINE' in section(student.notes(code, 4).word, f'{code}-L04')


SAID = 'Il professore spiega perché la scorta è di sicurezza TEXTMINE'
CAPTIONS = '1\n00:00:01,000 --> 00:00:03,000\nIl professore spiega perché\n\n2\n00:00:03,000 --> 00:00:05,000\nla scorta è di sicurezza TEXTMINE\n'


def write_docx(path):
    from docx import Document
    document = Document()
    document.add_paragraph(SAID)
    document.save(path)


SCAN = 'q 500 0 0 150 20 20 cm BI /W 2 /H 1 /CS /G /BPC 8 ID AZ EI Q'


def write_pdf(path, *pages, line=60, marks=''):
    """A page for each text; without words it is what a scanner makes. `marks` adds the student's highlights and margin notes."""
    pages, objects = pages or (SAID.encode('ascii', 'ignore').decode(),), []
    note = '/Annots[<</Type/Annot/Subtype/Highlight/Rect[20 90 90 120]/QuadPoints[20 120 90 120 20 90 90 90]/C[1 1 0]>>' \
           f'<</Type/Annot/Subtype/Text/Rect[500 90 520 120]/Contents({marks})>>]' if marks else ''
    for text in pages:
        rows = textwrap.wrap(text, line)
        stream = 'BT /F1 12 Tf 20 150 Td ' + ' 0 -14 Td '.join(f'({row}) Tj' for row in rows) + ' ET' if text else SCAN
        number = 4 + len(objects)
        objects += [f'<</Type/Page/Parent 2 0 R/MediaBox[0 0 600 200]/Contents {number + 1} 0 R{note}/Resources<</Font<</F1 3 0 R>>>>>>',
                    f'<</Length {len(stream)}>>stream\n{stream}\nendstream']
    kids = ' '.join(f'{4 + 2 * index} 0 R' for index in range(len(pages)))
    objects = ['<</Type/Catalog/Pages 2 0 R>>', f'<</Type/Pages/Kids[{kids}]/Count {len(pages)}>>', '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>', *objects]
    body = '%PDF-1.4\n' + ''.join(f'{number} 0 obj{value} endobj\n' for number, value in enumerate(objects, 1))
    path.write_bytes((body + f'trailer<</Root 1 0 R/Size {len(objects) + 1}>>').encode())


READABLE = {
    'UTF-8': ('L.txt', SAID.encode()), 'UTF-8 with a BOM': ('L.txt', b'\xef\xbb\xbf' + SAID.encode()),
    'UTF-16': ('L.txt', SAID.encode('utf-16')), 'UTF-16 without a BOM': ('L.txt', SAID.encode('utf-16-le')),
    'old Windows text': ('L.txt', SAID.replace(' ', '\r\n', 1).encode('cp1252')), 'capital extension': ('L.TXT', SAID.encode()),
    'subtitles': ('L.srt', CAPTIONS.encode()), 'web captions': ('L.vtt', ('WEBVTT\n\n' + CAPTIONS.replace(',000', '.000')).encode()),
    'Word': ('L.docx', write_docx), 'PDF': ('L.pdf', write_pdf), 'one word': ('L.txt', b'TEXTMINE'),
    'emoji, accents and apostrophes': ("L’università dell'arte 🎓.txt", SAID.encode()),
    'decomposed accents': ('Universita\u0300.txt', SAID.encode()), 'a very long name': ('L' * 240 + '.txt', SAID.encode()),
}


@rows('name,content', READABLE, 'UTF-16', 'old Windows text', 'web captions', 'Word', 'PDF', 'decomposed accents', 'a very long name')
def test_a_transcript_is_read_whatever_program_wrote_it(student, name, content):
    course, path = student.course(), student.downloads / name
    content(path) if callable(content) else path.write_bytes(content)
    before = path.read_bytes()
    assert student.process(course, 4, transcript=path).code == 0
    text = student.call('library.transcript', lectureId=f'{course}-L04').data['text']
    assert 'TEXTMINE' in text and '-->' not in text and '\0' not in text and '\ufeff' not in text
    assert 'perch' not in text or 'perché' in text or name.endswith('.pdf')
    assert 'TEXTMINE' in section(student.notes(course, 4).word, f'{course}-L04') and path.read_bytes() == before


EXPORTED = {
    # case: (name, what the program wrote, the words of the lesson)
    'Teams': ('L.vtt', 'WEBVTT\n\nab12-34/12-0\n00:00:03.120 --> 00:00:05.990\n<v Docente>Ricerca &amp; sviluppo</v>\n\nab12-34/12-1\n00:00:06.120 --> 00:00:09.990\n<v Docente>a &lt; b</v>\n', 'Ricerca & sviluppo\na < b'),
    'Zoom': ('L.vtt', 'WEBVTT\r\n\r\n1\r\n00:00:01.000 --> 00:00:02.000\r\nDocente: prima\r\n\r\n2\r\n00:00:02.000 --> 00:00:04.000\r\nDocente: seconda\r\n', 'Docente: prima\nDocente: seconda'),
    'no empty lines': ('L.srt', '1\n00:00:01,000 --> 00:00:02,000\nprima\n2\n00:00:02,000 --> 00:00:04,000\nseconda\n', 'prima\nseconda'),
    'an empty line after each': ('L.srt', '1\r\r\n00:00:01,000 --> 00:00:02,000\r\r\nprima\r\r\n\r\r\n2\r\r\n00:00:02,000 --> 00:00:04,000\r\r\nseconda\r\r\n', 'prima\nseconda'),
    'an empty line inside a caption': ('L.srt', '1\n00:00:01,000 --> 00:00:02,000\nprima\n\ncontinua\n\n2\n00:00:02,000 --> 00:00:04,000\nseconda\n', 'prima\ncontinua\nseconda'),
    'a number that was said': ('L.vtt', 'WEBVTT\n\n00:01.000 --> 00:02.000\nil lotto è\n42\n\n00:02.000 --> 00:03.000\npezzi\n', 'il lotto è\n42\npezzi'),
    'comments and styles': ('L.vtt', 'WEBVTT\nLanguage: it\n\nSTYLE\n::cue { color: red }\n\n00:01.000 --> 00:02.000 align:start\nprima\n\nNOTE solo per chi scrive\nancora\n\n00:02.000 --> 00:03.000\nNOTE a piè di pagina\n', 'prima\nNOTE a piè di pagina'),
    'subtitles called TXT': ('L.txt', '1\n00:00:01,000 --> 00:00:02,000\nprima\n\n2\n00:00:02,000 --> 00:00:04,000\nseconda\n', 'prima\nseconda'),
    'a text called SRT': ('L.srt', 'Un testo senza tempi', 'Un testo senza tempi'),
}


@pytest.mark.parametrize('name,content,expected', EXPORTED.values(), ids=EXPORTED)
def test_captions_give_all_the_words_and_only_those(tmp_path, name, content, expected):
    from mynotes.transcript_text import read_transcript
    (tmp_path / name).write_bytes(content.encode())
    assert read_transcript(tmp_path / name) == expected


UNREADABLE = {
    # case: (name, content, what the sentence says)
    'empty': ('L.txt', b'', 'vuoto'), 'only spaces': ('L.txt', b' \n\n ', 'vuoto'),
    'only invisible marks': ('L.txt', '\u200e\u200b\n---\n…'.encode(), 'vuoto'),
    'an audio called TXT': ('L.txt', bytes(range(1, 32)) * 200, 'non contiene testo leggibile'),
    'captions without words': ('L.srt', b'1\n00:00:01,000 --> 00:00:03,000\n\n', 'vuoto'),
    'damaged Word': ('L.docx', b'PK\3\4 not a document', 'rovinato'), 'damaged PDF': ('L.pdf', b'%PDF-1.4 cut', 'rovinato'),
    'scanned PDF': ('L.pdf', lambda path: write_pdf(path, ''), 'immagini'),
    'another format': ('L.pages', b'zip', 'Salvala come TXT'), 'a file that is not there': ('L.txt', lambda path: None, 'spostato'),
    'a folder': ('L.txt', lambda path: path.mkdir(), 'Scegli di nuovo'),
}


@also('call', 'lesson.process', 'library.importTranscript')
@pytest.mark.parametrize('name,content,said', UNREADABLE.values(), ids=UNREADABLE)
def test_a_transcript_that_cannot_be_read_says_why_and_changes_nothing(student, name, content, said, call):
    course, path = student.course(), student.downloads / name
    content(path) if callable(content) else path.write_bytes(content)
    if call == 'lesson.process':
        reply = student.process(course, 4, transcript=path)
    else:
        reply = student.call(call, path=str(path), course=course, lesson=4)
    assert reply.code == 2 and said in reply.message and plain(reply.message), reply.message
    assert not student.writer.requests and not student.library()['lessons'] and not student.library()['transcripts']


# --- Two sources with the same number ----------------------------------------------------------------

def a_text_then_an_audio(student, course):
    student.process(course, 4, transcript=student.text('Dal professore.txt', 'TEXTONE'))
    student.transcribe(student.import_audio(student.audio('Mio audio.wav', 5), course, 4))


def an_audio_then_a_text_by_hand(student, course):
    student.transcribe(student.import_audio(student.audio('Mio audio.wav', 5), course, 4))
    student.notes(course, 4)
    home = Path(student.library()['folder']) / 'Trascrizioni' / course
    student.text('Lezione 4.txt', 'TEXTONE', home)


def notes_from_a_file_elsewhere_then_an_audio(student, course):
    """What versions before the copies in the collection did: the notes only know the path of the file."""
    source = student.text('Dal professore.txt', 'TEXTONE')
    student.cli('prepare', f'{course}-L04', '--transcript', source)
    student.notes(course, 4)
    student.transcribe(student.import_audio(student.audio('Mio audio.wav', 5), course, 4))


@also('wanted', 'VOICE5', 'TEXTONE')
@pytest.mark.parametrize('arrive', [a_text_then_an_audio, an_audio_then_a_text_by_hand, notes_from_a_file_elsewhere_then_an_audio])
def test_two_texts_with_one_number_are_never_chosen_in_silence(student, arrive, wanted):
    course = student.course()
    arrive(student, course)
    paid = len(student.writer.requests)
    plan = student.call('notes.plan', course=course, lessons='4')
    row, = plan.data['lessons_needing_preparation']
    assert plan.status == 'NEEDS_PREPARATION' and row['code'] == 'AMBIGUOUS_TRANSCRIPT' and plain(row['reason'])
    stopped = student.notes(course, 4, regenerate=True)
    assert stopped.code == 2 and plain(stopped.message) and 'Mio audio' in stopped.message and '--' not in stopped.message
    assert len(student.writer.requests) == paid
    lesson = student.lesson(course, 4)
    assert lesson['revision_required'] and len(lesson['transcript_ids']) == 2
    chosen = next(row for row in student.library()['transcripts'] if wanted in Path(row['path']).read_text())
    assert student.call('library.editLesson', edit={'action': 'review-sources', 'id': lesson['id'], 'transcript': chosen['id']}).status == 'OK'
    assert not student.lesson(course, 4)['revision_required']
    text = section(student.notes(course, 4, regenerate=True).word, f'{course}-L04')
    assert wanted in text and ({'TEXTONE', 'VOICE5'} - {wanted}).pop() not in text


@pytest.mark.parametrize('ready', ['imported', 'transcribed', 'transcribed, original deleted'])
@also('folder', True, False, ids=lambda folder: 'folder' if folder else 'no folder')
def test_the_same_audio_given_again_is_neither_heard_twice_nor_refused(student, folder, ready):
    if folder:
        student.call('library.folder', path=str(student.root / 'Raccolta'))
    course, audio = student.course(), student.audio('Lezione.wav', 4)
    recording = student.import_audio(audio, course, 3)
    if ready != 'imported':
        assert student.transcribe(recording).status == 'COMPLETED'
    if ready == 'transcribed, original deleted':
        audio.unlink()
        done = student.notes(course, 3)
    else:
        done = student.process(course, 3, audio=audio)
    assert done.code == 0 and 'VOICE4' in section(done.word, f'{course}-L03') and student.voice.calls == 1
    assert len(student.library()['transcripts']) == 1 and not student.lesson(course, 3)['revision_required']


@pytest.mark.parametrize('extra', [False, True], ids=['only the other text', 'both texts'])
def test_an_audio_for_a_lesson_with_another_text_waits_for_the_student(student, extra):
    course, audio = student.course(), student.audio('Mio audio.wav', 5)
    student.call('library.importTranscript', path=str(student.text('Dal professore.txt', 'TEXTONE')), course=course, lesson=3)
    if extra:
        student.transcribe(student.import_audio(audio, course, 3))
    heard = student.voice.calls
    refused = student.process(course, 3, audio=audio)
    assert refused.code == 2 and '«Dal professore»' in refused.message and plain(refused.message)
    assert student.voice.calls == heard and not student.writer.requests
    text = section(student.process(course, 3, audio=audio, regenerate=True).word, f'{course}-L03')
    assert 'VOICE5' in text and 'TEXTONE' not in text and student.voice.calls == 1
    assert 'VOICE5' in section(student.notes(course, 3).word, f'{course}-L03') and len(student.writer.requests) == 1
    assert any('TEXTONE' in Path(row['path']).read_text() for row in student.library()['transcripts'])


def test_an_imported_audio_is_named_as_the_student_named_it(student):
    course = student.course()
    student.transcribe(student.import_audio(student.audio('Lezione di lunedì.wav', 5), course, 3))
    reply = student.call('library.importTranscript', path=str(student.text('Mio.txt', 'TEXTONE')), course=course, lesson=3)
    assert reply.status == 'CONFLICT' and '«Lezione di lunedì»' in reply.message


@pytest.mark.parametrize('piece', ['a text', 'an audio'])
def test_a_try_that_failed_can_simply_be_repeated(student, piece, monkeypatch):
    course = student.course()
    given = {'transcript': student.text('Mio.txt', 'TEXTONE')} if piece == 'a text' else {'audio': student.audio('Lezione.wav', 4)}
    student.agent(False)
    assert student.process(course, 3, **given).code != 0 and not student.writer.requests
    student.agent(True)
    done = student.process(course, 3, **given)
    assert done.code == 0 and ('TEXTONE' if piece == 'a text' else 'VOICE4') in section(done.word, f'{course}-L03')
    assert student.process(course, 3, **given).code == 0
    assert len(student.writer.requests) == 1 and student.voice.calls == (piece == 'an audio')


@pytest.mark.parametrize('where', [dict(course='NONCE', lesson=1), dict(lesson=3), 0, 1000], ids=str)
def test_a_transcript_for_a_lesson_that_cannot_exist_is_refused_plainly(student, where):
    course = student.course()
    where = where if isinstance(where, dict) else dict(course=course, lesson=where)
    reply = student.call('library.importTranscript', path=str(student.text('Mio.txt', 'TEXTONE')), **where)
    assert reply.code == 2 and plain(reply.message) and not student.library()['transcripts']


def test_the_same_words_in_another_format_are_the_same_text(student):
    course = student.course()
    for name, encoding, known in (('Mio.txt', 'utf-8', False), ('Copia.txt', 'utf-16', True)):
        reply = student.call('library.importTranscript', path=str(student.text(name, 'TEXTONE', encoding=encoding)), course=course, lesson=3)
        assert (reply.status, reply.data['duplicate']) == ('OK', known)


@pytest.mark.parametrize('source', ['a TXT', 'a recording'])
def test_a_transcript_corrected_after_the_notes_is_the_one_used_next(student, source):
    course = student.course()
    if source == 'a TXT':
        student.process(course, 4, transcript=student.text('Lezione.txt', 'TEXTOLD'))
    else:
        student.transcribe(student.import_audio(student.audio('Lezione.wav', 5), course, 4))
        student.notes(course, 4)
    copy = Path(student.library()['transcripts'][0]['path'])
    copy.write_text('Il professore corregge: la scorta copre la domanda incerta TEXTNEW.')
    text = section(student.notes(course, 4, regenerate=True).word, f'{course}-L04')
    assert 'TEXTNEW' in text and 'TEXTOLD' not in text and 'VOICE5' not in text


@pytest.mark.parametrize('transcript', [False, True], ids=['transcript missing', 'transcript ready'])
def test_the_plan_names_the_slides_it_would_read(student, transcript):
    course = student.course()
    slides = student.slides('Lezione 4.pptx', 'SLIDEONE', student.folder(course, 'materials'))
    if transcript:
        student.call('library.importTranscript', path=str(student.text('Lezione.txt', 'TEXTMINE')), course=course, lesson=4)
    row, = student.call('notes.plan', course=course, lessons='4').data['lessons_needing_preparation']
    assert row['materials'] == [str(slides)] and row['code'] == ('NOT_READ_YET' if transcript else 'MISSING_TRANSCRIPT') and plain(row['reason'])
    done = student.notes(course, 4)
    if transcript:
        assert {'SLIDEONE', 'TEXTMINE'} <= set(section(done.word, f'{course}-L04').split())
    else:
        assert done.code == 2 and plain(done.message) and 'non ha ancora una trascrizione' in done.message


# --- The number in the name of a file is a hint, the lesson the student chose is not ------------------

def collection(student):
    """{lesson: (title, texts, audios)} of everything the student sees."""
    view = student.library()
    names = {row['id']: Path(row['path']).name for row in view['transcripts']}
    audio = {row['id']: row.get('original_name') or Path(row['path']).name for row in view['recordings']}
    return {(row['course'], row['number'], row['title']): (sorted(names[key] for key in row['transcript_ids']), sorted(audio[key] for key in row['recording_ids']))
            for row in view['lessons'] if not row['hidden']}


def furnish(student, course, number, state, kind):
    title = f'Lezione numero {number}'
    if state != 'missing':
        new = {'action': 'create', 'patch': {'course': course, 'number': number, 'title': title}}
        seen = student.call('library.editLesson', edit={**new, 'preview': True}).data
        assert student.call('library.editLesson', edit={**new, 'new_id': seen['new_id'], 'token': seen['token']}).status == 'OK'
    if state in ('a text', 'text and audio'):
        assert student.call('library.importTranscript', path=str(student.text(f'primo {number}.txt', 'TEXTONE')), course=course, lesson=number).status == 'OK'
    if state == 'text and audio':
        student.import_audio(student.audio(f'aula {number}.wav', number + 10), course, number)


GIVEN = [  # (name of the file, what the lesson with that number has, what the chosen lesson has, what is given)
    ('Lezione 1', 'missing', 'missing', 'text'), ('Lezione 1', 'a text', 'text and audio', 'text, replace'), ('Lezione 1', 'text and audio', 'empty', 'audio'),
    ('Lezione 1', 'empty', 'missing', 'audio already in the collection'), ('Lezione 3', 'text and audio', 'empty', 'text'),
    ('Appunti', 'text and audio', 'text and audio', 'audio already in the collection')]
if ALL:
    GIVEN = [(name, named, chosen, kind) for name, states in {'Lezione 1': ('missing', 'empty', 'a text', 'text and audio'), 'Lezione 3': ('text and audio',),
                                                              'Appunti': ('text and audio',)}.items() for named in states
             for chosen in ('missing', 'empty', 'text and audio') for kind in ('text', 'text, replace', 'audio', 'audio already in the collection')]


@pytest.mark.parametrize('name,named,chosen,kind', GIVEN)
def test_only_the_file_that_was_given_moves(student, name, named, chosen, kind):
    course = student.course()
    furnish(student, course, 1, named, kind)
    furnish(student, course, 3, chosen, kind)
    furnish(student, course, 8, 'text and audio', kind)
    before = collection(student)
    if 'text' in kind:
        path, options = student.text(f'{name}.txt', 'TEXTTWO'), {'replace': True} if 'replace' in kind else {}
        reply = student.call('library.importTranscript', path=str(path), course=course, lesson=3, **options)
    elif kind == 'audio':
        path = student.audio(f'{name}.wav', 5)
        reply = student.call('library.importAudio', items=[{'path': str(path), 'course': course, 'lesson': 3}])
    else:
        path = student.audio(f'{name}.wav', 5)
        identifier = student.import_audio(path)
        reply = student.call('library.associateAudio', recordingId=identifier, course=course, lesson=3)
    assert not reply.error, reply.error
    expected = dict(before)
    if kind == 'text' and 'text' in chosen:
        assert reply.status == 'CONFLICT'
    else:
        key = (course, 3, name if chosen == 'missing' else 'Lezione numero 3')
        texts, audios = expected.get(key, ([], []))
        expected[key] = (sorted([*texts, path.name]), audios) if 'text' in kind else (texts, sorted([*audios, path.name]))
    assert collection(student) == expected
    assert student.call('library.verify').code == 0 and collection(student) == expected


@pytest.mark.parametrize('named', ['missing', 'empty', 'a text'])
def test_a_text_without_a_chosen_number_never_enters_a_lesson_that_has_one(student, named):
    course = student.course()
    furnish(student, course, 1, named, 'text')
    before = collection(student)
    reply = student.call('library.importTranscript', path=str(student.text('Lezione 1.txt', 'TEXTTWO')), course=course)
    assert reply.status == 'OK' and plain(reply.message)
    after = collection(student)
    if named == 'a text':
        assert after == {**before, (course, None, 'Lezione 1'): (['Lezione 1.txt'], [])} and 'da associare' in reply.message
    else:
        assert after == {(course, 1, 'Lezione 1' if named == 'missing' else 'Lezione numero 1'): (['Lezione 1.txt'], [])}
        assert 'nella lezione 1' in reply.message and reply.data['lecture_id'] == f'{course}-L01'
        again = student.call('library.importTranscript', path=str(student.downloads / 'Lezione 1.txt'), course=course)
        assert again.data['duplicate'] and collection(student) == after


@pytest.mark.parametrize('chosen', ['missing', 'empty', 'text and audio'])
def test_an_audio_given_to_another_lesson_leaves_the_text_of_its_own(student, chosen):
    course = student.course()
    furnish(student, course, 1, 'text and audio', 'audio')
    furnish(student, course, 3, chosen, 'audio')
    before = collection(student)
    audio = next(row['id'] for row in student.library()['recordings'] if row['original_name'] == 'aula 1.wav')
    assert not student.call('library.associateAudio', recordingId=audio, course=course, lesson=3).error
    title = 'Lezione numero 3' if chosen != 'missing' else 'Lezione numero 1'
    texts, audios = before.get((course, 3, title), ([], []))
    assert collection(student) == {**before, (course, 1, 'Lezione numero 1'): (['primo 1.txt'], []), (course, 3, title): (texts, sorted([*audios, 'aula 1.wav']))}


def test_an_empty_text_in_a_lesson_does_not_refuse_the_good_one(student):
    course = student.course()
    furnish(student, course, 3, 'a text', 'text')
    Path(student.library()['transcripts'][0]['path']).write_text('')
    path = str(student.text('Giusto.txt', 'TEXTTWO'))
    assert student.call('library.importTranscript', path=path, course=course, lesson=3).status == 'CONFLICT'
    assert student.call('library.importTranscript', path=path, course=course, lesson=3, replace=True).status == 'OK'
    assert 'TEXTTWO' in section(student.notes(course, 3).word, f'{course}-L03')


# --- The audio goes away after its transcription ------------------------------------------------------

def left_by_an_older_version(student):
    """The text of each recording only beside it, as before the copies in the collection."""
    from mynotes.recording_library import directory, folder, records
    workspace = student.workspace
    shutil.rmtree(folder(workspace) / 'Trascrizioni')
    shutil.rmtree(workspace.state_dir / 'last-good')  # That version kept no copies to bring them back from.
    for name in ('transcripts.json', 'kept-texts.json'):
        (directory(workspace) / name).unlink(missing_ok=True)
    with queue.database(workspace) as connection:
        for identifier, row in records(workspace).items():
            old = {key: value for key, value in row.items() if not key.startswith(('export_', 'transcript_', 'archive_'))}
            connection.execute('UPDATE recordings SET metadata=? WHERE id=?', (json.dumps(old), identifier))
    for path in (workspace.runs_dir / '_recordings').glob('*/asr/transcript.json'):
        os.utime(path, (1_700_000_000, 1_700_000_000))


def test_the_text_of_a_lesson_gets_a_name_that_every_system_takes(student):
    """The audio is gone and only the title is left to name the text: Windows and OneDrive refuse some of its characters."""
    from mynotes.audio_sources import policy, save_policy
    course = student.course()
    student.transcribe(student.import_audio(student.audio('Lezione.wav', 4), course, 3))
    student.edit_lesson(student.lesson(course, 3)['id'], title='Cap. 3: "dove" e perché?')
    audio = Path(student.library()['recordings'][0]['path'])
    left_by_an_older_version(student)
    audio.unlink()
    with queue.database(student.workspace) as connection:
        connection.execute('DELETE FROM recordings')
    save_policy(student.workspace, {**policy(student.workspace), 'imports': {}})
    named = [Path(row['path']).name for row in student.library()['transcripts']]
    assert named == ['Cap. 3- -dove- e perché-.txt']
    assert 'VOICE4' in student.call('library.transcript', lectureId=f'{course}-L03').data['text']


@also('verify', True, False, ids=lambda verify: 'files verified' if verify else '')
@pytest.mark.parametrize('made_by', ['this version', 'an older version', 'an older version, audio already gone'])
@also('folder', True, False, ids=lambda folder: 'folder' if folder else 'no folder')
def test_the_text_outlives_its_audio(student, folder, made_by, verify):
    course = student.course()
    student.transcribe(student.import_audio(student.audio('Lezione.wav', 4), course, 3))
    if folder:
        student.call('library.folder', path=str(student.root / 'Raccolta'))
    audio = Path(student.library()['recordings'][0]['path'])
    assert not student.lesson(course, 3)['audio_missing']
    if made_by != 'this version':
        left_by_an_older_version(student)
    if 'gone' not in made_by:
        assert len(student.library()['transcripts']) == 1
    audio.unlink()
    if verify:
        student.call('library.verify')
    lesson = student.lesson(course, 3)
    assert lesson['audio_missing'] and len(lesson['transcript_ids']) == 1 and not lesson['revision_required']
    assert 'VOICE4' in student.call('library.transcript', lectureId=f'{course}-L03').data['text']
    assert 'VOICE4' in section(student.notes(course, 3).word, f'{course}-L03') and student.voice.calls == 1
    assert student.notes(course, 3).data['already_in_word'] and len(student.writer.requests) == 1
    corrected(student, course)
    assert 'TEXTNEW' in section(student.notes(course, 3).word, f'{course}-L03')


def test_a_text_the_student_deleted_does_not_come_back(student):
    course = student.course()
    student.transcribe(student.import_audio(student.audio('Lezione.wav', 4), course, 3))
    left_by_an_older_version(student)
    copy, = student.library()['transcripts']
    Path(copy['path']).unlink()
    student.call('library.verify')
    assert student.library()['transcripts'] == [] and student.library()['transcripts'] == []


def test_slides_can_be_added_after_the_audio_heard_in_one_step_is_gone(student):
    course, audio = student.course(), student.audio('Lezione.wav', 4)
    student.process(course, 3, audio=audio)
    audio.unlink()
    slides()(student, course)
    assert {'SLIDEONE', 'VOICE4'} <= set(section(student.notes(course, 3).word, f'{course}-L03').split())


# --- Courses with the same or almost the same name ---------------------------------------------------

@pytest.mark.parametrize('settings', [{}, {'settings': {'languages': {'lesson': 'en'}, 'style': {'writing_style': 'detailed'}}, 'notesLanguage': 'en',
                                           'contextAnswer': 'Altro', 'materials': '.', 'recordings': '.'}, {'deferContext': True}], ids=['plain', 'other settings', 'name only'])
@pytest.mark.parametrize('name', ['Economia dell’Università', 'economia  dell’università ', 'Economia dell’Universita\u0300', 'ECONOMIA DELL’UNIVERSITÀ'])
def test_a_course_with_the_same_name_is_the_one_that_exists_and_stays_as_it_is(student, name, settings):
    first = student.course('Economia dell’Università', notesLanguage='it')
    path = student.workspace.configuration_path
    before = path.read_bytes()
    settings = {key: str(student.downloads) if value == '.' else value for key, value in settings.items()}
    reply = student.call('course.add', name=name, **settings)
    assert (reply.code, reply.status, reply.data['code'], reply.data['name']) == (0, 'EXISTS', first, 'Economia dell’Università')
    assert plain(reply.message) and path.read_bytes() == before


def test_courses_with_almost_the_same_name_keep_apart(student):
    names = ['Economia', 'Economia 2', 'Economia aziendale A', 'Economia aziendale B', 'Economía', '経済学', 'Matematica 🎓']
    codes = [student.course(name) for name in names[:3]] + [student.call('course.add', name=name).data['code'] for name in names[3:]]
    assert len(set(codes)) == len(names) and all(code.isascii() and code.isalnum() for code in codes)
    for number, code in enumerate(codes[:4]):
        student.process(code, 1, transcript=student.text(f'{number}.txt', f'TEXT{"ABCD"[number]}'))
    for number, code in enumerate(codes[:4]):
        word = Path(student.lesson(code, 1)['course_word'])
        assert set(words(word).split()) & {'TEXTA', 'TEXTB', 'TEXTC', 'TEXTD'} == {f'TEXT{"ABCD"[number]}'}


# --- What changed since the notes: the plan says what the run does ------------------------------------

def slides(name='Lezione 3.pptx', word='SLIDEONE'):
    return lambda student, course: student.slides(name, word, student.folder(course, 'materials'))


def notebook(*pages):
    return lambda student, course: (student.folder(course, 'personal_notes') / 'Quaderno.txt').write_text(
        ''.join(f'Lezione {number}\nPensieri sulla scorta {word}\n' for number, word in pages))


def renamed(student, course):
    next(student.folder(course, 'materials').glob('*.pptx')).rename(student.folder(course, 'materials') / 'L03 lucidi.pptx')


def deleted(student, course):
    next(student.folder(course, 'materials').glob('*.pptx')).unlink()


def replaced(student, course):
    deleted(student, course)
    slides('Lezione 3 nuova.pptx', 'SLIDETWO')(student, course)


def corrected(student, course):
    copy = next(Path(row['path']) for row in student.library()['transcripts'] if row['lecture_id'] == f'{course}-L03')
    copy.write_text(decode(copy.read_bytes()) + ' TEXTNEW')


def nothing(student, course):
    pass


SINCE = {
    # case: (what the lesson had, what happened after its notes, files that make it be written again)
    'nothing': (slides(), nothing, {}),
    'slides added': (nothing, slides(), {'Lezione 3.pptx': 'new'}),
    'slides of another lesson added': (nothing, slides('Lezione 8.pptx'), {}),
    'slides changed': (slides(), slides(word='SLIDETWO'), {'Lezione 3.pptx': 'changed'}),
    'slides renamed': (slides(), renamed, {}),
    'slides deleted': (slides(), deleted, {}),
    'slides replaced by others': (slides(), replaced, {'Lezione 3 nuova.pptx': 'new', 'Lezione 3.pptx': 'gone'}),
    'notebook: a page for another lesson': (notebook((3, 'NOTEONE')), notebook((3, 'NOTEONE'), (4, 'NOTETWO')), {}),
    'notebook: the page of this lesson': (notebook((3, 'NOTEONE')), notebook((3, 'NOTETWO')), {'Quaderno.txt': 'changed'}),
    'notebook added': (nothing, notebook((3, 'NOTEONE')), {'Quaderno.txt': 'new'}),
    'transcript corrected': (nothing, corrected, {'Testo.txt': 'changed'}),
}


@pytest.mark.parametrize('had,then,files', SINCE.values(), ids=SINCE)
def test_the_plan_says_what_the_run_does_with_a_lesson_that_has_notes(student, had, then, files):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    had(student, course)
    student.notes(course, 3)
    then(student, course)
    request = dict(course=course, lessons='3')
    for step in ('plan', 'run', 'plan again', 'run again'):
        paid = len(student.writer.requests)
        reply = student.call('notes.plan' if 'plan' in step else 'notes.run', **request)
        again = files if 'again' not in step else {}
        assert reply.code == 0 and reply.status in ('PLANNED', 'NEEDS_PREPARATION', 'COMPLETED_WITH_WARNINGS'), reply.message
        assert reply.data['already_in_word'] == ([] if again else [f'{course}-L03']), step
        assert {row['name']: row['change'] for item in reply.data['rewritten'] for row in item['files']} == again, step
        assert all(plain(item['reason']) and all(f'«{name}»' in item['reason'] for name in again) for item in reply.data['rewritten'])
        row = row_of(student, course)  # The list of lessons has the same judgement, in the same words.
        judged = {item['reason'] for item in reply.data['rewritten']} if step == 'plan' else set()
        assert ({row['notes_outdated']['reason']} if row['notes_outdated'] else set()) == judged and not row['notes_to_check'], step
        assert len(student.writer.requests) - paid == (step == 'run' and bool(files)), step


def row_of(student, course):
    return student.lesson(course, 3)


def edited(**edit):
    def gesture(student, course, copy):
        row = row_of(student, course)
        reply = student.call('library.editLesson', edit={'id': row['id'], **{key: row['transcript_ids'][0] if value == 'its text' else value for key, value in edit.items()}})
        assert not reply.error, reply.error
    return gesture


def then(*gestures):
    def all_of_them(student, course, copy):
        for gesture in gestures: gesture(student, course, copy)
    return all_of_them


def patched(*patches):
    def gesture(student, course, copy):
        identifier = row_of(student, course)['id']
        for patch in patches:
            assert student.edit_lesson(identifier, **patch).status == 'OK'
        if row_of(student, course)['revision_required']:
            CONFIRM(student, course, copy)
    return gesture


def moved_text(name):
    def gesture(student, course, copy):
        (copy.parent / name).parent.mkdir(exist_ok=True)
        copy.rename(copy.parent / name)
    return gesture


CONFIRM = edited(action='review-sources', transcript='its text')
GESTURES = {
    'title': patched({'title': 'La scorta di sicurezza'}), 'date': patched({'date': '2026-10-05T08:30:00+00:00'}),
    'another number and back': patched({'number': 9}, {'number': 3}), 'another course and back': patched({'course': 'DIRITTOPRIVA'}, {'course': 'GESTIONEOPER'}),
    'source confirmed again': CONFIRM, 'text chosen again': edited(action='prefer-transcript', transcript='its text'),
    'cancelled and not': then(edited(action='cancelled'), edited(action='uncancelled')),
    'removed and restored': lambda student, course, copy: [student.call('library.editLesson', edit={'action': action, 'id': identifier})
                                                          for identifier in [row_of(student, course)['id']] for action in ('hide', 'restore')],
    'list of its files': edited(action='inventory'),
    'marked as not recorded and back': lambda student, course, copy: [
        patched({'date': '2026-10-05T08:30:00+00:00'})(student, course, copy),
        *[student.call('library.editLesson', edit={'action': action, 'id': row_of(student, course)['id']}) for action in ('not-recorded', 'recorded')]],
    'text renamed in the app': lambda student, course, copy: student.call('library.renameTranscript', transcript=row_of(student, course)['transcript_ids'][0], name='Scorta'),
    'text renamed in the Finder': moved_text('Scorta.txt'), 'text moved into a folder': moved_text('Primo mese/Lezione.txt'),
    'text renamed, then links verified': then(moved_text('Scorta.txt'), lambda student, *_: student.call('library.verify')),
    'text saved again by another program': lambda student, course, copy: copy.write_bytes(b'\xef\xbb\xbf' + copy.read_text().replace(' ', '\r\n', 3).encode() + b'\r\n'),
    'text saved again and renamed': then(lambda student, course, copy: copy.write_text(copy.read_text() + '\n', encoding='utf-16'), moved_text('Scorta.txt')),
    'dates of the file': lambda student, course, copy: os.utime(copy, (1_600_000_000, 1_600_000_000)),
    'an audio nobody transcribed': lambda student, course, copy: student.import_audio(student.audio('Altro.wav', 9), course, 3),
    'the same text given again': lambda student, course, copy: student.call('library.importTranscript', path=str(student.downloads / 'Testo.txt'), course=course, lesson=3),
}


@pytest.mark.parametrize('heard', [False, True], ids=['a text file', 'a recording'])
def test_deleting_a_file_of_a_finished_lesson_costs_nothing(student, heard):
    course = student.course()
    if heard:
        student.transcribe(student.import_audio(student.audio('Lezione.wav', 4), course, 3))
    else:
        student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    student.notes(course, 3)
    for path in student.call('library.editLesson', edit={'action': 'inventory', 'id': row_of(student, course)['id']}).data['files']:
        if '/runs/' in path: continue  # The engine's own records are not files of the student.
        identifier = row_of(student, course)['id']
        assert not student.call('library.editLesson', edit={'action': 'delete-file', 'id': identifier, 'path': path}).error
        Path(path).unlink()
        assert not student.call('library.editLesson', edit={'action': 'trash-completed', 'id': identifier, 'completed': [path]}).error
        assert student.call('notes.plan', course=course, lessons='3').data['already_in_word'] == [f'{course}-L03']
        assert student.notes(course, 3).code == 0 and len(student.writer.requests) == 1
        assert row_of(student, course)['notes_outdated'] is None


@also('heard', True, False, ids=lambda heard: 'a recording' if heard else 'a text file')
@rows('gesture', GESTURES, 'another number and back', 'source confirmed again', 'marked as not recorded and back', 'text renamed, then links verified', 'text saved again and renamed', 'an audio nobody transcribed', 'the same text given again')
def test_a_gesture_that_leaves_the_words_alone_never_costs_a_request(student, gesture, heard):
    course, other = student.course(), student.course('Diritto privato')
    assert (course, other) == ('GESTIONEOPER', 'DIRITTOPRIVA')
    text = student.text('Testo.txt', 'TEXTONE')
    if heard:
        student.transcribe(student.import_audio(student.audio('Lezione.wav', 4), course, 3))
    else:
        student.call('library.importTranscript', path=str(text), course=course, lesson=3)
    slides()(student, course)
    notebook((3, 'NOTEONE'))(student, course)
    word = section(student.notes(course, 3).word, f'{course}-L03')
    copy, = [Path(row['path']) for row in student.library()['transcripts']]
    gesture(student, course, copy)
    plan = student.call('notes.plan', course=course, lessons='3')
    if heard and row_of(student, course)['revision_required']:  # A recording and another text: the student chooses, nothing is paid.
        assert plan.data['lessons_needing_preparation'][0]['code'] == 'AMBIGUOUS_TRANSCRIPT' and gesture is GESTURES['the same text given again']
        return
    assert plan.data['already_in_word'] == [f'{course}-L03'] and not plan.data['rewritten']
    done = student.notes(course, 3)
    assert done.code == 0 and len(student.writer.requests) == 1 and section(done.word, f'{course}-L03') == word
    corrected(student, course)  # And a correction made after any of them is still seen.
    assert student.call('notes.plan', course=course, lessons='3').data['rewritten'][0]['code'] == 'sources_changed'


def deck(*pages, name='Lezione 3.pptx', marked=False, author='Docente'):
    def write(folder):
        from pptx import Presentation
        slides = Presentation()
        slides.core_properties.author = author
        for text in pages:
            page = slides.slides.add_slide(slides.slide_layouts[1])
            page.shapes.title.text, page.placeholders[1].text = 'Scorta di sicurezza', text
            if marked: page.shapes.add_shape(1, 0, 0, 90000, 90000)
        slides.save(folder / name)
    return write


def pdf(*pages, name='Lezione 3.pdf', **options):
    return lambda folder: write_pdf(folder / name, *pages, **options)


def damaged(name, content):
    return lambda folder: (folder / name).write_bytes(content)


def instead(write):
    def swap(folder):
        for path in folder.iterdir(): path.unlink()
        write(folder)
    return swap


ONE, TWO = 'Il lotto economico bilancia ordini e giacenza SLIDEONE', 'Il livello di servizio decide la scorta SLIDETWO'
SAME_FILE = {
    # case: (the slides of the notes, the slides now, what happens: nothing, a doubt that is said, or written again)
    'pptx saved again': (deck(ONE, TWO), deck(ONE, TWO, author='OneDrive'), 'same'),
    'pptx with shapes drawn on it': (deck(ONE, TWO), deck(ONE, TWO, marked=True), 'same'),
    'pptx with its pages moved': (deck(ONE, TWO), deck(TWO, ONE), 'same'),
    'pptx with a page more': (deck(ONE), deck(ONE, TWO), 'changed'),
    'pptx with other words': (deck(ONE), deck(TWO), 'changed'),
    'pdf with highlights and margin notes': (pdf(ONE, TWO), pdf(ONE, TWO, marks='chiedere al docente'), 'same'),
    'pdf saved again, with a hyphen of a broken line': (pdf('Il segnale premapped arriva'), pdf('Il segnale pre-mapped arriva'), 'same'),
    'pdf exported again': (pdf(ONE, TWO), pdf(ONE, TWO, line=20), 'same'),
    'pdf with its pages moved': (pdf(ONE, TWO), pdf(TWO, ONE), 'same'),
    'pdf with other words': (pdf(ONE), pdf(TWO), 'changed'),
    'the pptx exported as pdf': (deck(ONE), instead(pdf('Scorta di sicurezza ' + ONE)), 'same'),
    'marked and renamed': (pdf(ONE), instead(pdf(ONE, marks='bene', name='L03 con note.pdf')), 'same'),
    'a marked copy beside the original': (pdf(ONE), pdf(ONE, marks='bene', name='Lezione 3 annotata.pdf'), 'same'),
    'a scan with marks': (pdf('', ''), pdf('', '', marks='bene'), 'doubt'),
    'a marked copy of a scan': (pdf(''), pdf('', marks='bene', name='Lezione 3 annotata.pdf'), 'doubt'),
    'a scan with a page more': (pdf(''), pdf('', ''), 'changed'),
    'still being copied': (pdf(ONE), damaged('Lezione 3.pdf', b''), 'doubt'),
    'a damaged pptx': (deck(ONE), damaged('Lezione 3.pptx', b'PK broken'), 'doubt'),
}


@rows('before,after,result', SAME_FILE, 'pptx saved again', 'pptx with shapes drawn on it', 'pptx with other words', 'pdf with highlights and margin notes', 'the pptx exported as pdf', 'a marked copy beside the original', 'a scan with marks', 'a damaged pptx')
def test_slides_that_say_the_same_never_cost_a_second_request(student, monkeypatch, before, after, result):
    from mynotes import notes_sources
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    folder = student.folder(course, 'materials')
    before(folder)
    word = section(student.notes(course, 3).word, f'{course}-L03')
    after(folder)
    looked, real = [], notes_sources._same_slides
    monkeypatch.setattr(notes_sources, '_same_slides', lambda *args: looked.append(1) or real(*args))
    for _ in range(3):
        plan = student.call('notes.plan', course=course, lessons='3').data
        assert plan['already_in_word'] == ([] if result == 'changed' else [f'{course}-L03'])
        assert [plain(row['reason']) and 'Genera da capo' in row['reason'] for row in plan['not_compared']] == [True] * (result == 'doubt')
    assert len(looked) == 1 or result == 'doubt', 'A plan reads the slides once for each version of them'
    done = student.notes(course, 3)
    assert done.code == 0 and done.data['not_compared'] == plan['not_compared']
    assert len(student.writer.requests) == (2 if result == 'changed' else 1)
    assert result == 'changed' or section(done.word, f'{course}-L03') == word


def test_slides_saved_again_do_not_write_a_finished_lesson_with_the_missing_one(student):
    course = student.course()
    for number in (3, 4):
        student.call('library.importTranscript', path=str(student.text(f'Testo {number}.txt', f'TEXT{"ONE" if number == 3 else "TWO"}')), course=course, lesson=number)
    deck(ONE)(student.folder(course, 'materials'))
    student.notes(course, 3)
    deck(ONE, marked=True)(student.folder(course, 'materials'))
    student.notes(course, 3, 4)
    assert [request.batch_context['lessons'] for request in student.writer.requests] == [[f'{course}-L03'], [f'{course}-L04']]


def test_a_lesson_whose_text_was_swapped_says_that_its_notes_are_of_another(student):
    economics, statistics = student.course('Economia'), student.course('Statistica')
    student.call('library.importTranscript', path=str(student.text('Economia.txt', 'TEXTONE')), course=statistics, lesson=1)
    student.notes(statistics, 1)
    wrong = student.lesson(statistics, 1)
    student.edit_lesson(wrong['id'], course=economics, number=1)
    edited_row = student.lesson(economics, 1)
    student.call('library.editLesson', edit={'action': 'review-sources', 'id': edited_row['id'], 'transcript': edited_row['transcript_ids'][0]})
    student.call('library.importTranscript', path=str(student.text('Statistica.txt', 'TEXTTWO')), course=statistics, lesson=1, replace=True)
    student.call('library.verify')
    row = student.lesson(statistics, 1)
    assert row['in_course_word'] and plain(row['notes_outdated']['reason']) and '«Statistica.txt»' in row['notes_outdated']['reason']
    done = student.notes(statistics, 1)
    assert 'TEXTTWO' in section(done.word, f'{statistics}-L01') and 'TEXTONE' not in section(done.word, f'{statistics}-L01')
    assert student.lesson(statistics, 1)['notes_outdated'] is None


def test_a_lesson_whose_text_went_away_says_where_it_is(student):
    course = student.course()
    for number, word in ((1, 'TEXTONE'), (2, 'TEXTTWO')):
        student.call('library.importTranscript', path=str(student.text(f'Testo {number}.txt', word)), course=course, lesson=number)
    student.notes(course, 1)
    first, second = student.lesson(course, 1), student.lesson(course, 2)
    assert not student.call('library.editLesson', edit={'action': 'move-transcript', 'id': first['id'], 'transcript': first['transcript_ids'][0], 'target': second['id']}).error
    reason = student.lesson(course, 1)['notes_outdated']['reason']
    assert plain(reason) and f'della lezione 2 di {course}' in reason


def test_the_list_opens_no_slides_and_says_what_it_does_not_know(student, monkeypatch):
    from mynotes import notes_sources
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    deck(ONE)(student.folder(course, 'materials'))
    student.notes(course, 3)
    for change, outdated in ((deck(ONE, marked=True), False), (deck(TWO), True)):
        change(student.folder(course, 'materials'))
        with monkeypatch.context() as patch:
            patch.setattr(notes_sources, '_same_slides', lambda *_: pytest.fail('The list opened the slides'))
            row = row_of(student, course)
            assert row['notes_to_check'] and row['notes_outdated'] is None
        plan = student.call('notes.plan', course=course, lessons='3').data
        row = row_of(student, course)
        assert not row['notes_to_check'] and bool(row['notes_outdated']) == outdated == bool(plan['rewritten'])


def while_writing(student, monkeypatch, gesture):
    """The student does something while the agent is writing."""
    write = student.writer.run
    def run(*args, **options):
        answer = write(*args, **options)
        gesture()
        return answer
    monkeypatch.setattr(providers, '_run_structured_worker', run)


@pytest.mark.parametrize('what', ['transcript', 'slides', 'notebook'])
def test_a_correction_made_while_the_agent_writes_does_not_waste_the_answer(student, monkeypatch, what):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    deck(ONE)(student.folder(course, 'materials'))
    notebook((3, 'NOTEONE'))(student, course)
    text = Path(student.library()['transcripts'][0]['path'])
    change = {'transcript': lambda: text.write_text(text.read_text() + ' TEXTNEW'), 'slides': lambda: deck(TWO)(student.folder(course, 'materials')),
              'notebook': lambda: notebook((3, 'NOTETWO'))(student, course)}[what]
    with monkeypatch.context() as patch:
        while_writing(student, patch, change)
        done = student.notes(course, 3)
    assert done.code == 0 and 'TEXTONE' in section(done.word, f'{course}-L03') and len(student.writer.requests) == 1
    plan = student.call('notes.plan', course=course, lessons='3').data
    row = row_of(student, course)
    assert plain(row['notes_outdated']['reason']) and row['notes_outdated']['reason'] == plan['rewritten'][0]['reason']
    assert ('tua correzione' in row['notes_outdated']['reason']) == (what == 'transcript')
    student.notes(course, 3)
    assert len(student.writer.requests) == 2 and row_of(student, course)['notes_outdated'] is None


def test_notes_whose_text_went_to_another_lesson_while_the_agent_wrote_stay_out_of_the_word(student, monkeypatch):
    from mynotes import lesson_registry
    course = student.course()
    for number, word in ((1, 'TEXTONE'), (2, 'TEXTTWO')):
        student.call('library.importTranscript', path=str(student.text(f'Testo {number}.txt', word)), course=course, lesson=number)
    first, second = student.lesson(course, 1), student.lesson(course, 2)
    move = lambda source, target: lesson_registry.action(student.workspace, {'action': 'move-transcript', 'id': source['id'],
                                                                             'transcript': first['transcript_ids'][0], 'target': target['id']})
    monkeypatch.setattr(lesson_registry, '_idle', lambda *_, **__: None)
    with monkeypatch.context() as patch:
        while_writing(student, patch, lambda: move(first, second))
        stopped = student.notes(course, 1)
    stop = stopped.data['stop']
    assert plain(stop['message']) and f'della lezione 2 di {course}' in stop['message'] and (stop['code'], stop['cost']) == ('text_elsewhere', 'free')
    assert not student.lesson(course, 1)['in_course_word']
    move(second, first)
    assert 'TEXTONE' in section(student.notes(course, 1).word, f'{course}-L01') and len(student.writer.requests) == 1


def stopped_after_the_answer(student, course, *lessons):
    """The computer goes off once the notes are written and paid for, before they reach the Word."""
    from mynotes import batch_documents
    def off(*_, **__): raise KeyboardInterrupt
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(batch_documents, 'build_batch_documents', off)
        with pytest.raises(KeyboardInterrupt) as stopped:
            student.notes(course, *lessons)
    assert stopped.value.notes_stop['answer_saved'] and stopped.value.notes_stop['cost'] == 'free'
    return stopped.value.notes_stop['batch_id']


def another_text(student, course):
    """The TXT that was read is still there: only its lesson has another."""
    assert not student.call('library.importTranscript', path=str(student.text('Altro.txt', 'TEXTTWO')), course=course, lesson=3, replace=True).error


# what the student did meanwhile; what the plan calls it
@pytest.mark.parametrize('resumed', [False, True], ids=['asked again', 'Riprendi'])
@pytest.mark.parametrize('change,said', [(corrected, 'prima della tua correzione a «'), (another_text, 'prima che cambiassero i file della lezione (')])
def test_an_answer_paid_before_the_text_was_replaced_is_delivered_and_says_so(student, change, said, resumed):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    job = stopped_after_the_answer(student, course, 3)
    change(student, course)
    plan = student.call('notes.plan', course=course, lessons='3').data
    row, = plan['saved_work'][0]['outdated']
    assert plan['requests'] == 0 and row['code'] == 'notes_outdated' and plain(row['reason']) and said in row['reason']
    assert not plan['rewritten'] and [w['reason'] for w in plan['warnings'] if w['code'] == 'notes_outdated'] == [row['reason']]
    done = student.call('notes.run', course=course, resume=job) if resumed else student.notes(course, 3)
    assert 'TEXTONE' in section(done.word, f'{course}-L03') and len(student.writer.requests) == 1
    assert resumed or [w['reason'] for w in done.data['warnings'] if w['code'] in {'notes_outdated', 'source_changed'}] == [row['reason']]
    assert plain(row_of(student, course)['notes_outdated']['reason'])  # And the list goes on saying it.
    plan = student.call('notes.plan', course=course, lessons='3').data
    assert plan['requests'] == 1 and [row['code'] for row in plan['rewritten']] == ['sources_changed'] and 'saved_work' not in plan
    student.notes(course, 3)
    assert len(student.writer.requests) == 2 and row_of(student, course)['notes_outdated'] is None


def test_an_answer_paid_before_the_text_went_to_another_lesson_stays_out_of_the_word(student):
    course = student.course()
    for number, word in ((3, 'TEXTONE'), (4, 'TEXTTWO')):
        student.call('library.importTranscript', path=str(student.text(f'Testo {number}.txt', word)), course=course, lesson=number)
    stopped_after_the_answer(student, course, 3)
    first, second = row_of(student, course), student.lesson(course, 4)
    assert not student.call('library.editLesson', edit={'action': 'move-transcript', 'id': first['id'], 'transcript': first['transcript_ids'][0], 'target': second['id']}).error
    plan = student.call('notes.plan', course=course, lessons='3').data
    assert 'saved_work' not in plan and plan['requests'] == 0 and plain(plan['lessons_needing_preparation'][0]['reason'])
    stopped = student.notes(course, 3)
    assert stopped.status == 'NEEDS_TRANSCRIPT' and not row_of(student, course)['in_course_word'] and len(student.writer.requests) == 1


# --- A lesson changes number, before or after its notes -----------------------------------------

MOVES = {
    # case: (lessons written before, {old number: new one}, lessons asked after)
    'never written': ((), {3: 7}, (7,)), 'never written, swapped': ((), {3: 4, 4: 3}, (3, 4)), 'never written, shifted': ((), {3: 4, 4: 5}, (4, 5)),
    'written': ((3,), {3: 7}, (7,)), 'written, swapped': ((3, 4), {3: 4, 4: 3}, (3, 4)), 'written, shifted': ((3, 4), {3: 4, 4: 5}, (4, 5)),
    'one written, swapped': ((3,), {3: 4, 4: 3}, (3, 4)), 'one written, shifted': ((4,), {3: 4, 4: 5}, (4, 5)),
}


def two_texts(student):
    course = student.course()
    for number in (3, 4):
        student.call('library.importTranscript', path=str(student.text(f'Testo {number}.txt', f'TEXT{number}X')), course=course, lesson=number)
    return course


def move_numbers(student, course, numbers):
    changes = [{'id': student.lesson(course, old)['id'], 'before': old, 'number': new} for old, new in numbers.items()]
    token = student.call('library.editLesson', edit={'action': 'renumber', 'changes': changes, 'preview': True}).data['token']
    assert not student.call('library.editLesson', edit={'action': 'renumber', 'changes': changes, 'token': token}).error


def confirm(student, course, number):
    row = student.lesson(course, number)
    return student.call('library.editLesson', edit={'action': 'review-sources', 'id': row['id'], 'transcript': row['transcript_ids'][0]})


@rows('written,numbers,asked', MOVES, 'never written, swapped', 'written', 'written, swapped', 'one written, shifted')
def test_a_lesson_that_changes_number_has_its_own_notes_there(student, written, numbers, asked):
    course = two_texts(student)
    if written:
        student.notes(course, *written)
    paid = len(student.writer.requests)
    move_numbers(student, course, numbers)
    for old, new in numbers.items():
        row = student.lesson(course, new)
        assert row['revision_required'] == (old in written)  # Nothing to confirm where nothing was written.
        assert row['in_course_word'] == (old in written)
    for old, new in numbers.items():
        if old in written:
            refused = student.call('notes.plan', course=course, lessons=str(new))
            assert refused.detail.get('code') == 'LESSON_NEEDS_REVIEW' and plain(refused.error) and f'Prima era la {old}' in refused.error
            confirm(student, course, new)
    lessons = ','.join(map(str, asked))
    plan = student.call('notes.plan', course=course, lessons=lessons).data
    assert all(plain(row['reason']) for row in plan['rewritten']) and not plan['already_in_word']
    done = student.notes(course, *asked)
    assert done.code == 0 and len(student.writer.requests) == paid + len(asked)
    for old, new in numbers.items():
        assert f'TEXT{old}X' in section(done.word, f'{course}-L{new:02d}')
        assert words(done.word).count(f'TEXT{old}X') == 1  # Not under the old number too.
        row = student.lesson(course, new)
        assert row['in_course_word'] and row['notes_outdated'] is None
    assert student.call('notes.plan', course=course, lessons=lessons).data['already_in_word'] == [f'{course}-L{new:02d}' for new in asked]


def test_the_section_of_the_old_number_stays_when_the_student_wrote_in_it(student):
    course = two_texts(student)
    word = student.notes(course, 3).word
    document = Document(word)
    next(p for p in document.paragraphs if 'TEXT3X' in p.text).add_run(' MIOTESTO')
    document.save(word)
    move_numbers(student, course, {3: 7})
    confirm(student, course, 7)
    done = student.notes(course, 7)
    assert 'MIOTESTO' in section(done.word, f'{course}-L03') and 'TEXT3X' in section(done.word, f'{course}-L07')
    said = [row['reason'] for row in done.data['warnings'] if row['code'] == 'old_number_kept']
    assert len(said) == 1 and plain(said[0]) and 'lezione 3' in said[0]


def test_an_undo_after_a_new_number_costs_nothing(student):
    course = two_texts(student)
    student.notes(course, 3)
    move_numbers(student, course, {3: 7})
    confirm(student, course, 7)
    word = student.notes(course, 7).word
    assert not student.call('notes.undo', course=course).error
    assert 'TEXT3X' in section(word, f'{course}-L03') and f'{course}-L07' not in words(word)
    student.notes(course, 7)
    assert 'TEXT3X' in section(word, f'{course}-L07') and len(student.writer.requests) == 2


def test_a_lesson_moved_to_another_course_leaves_the_other_word_alone(student):
    course, other = two_texts(student), student.course('Diritto privato')
    before = student.notes(course, 3).word
    kept = before.read_bytes()
    student.edit_lesson(student.lesson(course, 3)['id'], course=other)
    confirm(student, other, 3)
    reason, = [row['reason'] for row in student.call('notes.plan', course=other, lessons='3').data['rewritten']]
    assert plain(reason) and course in reason and 'toglila tu' in reason
    done = student.notes(other, 3)
    assert 'TEXT3X' in section(done.word, f'{other}-L03') and before.read_bytes() == kept
    said, = [row['reason'] for row in done.data['warnings'] if row['code'] == 'old_course_kept']
    assert plain(said) and '«Gestione operativa», alla lezione 3' in said


@pytest.mark.parametrize('gesture,code', [('hide', 'LESSON_REMOVED'), ('move', 'LESSON_RENUMBERED')])
def test_a_refused_lesson_says_why_and_the_apps_get_a_code(student, gesture, code):
    course = two_texts(student)
    student.notes(course, 3)
    if gesture == 'hide':
        student.call('library.editLesson', edit={'action': 'hide', 'id': student.lesson(course, 3)['id']})
    else:
        move_numbers(student, course, {3: 7})
    refused = student.call('notes.plan', course=course, lessons='3')
    assert refused.detail.get('code') == code and plain(refused.error)


# --- A lesson in several pieces -----------------------------------------------------------------

def left_out(reply):
    return [row['reason'] for row in reply.data['warnings'] if row['code'] == 'part_left_out']


def halves(student, course):
    return [student.import_audio(student.audio(f'{name} parte.wav', seconds), course, 2) for name, seconds in (('Prima', 4), ('Seconda', 5))]


def join(student, course, **more):
    return student.call('library.editLesson', edit={'action': 'join-transcripts', 'id': student.lesson(course, 2)['id'], **more})


@pytest.mark.parametrize('first_alone', [False, True], ids=['both recordings at once', 'the second one after the notes'])
def test_a_lesson_recorded_in_two_parts_becomes_one_lesson(student, first_alone):
    course = student.course()
    if first_alone:
        first = student.import_audio(student.audio('Prima parte.wav', 4), course, 2)
        student.transcribe(first)
        student.notes(course, 2)
        second = student.import_audio(student.audio('Seconda parte.wav', 5), course, 2)
        said, = left_out(student.call('notes.plan', course=course, lessons='2'))
        assert plain(said) and '«Seconda parte»' in said and 'trascrivilo' in said
    else:
        first, second = halves(student, course)
        plan = student.call('notes.plan', course=course, lessons='2').data['lessons_needing_preparation'][0]
        assert plan['code'] == 'MISSING_TRANSCRIPT' and '«Prima parte», «Seconda parte»' in plan['reason']
        student.transcribe(first)
    assert student.transcribe(second).status == 'COMPLETED'
    paid = len(student.writer.requests)
    stopped = student.notes(course, 2)
    assert stopped.data['lessons_needing_preparation'][0]['reason'] == 'AMBIGUOUS_TRANSCRIPT'
    assert 'unisci' in stopped.message and len(student.writer.requests) == paid
    done = join(student, course)
    assert done.data['parts'] == ['Prima parte', 'Seconda parte'] and plain(done.data['message'])
    assert len(student.lesson(course, 2)['transcript_ids']) == 3  # The parts stay.
    done = student.notes(course, 2)
    assert all(word in section(done.word, f'{course}-L02') for word in ('VOICE4', 'VOICE5'))
    assert not left_out(done) and len(student.writer.requests) == paid + 1
    assert student.call('notes.plan', course=course, lessons='2').data['already_in_word'] == [f'{course}-L02']


def test_an_audio_chosen_among_two_can_be_reconsidered(student):
    course = student.course()
    first, second = halves(student, course)
    student.call('library.preferAudio', recordingId=first)
    student.transcribe(first)
    done = student.notes(course, 2)
    assert '«Seconda parte»' in left_out(done)[0] and 'riammettilo' in left_out(done)[0]  # Half a lesson is never silent.
    student.call('library.excludeAudio', recordingId=second)
    assert not left_out(student.notes(course, 2)) and len(student.writer.requests) == 1
    student.call('library.restoreAudio', recordingId=second)
    assert student.transcribe(second).status == 'COMPLETED' and not join(student, course).error
    assert 'VOICE5' in section(student.notes(course, 2).word, f'{course}-L02')


def test_notes_written_in_one_step_can_get_their_other_part(student):
    course = student.course()
    first = student.import_audio(student.audio('Prima parte.wav', 4), course, 2)
    done = student.process(course, 2, audio=student.audio('Seconda parte.wav', 5))
    assert [row['names'] for row in done.data['notes']['warnings'] if row['code'] == 'part_left_out'] == [['Prima parte']]
    student.transcribe(first)
    assert join(student, course).data['parts'] == ['Prima parte', 'Seconda parte']
    text = section(student.notes(course, 2).word, f'{course}-L02')
    assert 'VOICE4' in text and 'VOICE5' in text


def test_a_text_continues_the_one_of_the_lesson(student):
    course = student.course()
    give = lambda name, word, **more: student.call('library.importTranscript', path=str(student.text(name, word)), course=course, lesson=2, **more)
    give('Parte 1.txt', 'TEXTONE')
    asked = give('Parte 2.txt', 'TEXTTWO')
    assert asked.status == 'CONFLICT' and 'come seguito' in asked.message
    joined = Path(give('Parte 2.txt', 'TEXTTWO', join=True).data['transcript']['path'])
    joined.write_text(joined.read_text().replace('TEXTTWO', 'TEXTTWO TEXTMINE'))  # The student corrects the joined text.
    last = give('Parte 10.txt', 'TEXTTEN', join=True)
    assert last.data['parts'] == ['Parte 1', 'Parte 2', 'Parte 10']
    text = Path(last.data['transcript']['path']).read_text()
    assert [text.index(word) for word in ('TEXTONE', 'TEXTTWO TEXTMINE', 'TEXTTEN')] == sorted(text.index(word) for word in ('TEXTONE', 'TEXTTWO TEXTMINE', 'TEXTTEN'))
    assert student.notes(course, 2).code == 0 and len(student.writer.requests) == 1


def test_parts_are_joined_in_the_order_the_student_gives(student):
    course = student.course()
    for name, word in (('A.txt', 'TEXTONE'), ('B.txt', 'TEXTTWO')):
        student.call('library.importTranscript', path=str(student.text(name, word)), course=course, lesson=2, replace=True)
    ids = {row['title']: row['id'] for row in student.library()['transcripts']}
    assert join(student, course, transcripts=[ids['B'], ids['A']]).data['parts'] == ['B', 'A']
    corrected_part = next(Path(row['path']) for row in student.library()['transcripts'] if row['title'] == 'A')
    corrected_part.write_text(corrected_part.read_text() + ' TEXTNEW')
    said, = [row['reason'] for row in student.call('notes.plan', course=course, lessons='2').data['warnings'] if row['code'] == 'part_corrected']
    assert plain(said) and '«A»' in said
    for wrong in ([ids['A']], [ids['A'], ids['A']], [ids['A'], 'no such text']):
        assert plain(join(student, course, transcripts=wrong).error)


@pytest.mark.parametrize('same', [True, False])
def test_two_copies_of_a_text_are_one_text(student, same):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=2)
    text = Path(student.library()['transcripts'][0]['path'])
    text.with_name('Lezione 2.txt').write_text(text.read_text().replace(' ', '\n', 2) if same else 'Altra cosa TEXTTWO')
    student.call('library.verify')
    assert student.lesson(course, 2)['revision_required'] != same
    done = student.notes(course, 2)
    assert (done.code == 0) == same and len(student.writer.requests) == int(same)


# --- Files that do not open, or that are not there ----------------------------------------------

BROKEN = {'damaged slides': ('Lezione 3.pptx', b'broken'), 'damaged PDF': ('Lezione 3.pdf', b'%PDF broken'), 'empty PDF': ('Lezione 3.pdf', b''),
          'damaged Word': ('Lezione 3.docx', b'broken'), 'old PowerPoint without LibreOffice': ('Lezione 3.ppt', b'x' * 600)}


def reasons(done, code):
    return [row['reason'] for row in done.data['warnings'] if row['code'] == code]


@rows('name,data', BROKEN, 'damaged slides', 'empty PDF', 'old PowerPoint without LibreOffice')
def test_a_file_that_does_not_open_never_keeps_a_lesson_from_being_written(student, name, data):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    (student.folder(course, 'materials') / name).write_bytes(data)
    done = student.notes(course, 3)
    said, = reasons(done, 'file_unreadable')
    assert done.code == 0 and 'TEXTONE' in section(done.word, f'{course}-L03') and name in said and plain(said)
    # The app in English says it in its own words.
    assert [(row['names'], row['why']) for row in done.data['warnings'] if row['code'] == 'file_unreadable'] == [([name], 'old_format' if name.endswith('.ppt') else 'damaged')]


def test_slides_in_a_format_that_is_not_read_are_named_unless_there_is_a_copy(student):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    folder = student.folder(course, 'materials')
    for name in ('Lezione 3.key', 'Lezione 3 esercizi.odp', 'Lezione 4.key'):
        (folder / name).write_bytes(b'slides')
    (folder / 'Lezione 3 esercizi.txt').write_text('SLIDETEXT')
    done = student.notes(course, 3)
    said, = reasons(done, 'file_unreadable')
    assert done.code == 0 and '«Lezione 3.key»' in said and 'odp' not in said and 'Lezione 4' not in said and plain(said)
    assert [(row['names'], row['why']) for row in done.data['warnings'] if row['code'] == 'file_unreadable'] == [(['Lezione 3.key'], 'other_format')]


def test_a_file_that_breaks_after_the_notes_costs_nothing_and_a_good_one_is_used(student):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    student.notes(course, 3)
    deck = student.folder(course, 'materials') / 'Lezione 3.pdf'
    for write, paid in ((lambda: deck.write_bytes(b'%PDF broken'), 1), (lambda: write_pdf(deck, 'La scorta SLIDEONE'), 2), (lambda: deck.write_bytes(b'%PDF broken again'), 2)):
        write()
        plan = student.call('notes.plan', course=course, lessons='3').data
        done = student.notes(course, 3)
        assert len(student.writer.requests) == paid and done.code == 0
        if deck.read_bytes().startswith(b'%PDF broken'):
            assert not plan['rewritten'] and 'non si apre' in plan['not_compared'][0]['reason'] and not student.lesson(course, 3)['notes_outdated']
    assert 'SLIDEONE' in section(done.word, f'{course}-L03')


@pytest.mark.parametrize('encoding', ['utf-16', 'latin-1', 'utf-8-sig'])
def test_text_materials_of_any_encoding_are_read(student, encoding):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    (student.folder(course, 'materials') / 'Lezione 3.txt').write_bytes('Perché SLIDEONE'.encode(encoding))
    assert 'SLIDEONE' in section(student.notes(course, 3).word, f'{course}-L03')


def test_a_folder_that_is_away_is_said_and_used_when_it_comes_back(student):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    folder, away = student.folder(course, 'materials'), student.root / 'Disco'
    student.slides('Lezione 3.pptx', 'SLIDEONE', folder)
    folder.rename(away)
    done = student.notes(course, 3)
    said, = reasons(done, 'file_missing')
    assert 'TEXTONE' in section(done.word, f'{course}-L03') and folder.name in said and plain(said)
    away.rename(folder)
    done = student.notes(course, 3)
    assert 'SLIDEONE' in section(done.word, f'{course}-L03') and not reasons(done, 'file_missing')
    folder.rename(away)  # The notes have these slides already: nothing to say, nothing to pay.
    done = student.notes(course, 3)
    assert not reasons(done, 'file_missing') and len(student.writer.requests) == 2 and 'SLIDEONE' in section(done.word, f'{course}-L03')


def test_a_course_keeps_its_code_and_a_name_of_its_own(student):
    course, other = student.course('Gestione operativa'), student.course('Diritto privato')
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=1)
    student.notes(course, 1)
    for change in ({'code': 'ALTRO'}, {'name': 'DIRITTO  privato'}):
        assert plain(student.call('course.edit', code=course, course=change).error)
    assert not student.call('course.edit', code=course, course={'name': 'Gestione nuova'}).error
    again = student.notes(course, 1)
    assert 'TEXTONE' in section(again.word, f'{course}-L01') and len(student.writer.requests) == 1


def test_a_transcript_changed_to_another_encoding_is_shown_as_it_is(student):
    course = student.course()
    student.call('library.folder', path=str(student.root / 'Raccolta'))
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=1)
    copy, = (student.root / 'Raccolta').rglob('*.txt')
    copy.write_bytes('Perché 🎓 costa 5 €'.encode('utf-16'))
    assert student.call('library.transcript', lectureId=f'{course}-L01').data['text'] == 'Perché 🎓 costa 5 €'


def test_a_number_that_notes_cannot_have_says_what_to_do(student):
    course = student.course()
    assert student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=120).status == 'OK'
    refused = student.notes(course, 120)
    assert plain(refused.error) and 'da 1 a 99' in refused.error
    assert not student.edit_lesson(student.lesson(course, 120)['id'], number=12).error
    assert 'TEXTONE' in section(student.notes(course, 12).word, f'{course}-L12')


# --- The student goes on while an audio is being transcribed ------------------------------------

DURING = {
    # case: (changes to the lesson, its number after, True when it is in the other course after)
    'title and number': ({'title': 'La scorta', 'number': 5}, 5, False), 'course and number': ({'number': 1}, 1, True),
    'only the course': ({}, 2, True), 'date': ({'date': '2026-10-05T08:30:00+00:00'}, 2, False),
}


def while_transcribing(student, monkeypatch, gesture):
    hear = student.voice.transcribe
    def transcribe(*args, **options):
        heard = hear(*args, **options)
        gesture()
        return heard
    monkeypatch.setattr(student.voice, 'transcribe', transcribe)


@also('collection', True, False, ids=lambda collection: 'a chosen collection' if collection else 'no collection')
@rows('changes,number,moved', DURING, 'title and number', 'course and number', 'date')
def test_a_lesson_edited_during_its_transcription_gets_its_text(student, monkeypatch, collection, changes, number, moved):
    if collection:
        student.call('library.folder', path=str(student.root / 'Raccolta'))
    course, other = student.course(), student.course('Diritto privato')
    recording = student.import_audio(student.audio('Lezione.wav', 4), course, 2)
    after, replies = other if moved else course, []
    while_transcribing(student, monkeypatch, lambda: replies.append(student.edit_lesson(student.lesson(course, 2)['id'], course=after, **changes)))
    assert not student.transcribe(recording).error and [reply.error for reply in replies] == ['']
    assert [row['transcription_status'] for row in student.library()['recordings']] == ['COMPLETED']
    text, = student.library()['transcripts']
    assert text['lecture_id'] == f'{after}-L{number:02d}' and not student.lesson(after, number)['revision_required']
    assert 'VOICE4' in section(student.notes(after, number).word, f'{after}-L{number:02d}') and student.voice.calls == 1


def test_only_moving_the_audio_waits_and_says_why(student, monkeypatch):
    course = student.course()
    recording = student.import_audio(student.audio('Lezione.wav', 4), course, 2)
    said = []
    while_transcribing(student, monkeypatch, lambda: said.extend([
        student.call('library.editLesson', edit={'action': 'move-audio', 'recording': recording, 'target': None}).error,
        student.call('library.excludeAudio', recordingId=recording).error]))
    assert not student.transcribe(recording).error
    assert len(said) == 2 and all(plain(row) and 'aspetta che finisca' in row and 'Titolo, corso e numero' in row for row in said)


@pytest.mark.parametrize('field,value', [('timezone', 'Roma'), ('timezone', '../Rome'), ('timezone', 5), ('date', 'domani'), ('date', '2026-12-01'),
                                         ('end', 'più tardi'), ('title', ''), ('title', 5), ('number', 0), ('number', 'tre'), ('course', 'NESSUNO')])
def test_a_wrong_field_is_explained_and_changes_nothing(student, field, value):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=2)
    before = student.lesson(course, 2)
    assert plain(student.edit_lesson(before['id'], **{field: value}).error)
    assert student.lesson(course, 2) == before


# --- Slides that say nothing, or that two lessons share ------------------------------------------

def pictures(folder):
    """A slide with words, one with only a picture and an empty one."""
    from io import BytesIO
    from PIL import Image
    from pptx import Presentation
    deck, image = Presentation(), BytesIO()
    first = deck.slides.add_slide(deck.slide_layouts[1])
    first.shapes.title.text, first.placeholders[1].text = 'Scorta di sicurezza', 'SLIDEONE'
    Image.new('RGB', (60, 40), 'red').save(image, 'PNG')
    deck.slides.add_slide(deck.slide_layouts[6]).shapes.add_picture(image, 0, 0, 4000000)
    deck.slides.add_slide(deck.slide_layouts[6])
    deck.save(folder / 'Lezione 3.pptx')


def with_blank_page(folder):
    path = folder / 'Lezione 3.pdf'
    write_pdf(path, 'La scorta di sicurezza SLIDEONE', 'QQQQ', 'Il lotto economico SLIDETWO')
    path.write_bytes(path.read_bytes().replace(b'(QQQQ) Tj', b'(    ) Tj'))


@pytest.mark.parametrize('write,unseen', [(pictures, True), (with_blank_page, False)], ids=['a picture and an empty slide', 'an empty page'])
def test_a_slide_without_words_never_stops_the_lesson(student, monkeypatch, write, unseen):
    from mynotes import extraction
    def no_office(*_): raise extraction.ExtractionError('LibreOffice is not installed')
    monkeypatch.setattr(extraction, '_render_pptx_as_pdf', no_office)
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    write(student.folder(course, 'materials'))
    done = student.notes(course, 3)
    text = section(done.word, f'{course}-L03')
    assert done.code == 0 and 'TEXTONE' in text and 'SLIDEONE' in text
    said = [row['reason'] for row in done.data['warnings'] if row['code'] == 'slide_not_seen']
    assert len(said) == unseen and all(plain(row) and 'Lezione 3.pptx p. 2' in row and 'LibreOffice' in row for row in said)


def test_two_lessons_with_the_same_slides_are_both_written(student):
    course = two_texts(student)
    folder = student.folder(course, 'materials')
    deck(ONE)(folder)
    student.notes(course, 3)
    shutil.copy(folder / 'Lezione 3.pptx', folder / 'Lezione 4.pptx')
    with sqlite3.connect(student.workspace.database_path) as db:  # Lesson 3 was prepared again and not written since.
        db.execute("UPDATE candidate_runs SET status='CANDIDATE_READY'")
    done = student.notes(course, 4)
    assert done.code == 0 and 'TEXT4X' in section(done.word, f'{course}-L04')
    said, = [row['reason'] for row in done.data['warnings'] if row['code'] == 'earlier_lesson_unread']
    assert plain(said) and 'lezione 3' in said and f'{course}-L03' not in said


def test_writing_again_on_request_reads_the_files_of_today(student):
    course = student.course()
    student.process(course, 3, transcript=student.text('Testo.txt', 'TEXTONE'))
    slides()(student, course)
    assert {'SLIDEONE', 'TEXTONE'} <= set(section(student.notes(course, 3, regenerate=True).word, f'{course}-L03').split())


def test_a_lesson_that_was_not_asked_is_never_written_again(student):
    course = student.course()
    for number in (3, 4):
        student.call('library.importTranscript', path=str(student.text(f'Testo {number}.txt', f'TEXT{"ONE" if number == 3 else "TWO"}')), course=course, lesson=number)
    student.notes(course, 3)
    slides()(student, course)
    student.notes(course, 4)
    assert [request.batch_context['lessons'] for request in student.writer.requests] == [[f'{course}-L03'], [f'{course}-L04']]


def test_a_correction_to_what_was_heard_in_one_step_is_not_a_second_source(student):
    course, audio = student.course(), student.audio('Lezione.wav', 4)
    student.process(course, 3, audio=audio)
    student.transcribe(student.import_audio(audio, course, 3))
    assert student.notes(course, 3).data['already_in_word'] == [f'{course}-L03'] and len(student.writer.requests) == 1
    corrected(student, course)
    assert 'TEXTNEW' in section(student.notes(course, 3).word, f'{course}-L03')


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


@also('by_name_only', True, False, ids=lambda by_name: 'name only' if by_name else 'first setup')
@pytest.mark.parametrize('sent,lesson,notes,engine', LANGUAGES.values(), ids=LANGUAGES)
def test_a_new_course_has_the_languages_the_student_chose(student, sent, lesson, notes, engine, by_name_only):
    reply = student.call('course.add', name='Gestione operativa', deferContext=by_name_only, **sent)
    course = reply.data['course']
    assert course['languages'] == {'lesson': lesson, 'notes': notes}
    recording = student.import_audio(student.audio('Lezione.wav', 4), course['code'], 1)
    student.transcribe(recording)
    assert student.voice.languages == [engine]
    student.call('course.add', name='Gestione operativa', deferContext=True, lessonLanguage='fr', notesLanguage='fr')
    saved, = student.workspace.configuration_store().load()['courses']
    assert saved['languages'] == course['languages']


def test_without_any_language_the_defaults_stay_as_they_were(student):
    by_name = student.call('course.add', name='First', deferContext=True).data['course']
    first_setup = student.call('course.add', name='Second').data['course']
    assert by_name['languages'] == first_setup['languages'] == {'lesson': 'en', 'notes': 'en'}
    assert (by_name['transcription']['language'], first_setup['transcription']['language']) == ('auto', 'en')


# --- Files that this computer does not let anybody open ----------------------------------------------

def locked_file(monkeypatch, path):
    if os.name == 'nt': pytest.skip('Windows has no such permission')
    path.chmod(0)
    return lambda: path.chmod(0o600)


def in_the_cloud(monkeypatch, path):
    """Not downloaded, and no connection: the file has a name and a size, and reading it fails."""
    import errno
    real = Path.open
    def opened(self, *args, **options):
        if self == path: raise OSError(errno.ETIMEDOUT, 'Operation timed out', str(self))
        return real(self, *args, **options)
    monkeypatch.setattr(Path, 'open', opened)
    return lambda: monkeypatch.setattr(Path, 'open', real)


@pytest.mark.parametrize('shut', [locked_file, in_the_cloud])
@pytest.mark.parametrize('role,word', [('materials', 'SLIDEONE'), ('personal_notes', 'MINEONE')])
def test_a_file_that_does_not_open_never_stops_the_notes(student, monkeypatch, shut, role, word):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    path = student.text('Lezione 3.txt', word, student.folder(course, role))
    reopen = shut(monkeypatch, path)
    for _ in range(2):  # And it is not paid again while nothing changed.
        done = student.notes(course, 3)
        warning, = [row for row in done.data['warnings'] if row['code'] == 'file_unreadable']
        assert done.code == 0 and 'TEXTONE' in section(done.word, f'{course}-L03') and len(student.writer.requests) == 1
        assert plain(warning['reason']) and '«Lezione 3.txt»' in warning['reason'] and 'cloud' in warning['reason']
        assert (warning['names'], warning['why']) == (['Lezione 3.txt'], 'closed')
        assert not student.call('notes.plan', course=course, lessons='3').data['rewritten']
    reopen()
    assert student.call('notes.plan', course=course, lessons='3').data['rewritten'][0]['code'] == 'sources_changed'
    done = student.notes(course, 3)
    assert word in section(done.word, f'{course}-L03') and 'file_unreadable' not in done.points


@pytest.mark.parametrize('kind', ['a folder that does not open', 'a name that is only in iCloud'])
def test_slides_that_cannot_be_seen_are_said(student, kind):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    folder = student.folder(course, 'materials')
    if 'iCloud' in kind:
        (folder / '.Lezione 3.pdf.icloud').write_bytes(b'bplist00')
        (folder / '.Lezione 8.pdf.icloud').write_bytes(b'bplist00')
    elif os.name == 'nt':
        pytest.skip('Windows has no such permission')
    else:
        folder.chmod(0)
    try:
        done = student.notes(course, 3)
    finally:
        folder.chmod(0o700)
    warning, = [row for row in done.data['warnings'] if row['code'] == 'file_missing']
    assert done.code == 0 and 'TEXTONE' in section(done.word, f'{course}-L03')
    assert plain(warning['reason']) and 'cloud' in warning['reason'] and 'Lezione 8' not in warning['reason']
    assert ('«Lezione 3.pdf»' if 'iCloud' in kind else f'«{folder.name}»') in warning['reason']
    assert warning['names'] == ['Lezione 3.pdf' if 'iCloud' in kind else folder.name]


def test_an_audio_taken_out_of_a_lesson_has_its_own_name(student):
    course = student.course()
    student.import_audio(student.audio('Parte uno.wav', 4), course, 3)
    second = student.import_audio(student.audio('Parte due.wav', 5), course, 3)
    assert not student.call('library.editLesson', edit={'action': 'move-audio', 'recording': second, 'target': None}).error
    alone, = [row for row in student.library()['lessons'] if not row['hidden'] and row['recording_ids'] == [second]]
    assert alone['title'] == 'Parte due' and alone['course'] is None


def test_leaving_out_all_the_audio_but_one_is_a_choice(student):
    course = student.course()
    first = student.import_audio(student.audio('Parte uno.wav', 4), course, 3)
    second = student.import_audio(student.audio('Parte due.wav', 5), course, 3)
    assert not student.call('library.excludeAudio', recordingId=second).error
    kept, = [row for row in student.library()['recordings'] if row['id'] == first]
    assert kept['source_selected'] and not kept['source_selection_required']


@pytest.mark.parametrize('how', ['join', 'replace'])
def test_the_text_shown_for_a_lesson_is_the_one_of_its_notes(student, how):
    course = student.course()
    for number, word in ((1, 'TEXTONE'), (2, 'TEXTTWO')):
        student.call('library.importTranscript', path=str(student.text(f'Parte {number}.txt', word)), course=course, lesson=3, **({how: True} if number == 2 else {}))
    shown, written = student.call('library.transcript', lectureId=f'{course}-L03').data['text'], section(student.notes(course, 3).word, f'{course}-L03')
    for text in (shown, written):
        assert 'TEXTTWO' in text and ('TEXTONE' in text) == (how == 'join')


# --- Asking for something that is not there ------------------------------------------------------------

GONE = {
    'transcription.run': {'recordingId': 'xx'}, 'transcription.status': {'recordingId': 'xx'}, 'library.transcript': {'recordingId': 'xx'},
    'library.preferAudio': {'recordingId': 'xx'}, 'library.excludeAudio': {'recordingId': 'xx'}, 'library.restoreAudio': {'recordingId': 'xx'},
    'library.prepareTrash': {'recordingId': 'xx'}, 'library.finish': {'recordingId': 'xx'}, 'library.rename': {'recordingId': 'xx', 'title': 'a'},
    'library.associateAudio': {'recordingId': 'xx', 'course': 'GESTIONEOPER', 'lesson': 3}, 'library.associate': {'recordingId': 'xx', 'course': 'GESTIONEOPER', 'lesson': 3},
    'library.download': {'recordingId': 'xx'}, 'queue.enqueue': {'recordingId': 'xx'}, 'queue.job': {'action': 'retry', 'jobId': 'xx'},
    'library.renameTranscript': {'transcript': 'xx', 'name': 'a'}, 'library.courseProfile': {'course': 'BOH'},
    'library.editLesson': {'edit': {'action': 'update', 'id': 'xx', 'patch': {'number': 3}}},
}


@pytest.mark.parametrize('method', GONE)
def test_what_is_gone_is_said_with_what_to_do(student, method):
    student.course()
    reply = student.call(method, **GONE[method])
    assert reply.code == 2 and plain(reply.message) and re.search(r'aggiorna|aggiungi', reply.message), reply.message


def test_notes_without_a_lesson_say_what_to_choose(student):
    course = student.course()
    for method in ('notes.run', 'notes.plan'):
        reply = student.call(method, course=course)
        assert reply.code == 2 and 'Scegli almeno una lezione' in reply.message


def test_a_lesson_with_only_slides_says_what_to_add(student):
    course = student.course()
    student.slides('Lezione 3.pptx', 'SLIDEONE', student.folder(course, 'materials'))
    for reply in (student.notes(course, 3), student.process(course, 3), student.call('transcription.run', lectureId=f'{course}-L03')):
        assert reply.code == 2 and plain(reply.message) and re.search(r'aggiungi', reply.message) and 'testo che hai già' in reply.message


def test_an_audio_of_another_kind_says_which_ones_are_read(student):
    course, path = student.course(), student.downloads / 'Vocale.dss'
    path.write_bytes(b'dss')
    reply = student.call('library.importAudio', items=[{'path': str(path), 'course': course, 'lesson': 3}])
    assert reply.code == 2 and plain(reply.message) and '«Vocale.dss»' in reply.message and 'M4A' in reply.message


def test_an_audio_that_is_already_in_another_lesson_says_where(student):
    course = student.course()
    first = student.audio('Uno.wav', 4)
    student.import_audio(first, course, 1)
    copy = student.downloads / 'Due.wav'
    copy.write_bytes(first.read_bytes())
    reply = student.call('library.importAudio', items=[{'path': str(copy), 'course': course, 'lesson': 2}])
    assert reply.data['imported'][0]['duplicate'] and plain(reply.message) and f'lezione 1 di {course}' in reply.message and 'spostalo' in reply.message
    same = student.call('library.importAudio', items=[{'path': str(copy), 'course': course, 'lesson': 1}])
    assert 'spostalo' not in same.message


def test_a_collection_on_a_disk_that_is_away_names_the_disk(student):
    reply = student.call('library.folder', path='/Volumes/DiscoAssente/Raccolta')
    assert reply.code == 2 and plain(reply.message) and 'Il disco «DiscoAssente» non è collegato' in reply.message


def test_a_transcription_that_waits_is_not_called_active(student):
    recording = student.import_audio(student.audio('Uno.wav', 4), student.course(), 1)
    student.call('queue.enqueue', recordingId=recording)
    job, = student.call('queue.status').data['jobs']
    reply = student.call('queue.job', action='retry', jobId=job['id'])
    assert reply.code == 2 and 'già in coda' in reply.message


def test_a_transcription_cut_by_a_computer_that_went_off_can_be_made_again(student):
    course = student.course()
    recording = student.import_audio(student.audio('Lezione.wav', 4), course, 3)
    student.transcribe(recording)
    item, = student.library()['recordings']
    Path(item['transcript_json']).write_text('{"status": "COMPL')
    assert student.transcribe(recording).status == 'COMPLETED' and json.loads(Path(item['transcript_json']).read_text())['segments']
    assert 'VOICE4' in section(student.notes(course, 3).word, f'{course}-L03')


def test_a_lesson_over_99_is_refused_before_its_audio_is_heard(student):
    course = student.course()
    for source in ({'audio': student.audio('Lezione.wav', 4)}, {'transcript': student.text('Testo.txt', 'TEXTONE')}, {}):
        reply = student.process(course, 100, **source)
        assert reply.code == 2 and plain(reply.message) and 'da 1 a 99' in reply.message
    assert student.voice.calls == 0 and student.notes(course, 100).message == reply.message


@pytest.mark.parametrize('place, name, seen', [('', 'Lezione 4.srt', True), ('', 'Slide 4.pdf', False), ('Trascrizioni/GESTIONEOPER', 'Lezione 4.srt', True),
    ('Trascrizioni/GESTIONEOPER', 'Lezione 4.docx', True), ('Trascrizioni/GESTIONEOPER', 'Lezione 4.pdf', True), ('Trascrizioni/GESTIONEOPER', '.nascosto.md', False)])
def test_a_text_put_by_hand_that_is_no_txt_is_named(student, place, name, seen):
    """Only an import reads it. In the chosen folder itself a PDF can be anything of the student."""
    folder = student.root / 'Raccolta'
    student.call('library.folder', path=str(folder)); student.course()
    path = folder / place / name
    path.parent.mkdir(parents=True, exist_ok=True); path.write_text(CAPTIONS)
    said = student.call('library.verify')
    assert said.data['not_read'] == ([name] if seen else []) and (f'«{name}» non è un TXT: per usarlo aggiungilo con Importa.' in said.message) == seen


def test_a_new_audio_for_a_lesson_with_a_text_says_what_comes_next(student):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    add = lambda name, lesson: student.call('library.importAudio', items=[{'path': str(student.audio(name, 8 + lesson)), 'course': course, 'lesson': lesson}]).message
    assert add('Nuovo.wav', 3).endswith('La lezione 3 ha già un testo: trascrivi il nuovo audio, poi scegli quale testo usare o uniscili.')
    assert add('Altro.wav', 4) == '1 audio riconosciuto nella raccolta.'


def test_the_old_number_of_a_lesson_says_where_it_went(student):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Testo.txt', 'TEXTONE')), course=course, lesson=3)
    student.notes(course, 3)
    student.edit_lesson(student.lesson(course, 3)['id'], number=7)
    said = student.process(course, 3)
    assert 'ora è la 7' in (said.error or said.message)
