"""What a student does to the course Word between two lessons, and what must still be there after the next update.

The notes come from a synthetic writer that changes one sentence each time; the Word, the merge, the copies and the undo are real.
"""
import json
import subprocess
from pathlib import Path

from docx import Document
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
import pytest

from mynotes import providers, publication, workflow
from mynotes.providers import ProviderResponse
from student_helpers import Student, Writer


class Author(Writer):
    """Two sentences that never change around one that says which version it is."""

    def __init__(self):
        super().__init__()
        self.versions, self.topics = {}, {}

    def blocks(self, lecture, version):
        topic = self.topics.get(lecture, f'argomento {int(lecture[-2:])}')
        return [{'kind': 'overview', 'items': [f'Scorte: {topic}', 'Servizio', f'Costo {version}']},
                {'kind': 'heading', 'text': f'Le scorte: {topic}', 'level': 3},
                {'kind': 'paragraph', 'text': f'La scorta protegge dalla domanda incerta: {topic}.', 'evidence_ids': []},
                {'kind': 'paragraph', 'text': f'La versione {version} spiega il [[term:livello di servizio]]: {topic}.', 'evidence_ids': []},
                {'kind': 'recap', 'text': f'In breve, {topic}.'}]

    def run(self, command, request, environment, timeout, prompt):
        self.requests.append(request); rows = []
        for lecture in request.batch_context['lessons']:
            version = self.versions[lecture] = self.versions.get(lecture, 0) + 1
            rows.append({'lecture_id': lecture, 'notes': {'title': self.topics.get(lecture, f'Titolo {lecture[-2:]}'), 'blocks': self.blocks(lecture, version)}})
        return subprocess.CompletedProcess(command, 0, json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False, 'model': 'claude-sonnet-5',
            'usage': {}, 'structured_output': {'lessons': rows, 'slides_not_explained': []}}), '')


class Semester:
    def __init__(self, root, monkeypatch):
        self.student = Student(root, monkeypatch)
        self.writer = self.student.writer = Author()
        monkeypatch.setattr(providers, '_run_structured_worker', self.writer.run)
        self.code, self.word, self.seconds = self.student.course(), None, 10
        self.workspace = self.student.workspace

    def id(self, number): return f'{self.code}-L{number:02d}'

    def add(self, number, name=None):
        self.seconds += 1
        self.student.import_audio(self.student.audio(f'{name or number}.wav', self.seconds), self.code, number)
        done = self.student.process(self.code, number)
        self.word = done.word or self.word
        return done

    def again(self, *numbers): return self.student.notes(self.code, *numbers, regenerate=True)

    def undo(self): return self.student.call('notes.undo', course=self.code)

    def edit(self, change):
        document = Document(self.word); change(document); document.save(self.word)

    def lines(self, number=None):
        document = Document(self.word)
        nodes = list(document._body._element)
        if number:
            first, last = publication._boundaries(document, self.id(number)); nodes = nodes[first:last + 1]
        return [''.join(part.text or '' for part in node.iter(qn('w:t'), qn('w:delText'))) for node in nodes]


@pytest.fixture
def semester(tmp_path, monkeypatch):
    course = Semester(tmp_path, monkeypatch)
    course.add(1); course.add(2)
    return course


def paragraph(document, text): return next(item for item in document.paragraphs if text in item.text)


def remark(text='MIA NOTA', before='argomento 1.'):
    return lambda document: paragraph(document, before).insert_paragraph_before(text)


class LocalTexts:
    calls = 0

    def generate(self, request):
        self.calls += 1
        return ProviderResponse(notes={'title': 'Rifatta', 'summary': f'Testo rifatto {self.calls}.', 'bullets': ['uno'], 'table': []},
                                provider='claude', model='claude-sonnet-5', effort='medium', usage={})


@pytest.mark.parametrize('database', ['kept', 'lost'])
@pytest.mark.parametrize('command', ['redo', 'process'])
def test_the_commands_for_local_texts_keep_what_the_student_wrote(semester, monkeypatch, command, database):
    semester.edit(remark()); semester.add(3)
    if database == 'lost':
        semester.workspace.database_path.unlink()
    before = Path(semester.word).read_bytes()
    monkeypatch.setattr(workflow, 'invoke_provider', lambda request, adapter: LocalTexts().generate(request))
    done = semester.student.cli(command, semester.id(1), '--transcript', semester.student.text('uno.txt', 'TEXT1'))
    assert done.exit_code == 0, done.stderr
    said = json.loads(done.stdout)
    assert said['status'] == 'PERSONAL_CONTENT_CONFLICT' and Path(semester.word).read_bytes() == before
    assert any('Testo rifatto' in item.text for item in Document(said['candidate']).paragraphs)


def test_a_lesson_from_local_texts_is_undone_and_comes_back_free(semester, tmp_path):
    before, writer = Path(semester.word).read_bytes(), LocalTexts()
    source = semester.student.text('uno.txt', 'TEXT1')
    def ask(**options): return workflow.process(semester.workspace, semester.id(1), source, provider_adapter=writer, **options)
    assert ask()['status'] == 'PUBLISHED' and ask()['status'] == 'SKIPPED'
    after = semester.lines()
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == before
    assert ask()['status'] == 'PUBLISHED' and semester.lines() == after and writer.calls == 1
    semester.edit(remark('MIA NOTA', 'Lecture 2'))
    kept = Path(semester.word).read_bytes()
    assert ask(redo=True, accept_current_word=True)['status'] == 'PUBLISHED' and writer.calls == 2
    assert 'MIA NOTA' in semester.lines() and 'Testo rifatto 2.' in semester.lines(1)
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == kept
