"""Opening the course Word and saving it rewrites its XML. Only what the student changed is an edit."""
from copy import deepcopy

from docx import Document
from docx.enum.text import WD_COLOR_INDEX
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt
import pytest

from mynotes.course_update import _signature, merge_section


def lesson(*texts):
    document = Document()
    for text in texts:
        paragraph = document.add_paragraph()
        paragraph.add_run(text[:9]).bold = True
        paragraph.add_run(text[9:])
    table = document.add_table(rows=1, cols=2)
    table.cell(0, 0).text, table.cell(0, 1).text = 'Cost', 'Price'
    return document


def body(document):
    return [node for node in document._body._element if node.tag != qn('w:sectPr')]


def saved_by_word(document):
    """What Word does by itself: page marks, identifiers, namespaces, runs cut elsewhere."""
    result = deepcopy(document)
    for index, paragraph in enumerate(result.paragraphs):
        paragraph._p.set(qn('w:rsidR'), f'00A{index:05d}')
        run = paragraph.runs[-1]
        run._r.insert(0, OxmlElement('w:lastRenderedPageBreak'))
        rest = deepcopy(run._r); half = len(run.text) // 2; text = run.text
        run._r.addnext(rest)
        paragraph.runs[-2].text, paragraph.runs[-1].text = text[:half], text[half:]
        spacing = OxmlElement('w:spacing'); spacing.set(qn('w:before'), '0')
        paragraph._p.get_or_add_pPr().append(spacing)
    for row in result.tables[0].rows:
        align = OxmlElement('w:jc'); align.set(qn('w:val'), 'center'); row._tr.get_or_add_trPr().append(align)
    return result


OLD = ('Inventory smooths demand over the season.', 'Safety stock covers the uncertainty of the forecast.')
NEW = ('Inventory balances supply and demand.', 'A service level decides how much safety stock to keep.')


def merged(current):
    base, generated = lesson(*OLD), lesson(*NEW)
    return merge_section(body(base), body(current), body(generated), base, current, generated)


def words(nodes):
    return ''.join(text.text or '' for node in nodes for text in node.iter(qn('w:t')))


def test_a_file_only_opened_and_saved_receives_the_new_version():
    nodes, details = merged(saved_by_word(lesson(*OLD)))
    assert nodes is not None and not details
    assert 'service level' in words(nodes) and 'smooths' not in words(nodes)


def highlight(document): document.paragraphs[0].runs[-1].font.highlight_color = WD_COLOR_INDEX.YELLOW
def bold(document): document.paragraphs[1].runs[-1].bold = True
def word(document): document.paragraphs[1].runs[-1].text += ' Ask the professor.'
def cell(document): document.tables[0].cell(0, 1).text = 'Price, not cost'
def removed(document): document.paragraphs[0]._p.getparent().remove(document.paragraphs[0]._p)
def indent(document): document.paragraphs[0].paragraph_format.left_indent = Pt(40)
def coloured_cell(document):
    shade = OxmlElement('w:shd'); shade.set(qn('w:fill'), 'FFFF00')
    document.tables[0].cell(0, 0)._tc.get_or_add_tcPr().append(shade)
def own_comment(document): document.add_comment(document.paragraphs[0].runs[0], text='Ask about this', author='Student')
def struck_with_review_on(document):
    run = document.paragraphs[0].runs[-1]._r; mark = OxmlElement('w:del'); run.addprevious(mark); mark.append(run)
    for text in run.iter(qn('w:t')): text.tag = qn('w:delText')
def formula(document):
    math = OxmlElement('m:oMath'); run = OxmlElement('m:r'); text = OxmlElement('m:t'); text.text = 'Q'
    run.append(text); math.append(run); document.paragraphs[0]._p.append(math)


@pytest.mark.parametrize('edit', [highlight, bold, word, cell, removed, formula, indent, coloured_cell, own_comment, struck_with_review_on])
def test_what_the_student_changed_is_still_theirs(edit):
    current = saved_by_word(lesson(*OLD)); edit(current)
    nodes, details = merged(current)
    if nodes is not None:  # Kept inside the new version…
        assert details
    else:  # …or the whole lesson stays as the student left it.
        assert details[0]['reason'].startswith('Personal and generated changes overlap')


def test_a_picture_is_compared_by_its_content(tmp_path):
    from PIL import Image
    documents = []
    for index, colour in enumerate(('red', 'red', 'blue')):
        path = tmp_path / f'{index}.png'; Image.new('RGB', (8, 8), colour).save(path)
        document = Document()
        if index == 1: document.part.relate_to('https://example.org', 'http://example.org/other', is_external=True)  # Other identifiers.
        document.add_picture(str(path)); documents.append(_signature(body(document)[0], document, set()))
    assert documents[0] == documents[1] != documents[2]


def test_a_picture_that_the_student_made_larger_stays_large(tmp_path):
    from PIL import Image
    path = tmp_path / 'chart.png'; Image.new('RGB', (40, 20), 'red').save(path)
    def document(text, width):
        result = Document(); result.add_picture(str(path), width=Cm(width)); result.add_paragraph(text)
        return result
    base, current, generated = document('Old.', 5), document('Old.', 15), document('New.', 5)
    nodes, _ = merge_section(body(base), body(current), body(generated), base, current, generated)
    assert 'New.' in words(nodes) and round(next(nodes[0].iter(qn('wp:extent'))).cx / 360000) == 15
