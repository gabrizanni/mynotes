"""What the student says about a course and its notes reaches the writer once, with its weight. No provider is contacted."""
import json
import re

import pytest

from mynotes import providers, workflow
from mynotes.context import course_card, task_context
from mynotes.memory import NOBODY_WROTE, STUDENTS_WORDS, snapshot, students_words, update_memory, writing_configuration
from mynotes.notes_run import run_notes
from mynotes.providers import ProviderError, ProviderRequest, RequestedModel
from mynotes.review_points import collecting
from mynotes.writing_request import COURSE, parts
from test_autonomous_organization import prepared

# What a student writes or chooses in the app, and the only place of the request where it is.
WORDS = {
    'context': 'She skips the slides and works on real companies.', 'assessment': 'Written exam with two exercises.',
    'difficult_topics': ['Safety stock', 'Batch sizing'], 'preparation': 'Doing the exercises again alone.'}
KEYS = {'context': 'course_in_the_students_words', 'assessment': 'exam', 'difficult_topics': 'hard_topics', 'preparation': 'notes_are_for'}
CHOICES = [
    ({'writing_style': 'concise'}, 'Write concise study prose'), ({'writing_style': 'detailed'}, 'before an exam, in full detail.'),
    ({'list_density': 'prose_first'}, 'use bullets only where'), ({'list_density': 'list_first'}, 'Use bullets generously'),
    ({'image_policy': 'none'}, 'Do not include images.'), ({'image_policy': 'explanatory'}, 'Place every source figure'),
    ({'image_limit': 3}, 'At most 3 images per lesson'), ({'question_count': 2}, 'write 2 qa blocks'), ({'question_count': 1}, 'write one qa block'),
    ({'recap': False}, 'Do not add a recap block.'), ({'recap_language': 'it'}, 'written entirely in Italian'),
    ({'recap_language': 'same_as_notes'}, 'recap block written entirely in English')]


@pytest.fixture
def workspace(tmp_path):
    return prepared(tmp_path)


def saved(workspace, *, background='', instructions='', **course):
    """The request that a real job makes for the course as it is saved now."""
    def change(settings):
        settings['personal'].update(interface_language='it', background=background)
        settings['providers'].update(default='codex', configured={'codex': {'model': 'test-model', 'effort': 'medium'}})
        next(row for row in settings['courses'] if row['code'] == 'OPS').update(course)
        return settings
    workspace.configuration_store().update(change)
    asked = []

    class Stops:
        def generate(self, request):
            asked.append(request)
            raise ProviderError('Stopped by the test')
    run_notes(workspace, 'OPS', [1], provider='codex', provider_adapter=Stops(), instructions=instructions, regenerate=True)
    return asked[0]


def in_my_words(workspace, text):
    """As the app saves the free text beside the choices of style; an empty one forgets it."""
    revision = snapshot(workspace.configuration_store().load(), scope='course', area='notes', course='OPS')['revision']
    update_memory(workspace, scope='course', course='OPS', area='notes', expected_revision=revision, set_rules={'style-in-my-words': text})


def order(prompt):
    """The one sentence that says which rule wins."""
    [sentence] = re.findall(r'the first of these wins: (.*?)\. So the words', prompt)
    return sentence.split('; ')


@pytest.mark.parametrize('field', WORDS)
def test_each_thing_said_about_the_course_arrives_once_and_only_decides_the_emphasis(workspace, field):
    request = saved(workspace, **{field: WORDS[field]})
    prompt, key = providers._prompt(request), KEYS[field]
    assert parts(request)[0][key] == WORDS[field]
    for words in [WORDS[field]] if isinstance(WORDS[field], str) else WORDS[field]:
        assert prompt.count(words) == 1
    assert f'- {key}: {STUDENTS_WORDS[key]}' in prompt
    assert order(prompt) == ['the rules under SOURCES and the fields to return', 'every other rule above', key]
    assert f'{key} decides what gets more room, examples and questions, never what is left out.' in prompt


def test_who_the_student_is_arrives_once(workspace):
    prompt = providers._prompt(saved(workspace, background='Economics, third year, no statistics yet.'))
    assert prompt.count('no statistics yet') == 1 and order(prompt)[-1] == 'about_me'


def test_what_is_asked_for_one_lesson_comes_before_every_choice_of_style(workspace):
    in_my_words(workspace, 'Short sentences.')
    prompt = providers._prompt(saved(workspace, instructions='This time without questions.', **WORDS))
    assert prompt.count('This time without questions.') == prompt.count('Short sentences.') == 1
    assert order(prompt) == ['the rules under SOURCES and the fields to return', 'this_lesson', 'how_i_want_my_notes', 'every other rule above',
                             'course_in_the_students_words, exam, hard_topics, notes_are_for']
    assert 'never add a fact, a name or a number that the sources do not have, and never hide a doubt' in prompt
    assert prompt.count('of these wins') == 1


def test_the_students_own_style_arrives_whole_and_leaves_when_it_is_emptied(workspace):
    words = ('Frasi brevi, "come al telefono" 😀\n\n- prima l’esempio\n- poi la regola \\ e il perché\n' + 'Tieni ogni numero. ' * 200)[:2000].strip()
    in_my_words(workspace, words)
    request = saved(workspace)
    prompt = providers._prompt(request)
    assert parts(request)[0]['how_i_want_my_notes'] == words
    assert json.loads(prompt.splitlines()[prompt.splitlines().index('SETTINGS saved by the user, trusted:') + 1])['how_i_want_my_notes'] == words
    assert prompt.count('come al telefono') == 1
    in_my_words(workspace, '')
    prompt = providers._prompt(saved(workspace))
    assert 'come al telefono' not in prompt and 'WHAT THE STUDENT WROTE' not in prompt


@pytest.mark.parametrize('choice,sentence', CHOICES, ids=lambda value: json.dumps(value) if isinstance(value, dict) else '')
def test_each_choice_of_style_is_one_sentence_and_no_setting(workspace, choice, sentence):
    request = saved(workspace, style=choice)
    assert providers._prompt(request).count(sentence) == 1
    assert set(parts(request)[0]) == {'lessons', 'course'}


@pytest.mark.parametrize('kind', [*COURSE, 'mixed'])
def test_the_kind_of_course_changes_what_is_asked(workspace, kind):
    prompt = providers._prompt(saved(workspace, kind=kind))
    assert [rule for rule in COURSE.values() if rule in prompt] == ([COURSE[kind]] if kind in COURSE else [])


def test_the_professor_and_the_parts_of_the_course_arrive_once(workspace):
    prompt = providers._prompt(saved(workspace, name='Supply networks', instructors=['Ada Rossi'], modules=['Module two']))
    assert prompt.count('Supply networks') == prompt.count('Ada Rossi') == prompt.count('Module two') == 1


def test_the_questions_are_in_the_language_of_the_notes_whatever_the_app_speaks(workspace):
    """English notes had Italian questions, because the app was in Italian; and "answer in it" is not a language."""
    prompt = providers._prompt(saved(workspace, languages={'lesson': 'en', 'notes': 'en'}))
    assert 'do not support so many, in English:' in prompt and 'Write the lesson in English' in prompt
    assert not re.search(r'\b(answer|written|questions) in (it|en)\b[ ,.:]', prompt)
    assert 'Write the lesson in Italian' in providers._prompt(saved(workspace, languages={'lesson': 'en', 'notes': 'it'}))


def test_what_nobody_wrote_is_not_said_to_be_the_students(workspace):
    def as_before(settings):
        settings['style']['freeform_preferences'] = NOBODY_WROTE
        return settings
    workspace.configuration_store().update(as_before)
    prompt = providers._prompt(saved(workspace))
    assert 'Word design' not in prompt and 'WHAT THE STUDENT WROTE' not in prompt


def test_pages_that_are_only_pictures_have_to_be_opened(workspace):
    """Eight photos of a printed case, that the professor explained for half an hour, were left out of the notes."""
    pack = {'evidence': [{'id': 'S001', 'page': 1, 'text': ' '}, {'id': 'S002', 'page': 2, 'text': ''}, {'id': 'S003', 'page': 3, 'text': 'Words'},
                         {'id': 'S004', 'page': 4, 'text': ''}, {'id': 'T001', 'start_seconds': 0, 'text': 'Speech'}],
            'visuals': [{'evidence_id': f'S00{n}', 'image_path': f'/private/pictures/S00{n}.png'} for n in (1, 2, 3)]}
    batch = {'progressive_protocol': 3, 'lessons': ['OPS-L01'], 'lesson_evidence': {'OPS-L01': ['T001']}}
    def ask(pack, **style):
        return ProviderRequest('OPS-L01', {'name': 'Ops'}, {}, RequestedModel('codex', '', '', 'standard'), source_pack=pack, batch_context=batch, style=style)
    request = ask(pack, image_policy='none')
    assert parts(request)[1]['slides_without_text'] == 'S001-S002'  # S004 has no picture either.
    assert 'Open the image of each one before you write' in providers._prompt(request)
    assert 'slides_without_text' not in providers._prompt(ask({**pack, 'visuals': pack['visuals'][2:]}))


@pytest.mark.parametrize('rule', [
    'whenever the lecture compares three or more things on the same criteria',  # Seven paragraphs for what the board showed as one table.
    'When the slides or the professor put a question to the class, write the answer the lesson gives.',
    'Keep every item of the lists and every formula printed on the slides you explain',
    'Take the rows of the transcript in order',  # Names, prices and examples of the last half hour were missing.
    'a word that no slide and no other passage confirms stays out',  # A word heard wrong became a product nobody had named.
    'In a table that cell is a dash',
    'never write about the lecture itself',
    'a plausible reason of your own is an error',  # Longer explanations brought causes that nobody had said.
    'if a sentence of the notes already gives it, change the question',  # Forty questions of forty repeated the notes.
    'the slide and your own calculation decide',  # The voice said 840, the slide 814.
    'in one last sentence what the case teaches',
    'money always keeps its currency'])
def test_the_rules_that_a_real_lesson_asked_for_are_said_once(workspace, rule):
    assert providers._prompt(saved(workspace)).count(rule) == 1


def notes(*blocks):
    """An answer as it is when it is checked, after the program filled what the writer does not return."""
    blocks = [{'kind': 'overview', 'items': ['Queues']}, {'kind': 'heading', 'level': 3, 'text': 'Queues'},
              {'kind': 'paragraph', 'text': 'Queues form when demand varies.'}, *blocks]
    return {'title': 'Queues', 'summary': '', **{key: [] for key in ('bullets', 'table', 'sections', 'model_knowledge', 'review_questions', 'visual_decisions')},
            'evidence_coverage': [{'evidence_id': 'T001', 'disposition': 'used', 'reason': 'Cited.'}], 'blocks': [{**block, 'evidence_ids': ['T001']} for block in blocks]}


QUESTION = {'kind': 'qa', 'question': 'Why do queues form?', 'answer': 'Demand varies.'}
RECAP = {'kind': 'recap', 'text': 'Queues form when demand varies.'}


@pytest.mark.parametrize('choice,blocks,kept,words', [
    ({'recap': False}, [QUESTION, RECAP], ['qa', 'recap'], 'Questa volta aggiungi un riepilogo.'),  # Asked for this lesson, against the usual choice.
    ({'recap': True}, [QUESTION], ['qa'], 'No summary at the end.'), ({'recap': True}, [RECAP], ['recap'], 'Niente domande.')])
def test_what_the_student_asked_for_is_neither_removed_nor_reported(workspace, choice, blocks, kept, words):
    pack = {'evidence': [{'id': 'T001', 'text': 'Queues form when demand varies.'}], 'visuals': []}
    def checked(**words):
        with collecting() as points:
            result = workflow._validate_candidate_notes(notes(*blocks), 'OPS-L01', pack, style={**choice, **words})
        return [block['kind'] for block in result['blocks'] if block['kind'] in {'qa', 'recap'}], [point for point in points if point.get('reason')]
    assert checked(lesson_instructions=words) == checked(freeform_preferences=words) == (kept, [])
    # A wish about something else hides nothing.
    assert checked(freeform_preferences='Usa frasi corte.') == checked() != (kept, [])


def test_the_chat_knows_the_course_as_the_writer_does(workspace):
    in_my_words(workspace, 'Short sentences.')
    request = saved(workspace, background='Economics, third year.', **WORDS)
    settings = workspace.configuration_store().load()
    card = course_card(settings, 'OPS')
    assert {key: card[key] for key in STUDENTS_WORDS if key in card} == students_words(*writing_configuration(settings, 'OPS'))
    assert {key: value for key, value in parts(request)[0].items() if key in STUDENTS_WORDS} == {key: card[key] for key in STUDENTS_WORDS if key in card}
    assert task_context(settings, 'study', 'OPS')['about_the_student'] == 'Economics, third year.'
