"""An answer that covers only the beginning of the lesson never takes the place of the whole one, and the student is told."""
import json
from pathlib import Path

from docx import Document
import pytest

from mynotes.batch_recovery import batch_status
from mynotes.whole_lesson import missing
from test_stops_and_resumes import DONE, delete_section, desk  # noqa: F401  (desk is a fixture)


def notes(topics=5, sections=5, qa=2, recap=1, cited=100):
    blocks = [{'kind': 'overview', 'items': [f'Topic {n}' for n in range(topics)]}] if topics else []
    for n in range(sections):
        blocks += [{'kind': 'heading', 'level': 3, 'text': f'Section {n}'}, {'kind': 'paragraph', 'text': 'Text.', 'evidence_ids': [f'T{cited * (n + 1) // sections:03d}']}]
    return {'blocks': blocks + [{'kind': 'qa', 'question': 'Q?', 'answer': 'A.'}] * qa + [{'kind': 'recap', 'text': 'Recap.'}] * recap}


HOUR = [{'id': f'T{n:03d}', 'text': 'word ' * 10, 'start_seconds': n * 36 - 36, 'end_seconds': n * 36} for n in range(1, 101)]
UNTIMED = [{**row, 'start_seconds': None, 'end_seconds': None} for row in HOUR]
ONE_TEXT = [{'id': 'T001', 'text': 'word ' * 9000}]  # A transcript imported as one text: its citations say nothing.

# the notes, the passages, what the student reads (None: whole)
LESSONS = {
    'the real case: ten topics, one written': (notes(10, 1, 0, 0), ONE_TEXT, 'dei 10 argomenti elencati all’inizio uno solo è svolto («Section 0») e mancano le domande di ripasso e il riepilogo.'),
    'stops after six minutes': (notes(10, 2, 0, 0, 10), HOUR, 'si fermano al minuto 6 di 60, dei 10 argomenti elencati all’inizio solo 2 sono svolti (l’ultimo è «Section 1») e mancano le domande di ripasso e il riepilogo.'),
    'the same without times': (notes(4, 4, 0, 0, 10), UNTIMED, 'usano solo la prima parte della trascrizione, circa il 10% e mancano le domande di ripasso e il riepilogo.'),
    'one word': ({'blocks': [{'kind': 'paragraph', 'text': 'Notes', 'evidence_ids': ['T001']}]}, ONE_TEXT, 'non hanno né argomenti né sezioni e mancano le domande di ripasso e il riepilogo.'),
    'it had listed everything and closes with a recap': (notes(10, 2, 1, 1, 10), HOUR, 'si fermano al minuto 6 di 60 e dei 10 argomenti elencati all’inizio solo 2 sono svolti (l’ultimo è «Section 1»).'),
    'whole': (notes(), HOUR, None),
    'short and whole': (notes(3, 2, 1, 1), ONE_TEXT, None),
    'the last part of the hour was not a lesson': (notes(6, 6, 5, 1, 50), HOUR, None),
    'the agent forgot the questions and the recap': (notes(6, 6, 0, 0), HOUR, None),
    'two topics in each section': (notes(6, 3), HOUR, None),
    'broad topics, many sections': (notes(3, 9), HOUR, None),
}


@pytest.mark.parametrize('written,evidence,says', LESSONS.values(), ids=LESSONS)
def test_a_part_of_a_lesson_is_recognised_and_a_short_lesson_is_not_one(written, evidence, says):
    said = missing(written, evidence, 'OPS-L01', {'recap': True})
    assert said == (says and 'Questi appunti sono incompleti: ' + says)


def lesson_word(result, lecture='OPS-L01'):
    path = next(row['path'] for row in result['delivery']['files'] if row['kind'] == 'standalone' and row['lecture_id'] == lecture)
    return '\n'.join(p.text for p in Document(path).paragraphs)


def test_a_part_never_replaces_the_whole_lesson(desk):
    word = Path(desk.notes([1])['publication']['output'])
    document = Document(word); document.paragraphs[0].insert_paragraph_before('My own remark.'); document.save(word)
    before = word.read_bytes()
    desk.does('one topic', 'write')
    got = desk.notes([1], regenerate=True)
    stop = got['stop']
    assert (got['status'], stop['code'], stop['next'], stop['cost']) == ('INCOMPLETE_ANSWER', 'lesson_incomplete', 'regenerate', 'one_request')
    assert 'dei 10 argomenti' in stop['message'] and 'resta la versione di prima' in stop['message'] and 'costa una richiesta' in stop['message']
    assert batch_status(desk.ws, got['batch_id'])['stop'] == stop
    assert word.read_bytes() == before and desk.calls() == 1 and 'Topic 7' in lesson_word(got)
    # Nothing is asked again by itself, whatever the app does next, and the lesson still counts as written.
    assert desk.notes(resume=got['batch_id'])['stop']['message'] == stop['message']
    plan = desk.notes([1], plan_only=True)
    assert plan['already_in_word'] == ['OPS-L01'] and 'incomplete' not in plan
    same = desk.notes([1])
    assert same['status'] in DONE and desk.calls() == 1 and 'My own remark.' in desk.word(same) and 'Topic 7' not in desk.word(same)
    delete_section(desk)  # The student takes the old one out of the Word: the part can go in, for free.
    assert desk.notes(resume=got['batch_id'])['status'] in DONE and 'Topic 7' in '\n'.join(p.text for p in Document(word).paragraphs) and desk.calls() == 1
    again = desk.notes([1], regenerate=True)
    assert again['status'] in DONE and desk.calls() == 2 and 'Topic 7' not in desk.word(again)


def test_with_nothing_better_the_part_is_delivered_and_said(desk):
    desk.does('one topic', 'write')
    got = desk.notes([1])
    row, = got['incomplete']
    assert got['status'] == 'COMPLETED_WITH_WARNINGS' and 'Topic 7' in desk.word(got) and 'kept' not in row
    assert [w['reason'] for w in got['warnings'] if w['code'] == 'lesson_incomplete'] == [row['reason']]
    assert not {'questions_missing', 'recap_missing'} & {w['code'] for w in got['warnings']}  # Said once, in that sentence.
    plan = desk.notes([1], plan_only=True)  # The app offers to ask again, and says what it costs.
    assert plan['already_in_word'] == ['OPS-L01'] and plan['incomplete'] == [row] and (row['next'], row['cost']) == ('regenerate', 'one_request')
    assert desk.notes([1])['incomplete'] == [row] and desk.calls() == 1
    whole = desk.notes([1], regenerate=True)
    assert whole['status'] in DONE and 'incomplete' not in whole and 'Topic 7' not in desk.word(whole) and desk.calls() == 2


def test_the_other_lessons_of_the_same_answer_are_updated(desk):
    desk.notes([1, 2])
    desk.does('one topic of the first')
    got = desk.notes([1, 2], regenerate=True, instructions='Again.')
    text = desk.word({'publication': {'output': got['publication'].get('output') or got['publication']['target']}})
    assert 'Topic 7' not in text and 'Again. The professor explains how OPS-L02' in text and 'Again. The professor explains how OPS-L01' not in text
    row, = got['incomplete']
    assert row['lecture_id'] == 'OPS-L01' and row['kept'] and 'resta la versione di prima' in row['reason'], got['status']
    assert [w['code'] for w in got['warnings'] if w['lecture_id'] == 'OPS-L01'] == ['lesson_incomplete']
    assert desk.notes([1, 2], plan_only=True)['already_in_word'] == ['OPS-L01', 'OPS-L02'] and desk.calls() == 1
