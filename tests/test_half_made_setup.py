"""Whoever starts without following the setup, or stops half way: a Word comes out, or a sentence says the step that is missing.

After that step the same request goes on, with everything that was done before it.
"""
import itertools
import json
import subprocess

import pytest

from mynotes import asr, providers
from student_helpers import Student, plain, section


def choose_agent(student):
    student.cli('preferences', '--provider', 'claude', '--model', 'claude-sonnet-5', '--effort', 'medium')


def add_course(student):
    student.course()


def bring_a_text(student):
    student.call('library.importTranscript', path=str(student.text('Lezione 3.txt', 'TEXTMINE')))


COURSE = 'GESTIONEOPER'
MODEL_GONE = "There's an issue with the selected model (claude-x). It may not exist or you may not have access to it."
STEPS = {'agent': choose_agent, 'course': add_course, 'text': bring_a_text}


@pytest.mark.parametrize('order', list(itertools.permutations(STEPS)), ids='-'.join)
def test_the_steps_can_be_done_in_any_order(tmp_path, monkeypatch, order):
    student = Student(tmp_path, monkeypatch, setup=False)
    for step in order:
        plan, run = (student.call(method, course=COURSE, lessons='3') for method in ('notes.plan', 'notes.run'))
        assert not run.word and plain(run.message) and (plan.status == 'NEEDS_PREPARATION' or plain(plan.error)), (step, plan, run)
        if 'agent' in order[order.index(step):]:
            course_first = 'course' in order[order.index(step):]
            assert plan.detail['code'] == ('COURSE_NOT_FOUND' if course_first else 'AGENT_NOT_CHOSEN'), plan
        STEPS[step](student)
    row = next(row for row in student.library()['lessons'] if row['title'] == 'Lezione 3')
    assert not student.edit_lesson(row['id'], course=COURSE, number=3).error
    assert 'TEXTMINE' in section(student.notes(COURSE, 3).word, f'{COURSE}-L03') and len(student.writer.requests) == 1


# --- One thing is missing, or stops working --------------------------------------------------------------

def no_engine(student, monkeypatch):
    with_it = asr.default_engines
    monkeypatch.setattr(asr, 'default_engines', lambda *_: {})
    return lambda: monkeypatch.setattr(asr, 'default_engines', with_it)


def no_agent_program(student, monkeypatch):
    student.agent(False)
    return lambda: student.agent(True)


def agent_forgotten(student, monkeypatch):
    path = student.workspace.configuration_path
    before = path.read_text()
    settings = json.loads(before)
    settings['providers'] = {**settings['providers'], 'default': None}
    path.write_text(json.dumps(settings))
    return lambda: path.write_text(before)


def locked_folder(student, monkeypatch):
    folder = student.home / 'Documents/MyNotes' / COURSE / 'Handouts'
    folder.mkdir(parents=True, exist_ok=True)
    folder.chmod(0o500)
    return lambda: folder.chmod(0o700)


def refused_model(text):
    def hole(student, monkeypatch):
        answer = json.dumps({'type': 'result', 'subtype': 'success', 'is_error': True, 'result': text})
        monkeypatch.setattr(providers, '_run_structured_worker', lambda command, *_: subprocess.CompletedProcess(command, 1, answer, ''))

        def choose_another():
            student.cli('preferences', '--provider', 'claude', '--model', 'claude-opus-5', '--effort', 'medium')
            monkeypatch.setattr(providers, '_run_structured_worker', student.writer.run)
        return choose_another
    return hole


HOLES = {
    'no speech engine': (no_engine, 'ENGINE_MISSING'),
    'no agent program': (no_agent_program, 'agent_unavailable'),
    'the agent does not offer the model any more': (refused_model(MODEL_GONE), 'agent_unavailable'),
    'the agent is not chosen any more': (agent_forgotten, 'AGENT_NOT_CHOSEN'),
    'the folder of the Word cannot be written': (locked_folder, 'course_word_not_writable'),
}


@pytest.mark.parametrize('hole,code', HOLES.values(), ids=HOLES)
def test_after_the_missing_step_the_same_request_goes_on(tmp_path, monkeypatch, hole, code):
    student = Student(tmp_path, monkeypatch)
    student.import_audio(student.audio('Lezione uno.wav', 2), student.course(), 1)
    repair = hole(student, monkeypatch)
    reply = student.process(COURSE, 1)
    result = reply.data or {}
    told = result.get('stop') or (result.get('notes') or {}).get('stop') or {'message': reply.message, 'code': reply.detail.get('code') or (result.get('transcription') or {}).get('code')}
    assert not reply.word and told['code'] == code and plain(told['message']) and plain(reply.message), (reply, told)
    if code == 'agent_unavailable':  # Going on costs the one request that was never answered, and the student knows it before.
        assert told['next'] == 'resume' and told['cost'] == 'one_request' and 'Riprendere costa una richiesta' in told['message']
    repair()
    assert 'VOICE2' in section(student.process(COURSE, 1).word, f'{COURSE}-L01')
    assert (student.voice.calls, len(student.writer.requests)) == (1, 1)  # Nothing done before was asked again.


@pytest.mark.parametrize('text', ['API Error: 404 {"type":"error","error":{"type":"not_found_error","message":"file: slide-3"}}',
                                  'The model selected for the regression is not found in the table', 'Error 404: page not found'])
def test_only_the_words_of_the_agent_mean_that_a_model_is_gone(text):
    assert providers.failure_type(text) is providers.ProviderError


@pytest.mark.parametrize('name', ['Anna Maria', 'Nicolò Università', 'studente 🎓', "D'Angelo & figli (2)"])
def test_the_name_of_the_student_can_have_spaces_accents_and_emoji(tmp_path, monkeypatch, name):
    root = tmp_path / name
    root.mkdir()
    student = Student(root, monkeypatch)
    course = student.course("Économie d'entreprise 📈")
    student.import_audio(student.audio('Perché così? №1 🎧.wav', 2), course, 1)
    assert 'VOICE2' in section(student.process(course, 1).word, f'{course}-L01')
