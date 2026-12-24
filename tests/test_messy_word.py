"""A messy student and the course Word: what they wrote is still there, and the notes always reach a Word."""
from copy import deepcopy
import json
import subprocess
import zipfile

from docx import Document
from docx.enum.text import WD_COLOR_INDEX
from docx.opc.packuri import PackURI
from docx.opc.part import Part
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
import pytest

from mynotes import providers, publication
from student_helpers import Student, Writer, words

DONE = {'COMPLETED', 'COMPLETED_WITH_WARNINGS'}
ONE, TWO = 'GESTIONEOPER-L01', 'GESTIONEOPER-L02'


class Author(Writer):
    """One paragraph says the same at every writing, another one changes."""
    def run(self, command, request, environment, timeout, prompt):
        self.requests.append(request)
        rows = [{'lecture_id': lecture, 'notes': {'title': f'Titolo {lecture}', 'blocks': [
            {'kind': 'paragraph', 'text': 'La scorta protegge dalla domanda incerta.', 'evidence_ids': []},
            {'kind': 'paragraph', 'text': f'La versione {len(self.requests)} spiega il livello di servizio.', 'evidence_ids': []},
            {'kind': 'recap', 'text': 'In breve, la scorta.'}]}} for lecture in request.batch_context['lessons']]
        return subprocess.CompletedProcess(command, 0, json.dumps({
            'type': 'result', 'subtype': 'success', 'is_error': False, 'model': 'claude-sonnet-5', 'usage': {},
            'structured_output': {'lessons': rows, 'slides_not_explained': []}}), '')


@pytest.fixture
def student(tmp_path, monkeypatch):
    student = Student(tmp_path, monkeypatch)
    student.writer = Author()
    monkeypatch.setattr(providers, '_run_structured_worker', student.writer.run)
    student.code = student.course()
    for number in (1, 2):
        student.import_audio(student.audio(f'{number}.wav', 10 + number), student.code, number)
        student.path = student.process(student.code, number).word
    return student


def paragraph(document, text): return next(row for row in document.paragraphs if text in row.text)
def remove(*nodes): [node.getparent().remove(node) for node in nodes]


def lesson(document, lecture=ONE):
    first, last = publication._boundaries(document, lecture)
    return list(document._body._element)[first:last + 1]


def edit(student, *changes):
    document = Document(student.path)
    for change in changes:
        change(document)
    document.save(student.path)


def copied_twice(document):
    nodes = lesson(document)
    for node in reversed(nodes): nodes[-1].addnext(deepcopy(node))


def emptied(document):
    """What a student who cannot see the hidden marks deletes: everything between the first two of them."""
    first = next(node for node in document._body._element if f'MYNOTES START {ONE}' in ''.join(node.itertext()))
    while 'MYNOTES' not in ''.join(first.getnext().itertext()): remove(first.getnext())


def mine(document): paragraph(document, 'protegge').add_run(' MIO')
def on_top(document): document.paragraphs[0].insert_paragraph_before('MIO')
def end_deleted(document): remove(paragraph(document, f'MYNOTES END {ONE}')._p)
def start_deleted(document): remove(paragraph(document, f'MYNOTES START {ONE}')._p)


def in_a_table(document):
    table, nodes = document.add_table(1, 1), lesson(document)
    nodes[0].addprevious(table._tbl)
    for node in nodes: table.cell(0, 0)._tc.append(node)


@pytest.mark.parametrize('damage', [copied_twice, end_deleted, start_deleted, in_a_table], ids=lambda damage: damage.__name__)
def test_a_lesson_whose_hidden_marks_are_damaged_stays_and_the_way_out_is_said(student, damage):
    edit(student, mine, damage)
    before, paid = student.path.read_bytes(), len(student.writer.requests)
    done = student.notes(student.code, 1, regenerate=True)
    assert done.status == 'PERSONAL_CONTENT_CONFLICT' and student.path.read_bytes() == before
    said, = [row['reason'] for row in done.data['warnings'] if row['code'] == 'personal_edits_kept']
    assert 'cancellala, e chiedi di nuovo gli appunti' in said and 'Word della singola lezione' in said
    alone = next(row['path'] for row in done.data['delivery']['files'] if row['kind'] == 'standalone')
    assert f'versione {paid + 1}' in words(alone)
    # Another lesson is written as always.
    assert student.notes(student.code, 2, regenerate=True).status in DONE and 'MIO' in ''.join(Document(student.path)._body._element.itertext())


def test_a_lesson_copied_twice_is_updated_once_one_copy_is_deleted(student):
    edit(student, copied_twice, emptied, mine)
    assert student.notes(student.code, 1, regenerate=True).status in DONE
    text = words(student.path)
    assert 'MIO' in text and 'versione 3' in text and 'versione 1' not in text and text.count(f'START {ONE}') == 1


@pytest.mark.parametrize('damage', [emptied, end_deleted, start_deleted])
def test_a_lesson_deleted_by_hand_comes_back_free_where_it_was(student, damage):
    if damage is emptied:
        edit(student, on_top, emptied)
    else:  # The mark that is left holds nothing either.
        edit(student, on_top, emptied, damage)
    paid = len(student.writer.requests)
    assert student.notes(student.code, 1).status in DONE and len(student.writer.requests) == paid
    text = words(student.path)
    assert text.index('MIO') < text.index(f'START {ONE}') < text.index('versione 1') < text.index(f'END {ONE}') < text.index(f'START {TWO}')
    assert text.count(f'START {ONE}') == text.count(f'END {ONE}') == 1


def test_a_mark_that_word_cut_into_two_runs_is_still_a_mark(student):
    def cut(document):
        for row in document.paragraphs:
            if row.text.startswith('MYNOTES '):
                text, rest = row.text, deepcopy(row.runs[0]._r)
                row.runs[0]._r.addnext(rest)
                row.runs[0].text, row.runs[1].text = text[:10], text[10:]
    edit(student, mine, cut)
    assert student.notes(student.code, 1, regenerate=True).status in DONE
    assert 'MIO' in words(student.path) and 'versione 3' in words(student.path)


def a_comment(document): document.add_comment(paragraph(document, 'versione').runs[0], text='MIO', author='Studente')
def a_highlight(document): paragraph(document, 'versione').runs[0].font.highlight_color = WD_COLOR_INDEX.YELLOW


def a_new_line(document):
    run = paragraph(document, 'versione').add_run(); run.add_break(); run.add_text('MIO')


def a_footnote(document):
    space = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
    notes = f'<w:footnotes xmlns:w="{space}"><w:footnote w:id="2"><w:p><w:r><w:t>MIO</w:t></w:r></w:p></w:footnote></w:footnotes>'
    kind = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml'
    document.part.relate_to(Part(PackURI('/word/footnotes.xml'), kind, notes.encode(), document.part.package),
                            'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes')
    mark = OxmlElement('w:footnoteReference'); mark.set(qn('w:id'), '2')
    paragraph(document, 'versione').add_run()._r.append(mark)


@pytest.mark.parametrize('add,trace', [(a_comment, '<w:commentReference '), (a_footnote, '<w:footnoteReference '),
                                       (a_highlight, '<w:highlight '), (a_new_line, '<w:br/>')], ids=lambda value: getattr(value, '__name__', ''))
def test_what_is_attached_to_a_rewritten_paragraph_is_not_dropped(student, add, trace):
    edit(student, add)
    assert student.notes(student.code, 1, regenerate=True).status in {*DONE, 'PERSONAL_CONTENT_CONFLICT'}
    with zipfile.ZipFile(student.path) as archive:
        written = archive.read('word/document.xml').decode()
        if add is a_comment:  # MyNotes has comments of its own.
            trace += f'w:id="{next(row.comment_id for row in Document(student.path).comments if row.author == "Studente")}"'
        assert trace in written


def rendered(*blocks):
    from mynotes.review_points import collecting
    document = publication._new_document({}, {})
    with collecting():
        publication._append_block(document, {'lecture_id': 'OPS-L01', 'title': 'T', 'blocks': list(blocks)}, {}, language='it')
    return document


def plain(node): return ''.join(text.text or '' for text in node.iter(qn('w:t'), qn('m:t')))
def text(value): return {'kind': 'paragraph', 'text': value}


@pytest.mark.parametrize('written,shown', [
    ('a * b * c = 5 * 3', 'a * b * c = 5 * 3'),
    ('SELECT * FROM t WHERE a = "*"', 'SELECT * FROM t WHERE a = "*"'),
    ('In Python 2 ** 3 fa 8 e 3 ** 2 fa 9', 'In Python 2 ** 3 fa 8 e 3 ** 2 fa 9'),
    ('*corsivo* e **grassetto** e ***entrambi***', 'corsivo e grassetto e entrambi'),
    ('Costa 100$ e poi 200$, cioè $x^2$', 'Costa 100$ e poi 200$, cioè x2'),
    ('Vale $x$ e 2$y$', 'Vale x e 2y'),
])
def test_signs_that_are_not_formatting_stay(written, shown):
    assert shown in [plain(row._p) for row in rendered(text(written)).paragraphs]


def test_code_keeps_its_lines_and_its_spaces():
    document = rendered(text('Per esempio:\n```python\ndef quadrato(x):\n    return x ** 2\n```\ne basta.'))
    assert [row.text for row in document.paragraphs][2:5] == ['Per esempio:', 'def quadrato(x):\n    return x ** 2', 'e basta.']


def test_a_root_keeps_its_degree():
    root, = rendered(text(r'Vale $\sqrt[3]{x}$.'))._body._element.iter(qn('m:rad'))
    assert plain(root.find(qn('m:deg'))) == '3' and plain(root.find(qn('m:e'))) == 'x'


def test_questions_and_headings_show_no_raw_marks():
    document = rendered({'kind': 'heading', 'level': 3, 'text': 'Il costo $C_1$ **fisso**'},
                        {'kind': 'qa', 'question': 'Quanto vale $x^2$ *qui*?', 'answer': 'Molto.'})
    shown = [plain(row._p) for row in document.paragraphs]
    assert 'Il costo C1 fisso' in shown and 'Quanto vale x2 qui?' in shown


def test_a_list_inside_a_list_has_one_mark():
    assert {'uno', 'dentro'} <= {row.text for row in rendered({'kind': 'bullets', 'items': ['uno', '- dentro']}).paragraphs}


def test_arabic_and_hebrew_are_read_from_the_right():
    document = rendered(text('**مرحبا** بالعالم.'), text('Hello, שלום.'), {'kind': 'table', 'rows': [['שלום', 'Uno']]})
    arabic, mixed = (paragraph(document, word)._p for word in ('بالعالم', 'Hello'))
    assert arabic.pPr.find(qn('w:bidi')) is not None and mixed.pPr.find(qn('w:bidi')) is None
    assert all(run.find(qn('w:rPr')).find(qn('w:rtl')) is not None for run in arabic.iter(qn('w:r')))
    assert next(arabic.iter(qn('w:bCs')), None) is not None
    assert [cell.paragraphs[0]._p.pPr.find(qn('w:bidi')) is not None for cell in document.tables[0].rows[0].cells] == [True, False]
