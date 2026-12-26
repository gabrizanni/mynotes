"""One lecture in two lessons is said before it is paid for twice; two lectures of one course never are."""
import random

import pytest

from student_helpers import Student

WORDS = [f'{a}{b}' for a in ('ma', 'te', 'lo', 'ri', 'sco', 'pre', 'du', 'gi') for b in ('nto', 'rica', 'le', 'sso', 'mina', 'vero', 'pane', 'zio')]


def lecture(seed, count=900):
    return [random.Random(f'{seed}{at // 7}').choice(WORDS) + ('' if at % 7 else '.') + str(at % 11) for at in range(count)]


def again(words, wrong=.03):
    """The same audio heard by another program: times, speakers, capitals and some words are different."""
    chance = random.Random(4)
    heard = [word if chance.random() > wrong else 'xyz' for word in words]
    return ' '.join(f'[00:{at // 60:02d}:{at % 60:02d}–00:59:59] UNKNOWN: {word.capitalize()}' if at % 12 == 0 else word for at, word in enumerate(heard))


@pytest.fixture
def student(tmp_path, monkeypatch):
    student = Student(tmp_path, monkeypatch)
    assert student.course() == 'GESTIONEOPER'
    return student


def given(student, **lessons):
    for name, text in lessons.items():
        reply = student.call('library.importTranscript', path=str(student.text(f'{name}.txt', text)), course='GESTIONEOPER', lesson=int(name[1:]))
        assert reply.code == 0, reply.error


def said(student, lessons):
    rows = student.call('notes.plan', course='GESTIONEOPER', lessons=lessons).data['warnings']
    return [(row['lecture_id'][-2:], row['same_as'][-2:], row['reason']) for row in rows if row['code'] == 'same_lecture']


def test_the_second_transcript_of_one_lecture_is_said_before_paying(student):
    first = lecture('one')
    given(student, L1='TEXT1 ' + ' '.join(first), L2='TEXT2 ' + again(first), L3='TEXT3 ' + ' '.join(lecture('two')))
    [(lesson, other, reason)] = said(student, '1-3')
    assert (lesson, other) == ('02', '01') and 'lezioni 1 e 2' in reason and 'testo della 2' in reason
    assert said(student, '1') == [] and said(student, '3') == []  # The first of the two is right, as far as anyone knows.
    assert student.writer.requests == []


def test_a_first_lesson_asked_after_its_double_is_said_too(student):
    first = lecture('one')
    given(student, L1='TEXT1 ' + ' '.join(first), L2='TEXT2 ' + again(first))
    assert student.notes('GESTIONEOPER', 2).code == 0
    [(lesson, other, _)] = said(student, '1')
    assert (lesson, other) == ('01', '02')
    assert student.notes('GESTIONEOPER', 1).code == 0 and len(student.writer.requests) == 2  # Said, never forbidden.


def test_short_texts_and_the_same_greeting_say_nothing(student):
    hello = ' '.join(lecture('hello', 40))
    given(student, L1='TEXT1 ' + hello, L2='TEXT2 ' + hello + ' altro', L3=f'TEXT3 {hello} ' + ' '.join(lecture('a')), L4=f'TEXT4 {hello} ' + ' '.join(lecture('b')))
    assert said(student, '1-4') == []
