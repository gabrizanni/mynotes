"""A messy student and the course Word: what they wrote is still there, and the notes always reach a Word."""
from copy import deepcopy
import json
import os
import shutil
import subprocess
import zipfile

from docx import Document
from docx.enum.text import WD_COLOR_INDEX
from docx.opc.packuri import PackURI
from docx.opc.part import Part
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
import pytest

from mynotes import note_files, providers, publication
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


@pytest.mark.parametrize('beside', [(), (2,), (3,)], ids=['alone', 'with a written one', 'with a new one'])
@pytest.mark.parametrize('damage', [emptied, end_deleted, start_deleted])
def test_a_lesson_deleted_by_hand_comes_back_free_where_it_was(student, damage, beside):
    if damage is emptied:
        edit(student, on_top, emptied)
    else:  # The mark that is left holds nothing either.
        edit(student, on_top, emptied, damage)
    student.import_audio(student.audio('3.wav', 13), student.code, 3)
    student.transcribe(student.library()['recordings'][-1]['id'])
    paid = len(student.writer.requests)
    assert student.notes(student.code, 1, *beside).status in DONE and len(student.writer.requests) - paid == beside.count(3)
    text = words(student.path)
    assert text.index('MIO') < text.index(f'START {ONE}') < text.index('versione 1') < text.index(f'END {ONE}') < text.index(f'START {TWO}')
    assert text.count(f'START {ONE}') == text.count(f'END {ONE}') == 1


def test_a_deleted_lesson_comes_back_also_after_another_update(student):
    edit(student, emptied, mine)
    assert student.notes(student.code, 2, regenerate=True).status in DONE
    assert student.notes(student.code, 1).status in DONE
    assert 'versione 1' in words(student.path) and 'MIO' in words(student.path)


def test_word_left_open_during_an_update_does_not_freeze_the_lesson(student):
    """The student saves the text of before over the update: it is still a text of MyNotes, plus what the student wrote."""
    left_open = Document(student.path)
    paragraph(left_open, 'protegge').insert_paragraph_before('MIO')
    student.import_audio(student.audio('3.wav', 13), student.code, 3)
    assert student.notes(student.code, 1, regenerate=True).status in DONE and student.process(student.code, 3).status in DONE
    left_open.save(student.path)
    assert student.notes(student.code, 1, regenerate=True).status in DONE
    text, paid = words(student.path), len(student.writer.requests)
    assert 'MIO' in text and f'versione {paid} ' in text and 'versione 1 ' not in text and 'L03' not in text
    assert student.notes(student.code, 3).status in DONE and len(student.writer.requests) == paid  # Free.
    assert 'MIO' in words(student.path) and 'START GESTIONEOPER-L03' in words(student.path)


@pytest.mark.skipif(os.name == 'nt', reason='links and permissions of Unix')
def test_a_word_kept_elsewhere_is_updated_where_it_is(student, tmp_path):
    """The course folder has a link to a Word in a folder shared with others: the shared one stays the real one."""
    shared = tmp_path / 'shared' / 'Economia.docx'
    shared.parent.mkdir()
    student.path.rename(shared); student.path.symlink_to(shared); shared.chmod(0o664)
    assert student.notes(student.code, 1, regenerate=True).status in DONE
    assert student.path.is_symlink() and 'versione 3' in words(shared)
    assert shared.stat().st_mode & 0o777 == 0o664 and {path.name for path in shared.parent.iterdir()} == {shared.name, shared.name + '.mynotes.lock'}


@pytest.mark.skipif(os.name == 'nt', reason='links of Unix')
@pytest.mark.skipif(os.name == 'nt', reason='links of Unix')
def test_two_ways_to_the_same_word_wait_for_each_other(tmp_path):
    word, link = tmp_path / 'Appunti.docx', tmp_path / 'corso' / 'Economia.docx'
    word.write_bytes(b'')
    link.parent.mkdir()
    link.symlink_to(word)
    with publication._lock(link), pytest.raises(publication.PublicationError, match='altra finestra'), publication._lock(word):
        pass


def test_a_word_kept_elsewhere_is_restored_and_undone_where_it_is(student, tmp_path, monkeypatch):
    """The link stays: what is put back, or taken away, is the shared file and not the link to it."""
    shared = tmp_path / 'disks' / 'Stick' / 'Economia' / 'Appunti.docx'
    shared.parent.mkdir(parents=True)
    student.path.rename(shared); student.path.symlink_to(shared)
    shutil.rmtree(shared.parent)
    assert [row['can_restore_word'] for row in student.library()['lessons']] == [True, True]
    assert student.call('course.restoreWord', code=student.code).status == 'RESTORED'
    assert student.path.is_symlink() and 'START GESTIONEOPER-L02' in words(shared)
    assert [student.call('notes.undo', course=student.code).status for _ in range(2)] == ['UNDONE'] * 2
    assert not shared.exists() and student.path.is_symlink()  # The first update made this Word: undone, it is gone.
    assert student.notes(student.code, 1).status in DONE
    assert student.path.is_symlink() and 'START GESTIONEOPER-L01' in words(shared)
    # The disk of the Word is not connected: it is said, and no second Word is born.
    shutil.rmtree(shared.parent.parent)
    monkeypatch.setattr(note_files, 'VOLUMES', tmp_path / 'disks')
    assert 'Il disco «Stick» non è collegato' in student.call('course.restoreWord', code=student.code).message
    assert student.path.is_symlink() and not shared.parent.exists()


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


@pytest.mark.parametrize('formula,cells,around', [
    (r'f(x)=\begin{cases}1 & x>0\\0 & \text{altrimenti}\end{cases}', [['1', 'x>0'], ['0', 'altrimenti']], ('{', '')),
    (r'A=\begin{pmatrix}1 & \frac{a}{b}\\3\end{pmatrix}', [['1', 'ab'], ['3', '']], ('(', ')')),
])
def test_cases_and_matrices_are_equations_and_not_raw_tex(formula, cells, around):
    for block in (text(f'Vale ${formula}$.'), {'kind': 'formula', 'expression': formula}):
        document = rendered(block)
        grid, = document._body._element.iter(qn('m:d'))
        assert [[plain(cell).strip() for cell in row.findall(qn('m:e'))] for row in grid.iter(qn('m:mr'))] == cells
        assert tuple(grid.find(f"{qn('m:dPr')}/{qn('m:' + side)}").get(qn('m:val')) for side in ('begChr', 'endChr')) == around
        assert not any('begin' in row.text for row in document.paragraphs) and not list(document.comments)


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


SPACE = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
RELATED = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
WORD = 'application/vnd.openxmlformats-officedocument.wordprocessingml.'


def small_word(path, *, name='document.xml', kind='document.main+xml', space=SPACE, related=RELATED, numbering=None):
    """The least a program can write: no styles, no lists, not even the page."""
    parts = {f'word/{name}': (kind, f'<w:document xmlns:w="{space}"><w:body><w:p><w:r><w:t>MIO</w:t></w:r></w:p></w:body></w:document>')}
    links = ''
    if numbering:  # A bullet of LibreOffice: it has a sign, not a font.
        parts['word/numbering.xml'] = ('numbering+xml', f'<w:numbering xmlns:w="{space}">{numbering}</w:numbering>')
        parts['word/styles.xml'] = ('styles+xml', f'<w:styles xmlns:w="{space}"><w:style w:type="paragraph" w:styleId="B"><w:name w:val="List Bullet"/>'
                                    '<w:pPr><w:numPr><w:numId w:val="7"/></w:numPr></w:pPr></w:style></w:styles>')
        links = ''.join(f'<Relationship Id="r{part}" Type="{related}/{part}" Target="{part}.xml"/>' for part in ('numbering', 'styles'))
    package = 'http://schemas.openxmlformats.org/package/2006/'
    with zipfile.ZipFile(path, 'w') as archive:
        archive.writestr('[Content_Types].xml', f'<Types xmlns="{package}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                         + ''.join(f'<Override PartName="/{part}" ContentType="{WORD}{kind}"/>' for part, (kind, _) in parts.items()) + '</Types>')
        archive.writestr('_rels/.rels', f'<Relationships xmlns="{package}relationships"><Relationship Id="r1" Type="{related}/officeDocument" Target="word/{name}"/></Relationships>')
        archive.writestr(f'word/_rels/{name}.rels', f'<Relationships xmlns="{package}relationships">{links}</Relationships>')
        for part, (_, content) in parts.items():
            archive.writestr(part, content)


BULLET = '<w:abstractNum w:abstractNumId="1">{}</w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="1"/></w:num>'
STRICT = {'space': 'http://purl.oclc.org/ooxml/wordprocessingml/main', 'related': 'http://purl.oclc.org/ooxml/officeDocument/relationships'}


@pytest.mark.parametrize('made,written', [
    ({}, True), ({'name': 'document2.xml'}, True), ({'numbering': BULLET.format('')}, True),
    ({'numbering': BULLET.format('<w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="-"/></w:lvl>')}, True),
    ({'kind': 'template.main+xml'}, False), (STRICT, False),
], ids=['no lists', 'Word online', 'a list without levels', 'a bullet without a font', 'a template', 'Strict Open XML'])
def test_the_course_word_can_be_one_the_student_made(tmp_path, monkeypatch, made, written):
    student = Student(tmp_path, monkeypatch)
    code = student.course()
    student.import_audio(student.audio('1.wav', 11), code, 1)
    settings = student.workspace.configuration_store().load()
    settings['courses'][0]['files']['handout'] = str(tmp_path / 'Appunti miei.docx')
    student.workspace.configuration_store().save(settings)
    small_word(tmp_path / 'Appunti miei.docx', **made)
    before = (tmp_path / 'Appunti miei.docx').read_bytes()
    done = student.process(code, 1).data['notes']
    if written:
        assert done['status'] in DONE and {'MIO', f'MYNOTES START {code}-L01'} <= {row.text for row in Document(tmp_path / 'Appunti miei.docx').paragraphs}
        assert student.lesson(code, 1)['in_course_word']
    else:  # Never replaced, and the notes are in the Word of the lesson.
        assert done['stop']['code'] == 'course_word_unreadable' and (tmp_path / 'Appunti miei.docx').read_bytes() == before
        assert done['delivery']['files'] and any('salvalo di nuovo' in row['reason'] for row in done['warnings'])
