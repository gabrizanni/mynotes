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
        blocks += [{'kind': 'heading', 'level': 3, 'text': f'Topic {n}'}, {'kind': 'paragraph', 'text': 'Text.', 'evidence_ids': [f'T{cited * (n + 1) // sections:03d}']}]
    return {'blocks': blocks + [{'kind': 'qa', 'question': 'Q?', 'answer': 'A.'}] * qa + [{'kind': 'recap', 'text': 'Recap.'}] * recap}


HOUR = [{'id': f'T{n:03d}', 'text': 'word ' * 10, 'start_seconds': n * 36 - 36, 'end_seconds': n * 36} for n in range(1, 101)]
UNTIMED = [{**row, 'start_seconds': None, 'end_seconds': None} for row in HOUR]
ONE_TEXT = [{'id': 'T001', 'text': 'word ' * 9000}]  # A transcript imported as one text: its citations say nothing.
END = 'le domande di ripasso e il riepilogo.'

# the notes, the passages, is there a recap in the style, what the student reads (None: whole)
LESSONS = {
    'stops after six minutes': (notes(10, 2, 0, 0, 10), HOUR, True, 'arrivano al minuto 6 di 60 e si interrompono alla sezione «Topic 1»; mancano le sezioni su «Topic 2», «Topic 3», «Topic 4», altri 5 argomenti, ' + END),
    'the same without times': (notes(4, 2, 0, 0, 10), UNTIMED, True, 'usano solo la prima parte della trascrizione, circa il 10% e si interrompono alla sezione «Topic 1»; mancano le sezioni su «Topic 2», «Topic 3», ' + END),
    'one word': ({'blocks': [{'kind': 'paragraph', 'text': 'Notes', 'evidence_ids': ['T001']}]}, ONE_TEXT, True, 'mancano ' + END),
    'every topic, and it stops before the questions': (notes(6, 6, 0, 0), HOUR, True, 'si interrompono alla sezione «Topic 5»; mancano ' + END),
    'two topics of ten, then the recap': (notes(10, 2, 0, 1, 10), HOUR, True, 'arrivano al minuto 6 di 60 e si interrompono alla sezione «Topic 1»; mancano le sezioni su «Topic 2», «Topic 3», «Topic 4», altri 5 argomenti e le domande di ripasso.'),
    'no recap in the style, two topics of ten': (notes(10, 2, 0, 0), ONE_TEXT, False, 'si interrompono alla sezione «Topic 1»; mancano le sezioni su «Topic 2», «Topic 3», «Topic 4», altri 5 argomenti e le domande di ripasso.'),
    'no recap in the style, and no questions': (notes(6, 6, 0, 0), HOUR, False, None),
    'whole': (notes(), HOUR, True, None),
    'short and whole': (notes(3, 2, 1, 1), ONE_TEXT, True, None),
    'the last part of the hour was not a lesson': (notes(6, 6, 5, 1, 50), HOUR, True, None),
    'only the questions are missing': (notes(6, 6, 0, 1), HOUR, True, None),
    'only the recap is missing': (notes(6, 6, 3, 0), HOUR, True, None),
    'two topics in each section': (notes(6, 3), HOUR, True, None),
    'broad topics, many sections': (notes(3, 9), HOUR, True, None),
}


@pytest.mark.parametrize('written,evidence,recap,says', LESSONS.values(), ids=LESSONS)
def test_a_part_of_a_lesson_is_recognised_and_a_short_lesson_is_not_one(written, evidence, recap, says):
    said = missing(written, evidence, 'OPS-L01', {'recap': recap})
    assert said == (says and 'Questi appunti sono incompleti: ' + says)


# how many blocks arrived of a lesson of 47, how many topics have a section with something in it, and whether the titles are the same words as the list
CUTS = [(4, 1), (8, 2), (14, 3), (20, 5), (30, 7), (40, 10), (47, None)]


@pytest.mark.parametrize('same_words', [True, False], ids=['titles as in the list', 'other titles'])
@pytest.mark.parametrize('blocks,topics', CUTS, ids=[f'{row[0]} blocks' for row in CUTS])
def test_a_lesson_cut_anywhere_before_its_questions_is_recognised(blocks, topics, same_words):
    whole = [{'kind': 'overview', 'items': [f'Topic {n}' for n in range(10)]}]
    for n in range(10):
        whole += [{'kind': 'heading', 'level': 3, 'text': f'Topic {n}' if same_words else f'About {n}'}] + [{'kind': 'paragraph', 'text': 'Text.', 'evidence_ids': ['T001']}] * 3
    whole = whole[:41] + [{'kind': 'qa', 'question': 'Q?', 'answer': 'A.'}] * 5 + [{'kind': 'recap', 'text': 'Recap.'}]
    said = missing({'blocks': whole[:blocks]}, ONE_TEXT, 'OPS-L01', {'recap': True})
    if topics is None:
        assert len(whole) == 47 and said is None
        return
    assert f'alla sezione «{"Topic" if same_words else "About"} {topics - 1}»' in said and said.endswith('le domande di ripasso e il riepilogo.')
    # A topic is called missing by name only when the titles prove it.
    assert (f'«Topic {topics}»' in said) == (same_words and topics < 10)
    assert ('più di metà dei 10 argomenti' in said) == (not same_words and topics < 5)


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
    assert 'mancano ' in stop['message'] and 'resta la versione di prima' in stop['message'] and 'serve un’altra richiesta all’assistente AI' in stop['message']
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


def test_a_spoiled_file_of_the_notes_does_not_stop_the_job_of_the_part(desk):
    word = Path(desk.notes([1])['publication']['output']); before = word.read_bytes()
    desk.does('one topic', 'write')
    got = desk.notes([1], regenerate=True)
    path = desk.ws.runs_dir / 'OPS-L01/lecture_notes.candidate.json'
    path.write_bytes(path.read_bytes()[:200])
    assert desk.notes(resume=got['batch_id'])['status'] in {*DONE, 'INCOMPLETE_ANSWER'}
    assert word.read_bytes() == before and desk.calls() == 1


@pytest.mark.parametrize('content', [None, b'{"notes": {}}'])
def test_a_part_is_made_again_from_its_answer_when_the_notes_kept_aside_are_lost(desk, content):
    word = Path(desk.notes([1])['publication']['output']); before = word.read_bytes()
    desk.does('one topic', 'write')
    got = desk.notes([1], regenerate=True)
    kept, = desk.ws.runs_dir.glob('_batches/*/*/previous-candidates/*.json')
    kept.unlink() if content is None else kept.write_bytes(content)
    assert desk.notes(resume=got['batch_id'])['stop']['code'] == 'lesson_incomplete' and word.read_bytes() == before
    delete_section(desk)
    assert desk.notes(resume=got['batch_id'])['status'] in DONE and 'Topic 7' in '\n'.join(p.text for p in Document(word).paragraphs) and desk.calls() == 1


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
