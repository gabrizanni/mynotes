"""The words of PowerPoint and Word files that python-pptx and python-docx pass over without a word.

PowerPoint keeps a text box that holds a formula inside `mc:AlternateContent`: the whole box was lost, words included,
and in a real deck of statistics that was half of the text. Shapes in a group, SmartArt and the formulas of Word were lost too.
"""
from __future__ import annotations

from copy import deepcopy
import unicodedata

from docx.oxml.ns import qn
from lxml import etree

MC = '{http://schemas.openxmlformats.org/markup-compatibility/2006}'
A = '{http://schemas.openxmlformats.org/drawingml/2006/main}'
P = '{http://schemas.openxmlformats.org/presentationml/2006/main}'
M = '{http://schemas.openxmlformats.org/officeDocument/2006/math}'
DIAGRAM = '/diagramData'
ACCENTS = {'\u0302': 'hat', '\u0304': 'bar', '\u0305': 'bar', '\u0303': 'tilde', '\u0307': 'dot', '\u20d7': 'vec'}


def _plain(text):
    """The slanted letters of a formula, 𝑄, as the letters they are."""
    return ''.join(unicodedata.normalize('NFKC', c) if '\U0001d400' <= c <= '\U0001d7ff' or c == '\u210e' else c for c in text or '')


def formula(node):
    """A formula of Office on one line, as LaTeX where the order alone would not tell: a fraction, a root, an index."""
    def part(name):
        found = node.find(M + name)
        return ''.join(map(formula, found)) if found is not None else ''
    def option(name, default=''):
        found = node.find(f'{M}{kind}Pr/{M}{name}')
        return default if found is None else found.get(M + 'val', '')
    def index(sign, text):
        return f'{sign}{{{text}}}' if len(text) > 1 else sign + text if text else ''
    if not isinstance(node.tag, str):
        return ''
    kind = etree.QName(node).localname
    if kind == 't':
        return _plain(node.text)
    if kind.endswith('Pr'):
        return ''
    if kind == 'f':
        return f"\\frac{{{part('num')}}}{{{part('den')}}}" if option('type') != 'noBar' else f"\\binom{{{part('num')}}}{{{part('den')}}}"
    if kind in {'sSub', 'sSup', 'sSubSup'}:
        return part('e') + index('_', part('sub')) + index('^', part('sup'))
    if kind == 'sPre':
        return '{}' + index('_', part('sub')) + index('^', part('sup')) + part('e')
    if kind == 'rad':
        return f"\\sqrt{'[' + part('deg') + ']' if part('deg') else ''}{{{part('e')}}}"
    if kind == 'nary':
        return option('chr', '∫') + index('_', part('sub')) + index('^', part('sup')) + ' ' + part('e')
    if kind == 'd':
        return option('begChr', '(') + option('sepChr', '|').join(''.join(map(formula, e)) for e in node.findall(M + 'e')) + option('endChr', ')')
    if kind == 'func':
        return part('fName') + ' ' + part('e')
    if kind == 'acc':
        return f"\\{ACCENTS.get(option('chr', chr(0x302)), 'hat')}{{{part('e')}}}"
    if kind == 'bar':
        return f"\\{'overline' if option('pos') == 'top' else 'underline'}{{{part('e')}}}"
    if kind == 'limLow':
        return part('e') + index('_', part('lim'))
    if kind == 'limUpp':
        return part('e') + index('^', part('lim'))
    if kind == 'm':
        return ' ; '.join(' , '.join(''.join(map(formula, e)) for e in row.findall(M + 'e')) for row in node.findall(M + 'mr'))
    if kind == 'eqArr':
        return ' ; '.join(''.join(map(formula, e)) for e in node.findall(M + 'e'))
    return ''.join(map(formula, node))


def _slide_paragraph(paragraph):
    words = []
    for node in paragraph:
        if node.tag in {A + 'r', A + 'fld'}:
            words.append(''.join(t.text or '' for t in node.findall(A + 't')))
        elif node.tag == A + 'br':
            words.append('\v')
        else:  # a14:m, which holds the formula.
            words.extend(formula(math) for math in node.iter(M + 'oMath'))
    return ''.join(words)


def shape_text(shape):
    """The text of a shape, with its formulas. A group has none of its own: `shapes` gives what is in it."""
    if etree.QName(shape._element).localname == 'grpSp':
        return ''
    if next(shape._element.iter(M + 'oMath'), None) is None:
        return shape.text.strip() if hasattr(shape, 'text') else ''
    return '\n'.join(_slide_paragraph(p) for p in shape._element.iter(A + 'p')).strip()


def shapes(slide):
    """Every shape of a slide in reading order, also those PowerPoint wraps for older versions and those in a group."""
    from pptx.shapes.shapetree import SlideShapes
    tree = deepcopy(slide.shapes._spTree)
    for wrapper in list(tree.iter(MC + 'AlternateContent')):
        choice, parent = wrapper.find(MC + 'Choice'), wrapper.getparent()
        if parent is None or etree.QName(parent).localname not in {'spTree', 'grpSp'}:
            continue
        for node in list(choice if choice is not None else ()):
            wrapper.addprevious(node)
        parent.remove(wrapper)
    for ink in list(tree.iter(P + 'contentPart')):  # Signs drawn with the pen: no words, and python-pptx stops at them.
        ink.getparent().remove(ink)
    def inside(items):
        for shape in items:
            yield shape
            if etree.QName(shape._element).localname == 'grpSp':
                yield from inside(shape.shapes)
    return inside(SlideShapes(tree, slide))


def smartart(slide):
    """The words of each SmartArt: they are in a file of their own."""
    for relation in slide.part.rels.values():
        if relation.reltype.endswith(DIAGRAM) and not relation.is_external:
            root = etree.fromstring(relation.target_part.blob, etree.XMLParser(resolve_entities=False, no_network=True))
            words = [''.join(t.text or '' for t in p.iter(A + 't')).strip() for p in root.iter(A + 'p')]
            if any(words):
                yield '\n'.join(filter(None, words))


def paragraph_text(paragraph):
    """The text of a Word paragraph, with its formulas."""
    if next(paragraph._element.iter(M + 'oMath'), None) is None:
        return paragraph.text
    def read(node):
        for child in node:
            if child.tag == M + 'oMath':
                yield formula(child)
            elif child.tag == qn('w:t'):
                yield child.text or ''
            elif child.tag in {qn('w:tab'), qn('w:br')}:
                yield ' '
            elif child.tag in {qn('w:r'), qn('w:hyperlink'), qn('w:ins'), qn('w:smartTag'), qn('w:sdt'), qn('w:sdtContent'), M + 'oMathPara'}:
                yield from read(child)
    return ''.join(read(paragraph._element))
