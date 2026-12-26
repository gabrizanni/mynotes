"""PowerPoint and Word keep some of their words where python-pptx and python-docx do not look."""
from docx import Document
from lxml import etree
from pptx import Presentation
from pptx.opc.package import Part
from pptx.opc.packuri import PackURI
from pptx.util import Inches
import pytest

from mynotes.extraction import extract_docx, extract_pptx
from mynotes.office_text import formula

NS = ('xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
      'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" '
      'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"')
RATIO = ('<m:oMath><m:sSup><m:e><m:r><m:t>𝑄</m:t></m:r></m:e><m:sup><m:r><m:t>∗</m:t></m:r></m:sup></m:sSup><m:r><m:t>=</m:t></m:r>'
         '<m:f><m:num><m:r><m:t>R−W</m:t></m:r></m:num><m:den><m:r><m:t>R−S</m:t></m:r></m:den></m:f></m:oMath>')


def box(words):
    return (f'<p:sp {NS}><p:nvSpPr><p:cNvPr id="9" name="Box"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/>'
            f'{words}</p:txBody></p:sp>')


def deck(tmp_path):
    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    slide.shapes.title.text = 'Revenue-Sharing Contracts'
    return presentation, slide, tmp_path / 'L5-6_Contracts.pptx'


def test_a_text_box_with_a_formula_is_read_whole(tmp_path):
    presentation, slide, path = deck(tmp_path)
    slide.shapes._spTree.append(etree.fromstring(
        f'<mc:AlternateContent {NS}><mc:Choice Requires="a14">' + box(
            '<a:p><a:r><a:t>Retailer’s profit</a:t></a:r></a:p><a:p><a:r><a:t>Order </a:t></a:r><a14:m>' + RATIO + '</a14:m><a:r><a:t> units</a:t></a:r></a:p>')
        + '</mc:Choice><mc:Fallback>' + box('<a:p><a:r><a:t> </a:t></a:r></a:p>') + '</mc:Fallback></mc:AlternateContent>'))
    presentation.save(path)
    chunks, _ = extract_pptx(path)
    assert chunks[0]['content'] == 'Revenue-Sharing Contracts\nRetailer’s profit\nOrder Q^∗=\\frac{R−W}{R−S} units'


def test_words_in_a_group_and_in_smartart_are_read(tmp_path):
    presentation, slide, path = deck(tmp_path)
    group = slide.shapes.add_group_shape()
    group.shapes.add_textbox(0, 0, Inches(2), Inches(1)).text_frame.text = 'Supplier'
    group.shapes.add_group_shape().shapes.add_textbox(0, 0, Inches(2), Inches(1)).text_frame.text = 'Retailer'
    words = (f'<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" {NS}><dgm:ptLst><dgm:pt><dgm:t>'
             '<a:p><a:r><a:t>Plan, </a:t></a:r><a:r><a:t>source</a:t></a:r></a:p></dgm:t></dgm:pt><dgm:pt><dgm:t><a:p/></dgm:t></dgm:pt></dgm:ptLst></dgm:dataModel>')
    part = Part(PackURI('/ppt/diagrams/data1.xml'), 'application/vnd.openxmlformats-officedocument.drawingml.diagramData+xml', presentation.part.package, words.encode())
    slide.part.relate_to(part, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData')
    presentation.save(path)
    chunks, _ = extract_pptx(path)
    assert chunks[0]['content'].split('\n') == ['Revenue-Sharing Contracts', 'Supplier', 'Retailer', 'Plan, source']


def test_a_deck_with_signs_drawn_with_the_pen_is_read(tmp_path):
    presentation, slide, path = deck(tmp_path)
    ink = '<p:contentPart xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId9"/>'
    slide.shapes._spTree.append(etree.fromstring(
        f'<mc:AlternateContent {NS}><mc:Choice Requires="p14">{ink}</mc:Choice><mc:Fallback><p:pic/></mc:Fallback></mc:AlternateContent>'))
    slide.shapes.add_textbox(0, 0, Inches(2), Inches(1)).text_frame.text = 'After the pen'
    presentation.save(path)
    assert extract_pptx(path)[0][0]['content'] == 'Revenue-Sharing Contracts\nAfter the pen'


def test_a_formula_in_a_group_is_read_once(tmp_path):
    presentation, slide, path = deck(tmp_path)
    group = slide.shapes.add_group_shape()
    group.shapes.add_textbox(0, 0, Inches(2), Inches(1)).text_frame.text = 'Order'
    group._element.append(etree.fromstring(box('<a:p><a14:m>' + RATIO + '</a14:m></a:p>')))
    presentation.save(path)
    assert extract_pptx(path)[0][0]['content'].split('\n') == ['Revenue-Sharing Contracts', 'Order', 'Q^∗=\\frac{R−W}{R−S}']


def test_the_formulas_of_the_students_notes_are_read(tmp_path):
    document = Document()
    paragraph = document.add_paragraph('Critical ratio: ')
    paragraph._element.append(etree.fromstring(RATIO.replace('<m:oMath>', f'<m:oMath {NS}>', 1)))
    paragraph.add_run(' (newsvendor)')
    document.add_paragraph('No formula here')
    document.save(tmp_path / 'notes.docx')
    items, _ = extract_docx(tmp_path / 'notes.docx')
    assert [item['content'] for item in items] == ['Critical ratio: Q^∗=\\frac{R−W}{R−S} (newsvendor)', 'No formula here']


@pytest.mark.parametrize('office, line', [
    ('<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub><m:r><m:t>i=1</m:t></m:r></m:sub><m:sup><m:r><m:t>n</m:t></m:r></m:sup><m:e><m:r><m:t>x</m:t></m:r></m:e></m:nary>', '∑_{i=1}^n x'),
    ('<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e><m:r><m:t>L</m:t></m:r></m:e></m:rad>', '\\sqrt{L}'),
    ('<m:d><m:e><m:r><m:t>1−δ</m:t></m:r></m:e></m:d>', '(1−δ)'),
    ('<m:acc><m:accPr><m:chr m:val="̅"/></m:accPr><m:e><m:r><m:t>x</m:t></m:r></m:e></m:acc>', '\\bar{x}'),
    ('<m:sSubSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sub><m:r><m:t>i</m:t></m:r></m:sub><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSubSup>', 'x_i^2'),
    ('<m:m><m:mr><m:e><m:r><m:t>1</m:t></m:r></m:e><m:e><m:r><m:t>0</m:t></m:r></m:e></m:mr><m:mr><m:e><m:r><m:t>0</m:t></m:r></m:e><m:e><m:r><m:t>1</m:t></m:r></m:e></m:mr></m:m>', '1 , 0 ; 0 , 1'),
])
def test_a_formula_keeps_its_meaning_on_one_line(office, line):
    assert formula(etree.fromstring(f'<m:oMath {NS}>{office}</m:oMath>')) == line
