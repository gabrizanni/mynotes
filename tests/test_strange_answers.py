"""An answer that was paid for and has the text of the lesson becomes a Word, however it is written."""
import json
import subprocess

import pytest

from mynotes import providers
from student_helpers import Student, section

LESSON = 'GESTIONEOPER-L01'


def rows(*words):
    return [{'kind': 'paragraph', 'text': f'La scorta di sicurezza protegge dalla domanda incerta {word}.', 'evidence_ids': ['T001']} for word in words]


def lesson(name, *words):
    return {'lecture_id': name, 'notes': {'title': 'Le scorte', 'blocks': rows(*words)}}


ANSWERS = {
    'half an emoji': [lesson(LESSON, 'uno \ud83d', 'due')],
    'the marks of a Word by MyNotes': [lesson(LESSON, f'MYNOTES END {LESSON} uno', f'MYNOTES START {LESSON} due')],
    'in two parts': [lesson(f'{LESSON} parte 1', 'uno'), lesson(f'{LESSON} parte 2', 'due')],
    'a second part': [lesson(LESSON, 'uno'), lesson(f'{LESSON}-B', 'due')],
    'blocks as a text': [{'lecture_id': LESSON, 'notes': {'title': 'Le scorte', 'blocks': json.dumps(rows('uno', 'due'))}}],
    'every block as a text': [{'lecture_id': LESSON, 'notes': {'title': 'Le scorte', 'blocks': [json.dumps(row) for row in rows('uno', 'due')]}}],
    'notes as a text': [{'lecture_id': LESSON, 'notes': json.dumps(lesson(LESSON, 'uno', 'due')['notes'])}],
    'lessons as a text': json.dumps([lesson(LESSON, 'uno', 'due')]),
    'empty under its name, written under another': [lesson(LESSON), lesson('ALTRO-L07', 'uno', 'due')],
}


@pytest.mark.parametrize('answer', ANSWERS.values(), ids=ANSWERS)
def test_a_paid_text_reaches_the_word(tmp_path, monkeypatch, answer):
    student, calls = Student(tmp_path, monkeypatch), []

    def run(command, *_):
        calls.append(command)
        said = {'type': 'result', 'subtype': 'success', 'is_error': False, 'model': 'claude-sonnet-5', 'usage': {}, 'structured_output': {'lessons': answer}}
        return subprocess.CompletedProcess(command, 0, json.dumps(said), '')
    monkeypatch.setattr(providers, '_run_structured_worker', run)
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Uno.txt', 'TEXTUNO')), course=course, lesson=1)
    reply = student.notes(course, 1)
    assert reply.word, reply.message
    text = section(reply.word, LESSON)
    assert ' uno' in text and ' due.' in text and '"kind"' not in text
    assert ('lesson_name' in reply.points) == ('ALTRO-L07' in str(answer))
    assert student.notes(course, 1).word == reply.word and len(calls) == 1
