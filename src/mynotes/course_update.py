"""One cumulative Word transaction with conservative three-way preservation."""
from __future__ import annotations

from collections import Counter
from contextlib import ExitStack
from copy import deepcopy
from difflib import SequenceMatcher
import hashlib
from itertools import islice, takewhile
import json
from pathlib import Path
import re
import sqlite3
import unicodedata
import uuid

from docx import Document
from docx.oxml.ns import qn
from lxml import etree

from . import whole_lesson, word_look
from .lesson_registry import another_lesson, assert_generation_allowed, former_lectures, identities
from .publication import CourseWordMissing, CourseWordNotWritable, CourseWordUnreadable
from .published_lessons import baseline_index, index_path as _index_path
from .review_points import collecting, degrade, drain, summary
from .utils import atomic_bytes_write, atomic_json_write, file_sha256, now_compact_utc, read_state, replace_word, temporary_beside
from .workflow import WorkflowState, _generation_lock, parse_lecture_id

# Another lesson was approved first, or the student wrote in the Word: trying again never works, resuming does.
OUTDATED = ('PREVIEW_OUTDATED: Intanto il Word del corso o gli appunti sono cambiati. Premi «Riprendi» per preparare di nuovo le pagine: '
            'gli appunti sono salvati e non costa nulla. Il Word è rimasto com’era.')


def _section(document, lecture):
    from .publication import _boundaries
    bounds = _boundaries(document, lecture)
    return list(document._body._element)[bounds[0]:bounds[1]+1] if bounds else []


def _marked(document, lecture):
    """False when the hidden marks of a lesson no longer say where it begins and ends: copied twice, or one deleted."""
    from .publication import PublicationError, _boundaries
    try:
        _boundaries(document, lecture)
        return True
    except PublicationError:
        return False


def _outer_first(document, lectures):
    """The lessons in the order of the Word: one that was dragged inside another comes after it."""
    from .publication import _boundaries
    def place(lecture):
        bounds = _boundaries(document, lecture) if _marked(document, lecture) else None
        return bounds[0] if bounds else float('inf')
    return sorted(lectures, key=place)


HOLDS = ('w:drawing', 'w:pict', 'w:object', 'w:footnoteReference', 'w:endnoteReference', 'm:oMath')
MARK = re.compile(r'\s*MYNOTES (START|END) (\S+)\s*')


def _drop_empty_marks(document, lecture, proof):
    """Take away the marks of a lesson that hold nothing: who deletes a lesson, or one of two copies, cannot see them."""
    rows = []
    for node in document._body._element:
        text = ''.join(part.text or '' for part in node.iter(qn('w:t'), qn('w:delText')))
        if text.strip() or node.tag == qn('w:tbl') or next(node.iter(*map(qn, HOLDS)), None) is not None:
            rows.append((node, text, MARK.fullmatch(text) if node.tag == qn('w:p') else None))
    own = [mark[1] for _, _, mark in rows if mark and mark[2] == lecture]
    alone = proof() if len(set(own)) == 1 else None
    ours = alone and {''.join(part.text or '' for part in node.iter(qn('w:t'))) for node in _section(Document(alone), lecture)}
    for index, (node, _, mark) in enumerate(rows):
        if mark and mark[2] == lecture:
            beside = takewhile(lambda row: not row[2], rows[index + 1:] if mark[1] == 'START' else reversed(rows[:index]))
            # A mark left alone may be beside other text of the student: it goes when nothing of the lesson is there.
            if not any(ours is None or text in ours for _, text, _ in beside):
                node.getparent().remove(node)


def _length(nodes):
    return sum(len(re.findall(r'\w+', ''.join(node.itertext()))) for node in nodes)


def _part(document, kind):
    """The XML of a part of this Word, such as its comments; an empty one when there is none."""
    part = next((rel.target_part for rel in document.part.rels.values() if rel.reltype.endswith('/' + kind)), None)
    return etree.Element(kind) if part is None else etree.fromstring(part.blob)


def _own_comments(document, nodes=None):
    """{id: text} of the comments MyNotes wrote, in these nodes only if given: reading and deleting them changes no notes."""
    there = None if nodes is None else {mark.get(qn('w:id')) for node in nodes for mark in node.iter(qn('w:commentReference'))}
    return {row.get(qn('w:id')): ' '.join(''.join(text.text or '' for text in row.iter(qn('w:t'))).split())
            for row in _part(document, 'comments') if row.get(qn('w:author')) == 'MyNotes' and (there is None or row.get(qn('w:id')) in there)}


LOOK = {**dict.fromkeys(('b', 'i', 'u', 'strike', 'dstrike', 'highlight', 'color', 'vertAlign', 'sz', 'caps', 'smallCaps', 'rStyle',
                         'vanish', 'spacing'), ('val',)),
        'shd': ('fill',), 'rFonts': ('ascii',)}
PLACE = {'pStyle': ('val',), 'jc': ('val',), 'pageBreakBefore': ('val',), 'ind': ('left', 'right', 'firstLine', 'hanging'), 'shd': ('fill',)}
# What a program writes by itself, or leaves out, when it saves a file: the same as nothing.
PLAIN = {**dict.fromkeys(('pageBreakBefore', 'caps', 'smallCaps', 'vanish'), word_look.OFF), 'spacing': {'', '0'},
         'jc': {'left', 'start'}, 'shd': {'', 'auto'}, 'pStyle': {'normal'}}
# A student cannot give a bookmark a name that starts with "_": programs make those. Only _Ref is behind a cross reference of the student.
AUTOMATIC = re.compile('_(?!Ref)')
# A change that waits to be accepted or refused: that choice is the student's.
TRACKED = {'ins', 'del', 'moveFrom', 'moveTo', 'cellIns', 'cellDel', 'cellMerge', 'numberingChange',
           *(kind + 'PrChange' for kind in ('r', 'p', 'tbl', 'tr', 'tc', 'sect'))}
MATH = '{http://schemas.openxmlformats.org/officeDocument/2006/math}'
RELATED = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'


def _look(node, properties, names, styles):
    """The formatting a student can add: bold, highlight, the colour of a cell…"""
    found = node.find(qn('w:' + properties))
    found = {} if found is None else {child.tag: child for child in found}
    def value(name, chosen, key):
        said = chosen.get(qn('w:' + key)) or ''
        if name in {'pStyle', 'rStyle'}:
            return styles.get(said, (said,))[0]
        return '' if said in {'1', 'true', 'on'} else said  # Word writes a plain "yes" in several ways.
    rows = [(name, *(value(name, chosen, key) for key in keys)) for name, keys in names.items() if (chosen := found.get(qn('w:' + name))) is not None]
    return tuple(row for row in rows if row[1] not in PLAIN.get(row[0], ()))


def _styles(document):
    """{id: (name, its list)}. Each program gives the styles its own ids, also in the language of its menus."""
    rows = {row.get(qn('w:styleId')): row for row in document.styles.element.iterchildren(qn('w:style'))}
    def value(row, name):
        found = row.find(name)
        return None if found is None else found.get(qn('w:val'))
    def numbered(row):
        for _ in rows:  # As many steps as there are styles: a chain that goes round ends too.
            if row is None or (found := row.find(f'{qn("w:pPr")}/{qn("w:numPr")}')) is not None:
                return None if row is None else found
            row = rows.get(value(row, qn('w:basedOn')))
    return {key: ((value(row, qn('w:name')) or key or '').casefold(), numbered(row)) for key, row in rows.items()}


def _lists(document):
    """{list: {level: its kind}}. A program that saves the file can give the lists other numbers."""
    root = _part(document, 'numbering')
    def value(node, name):
        found = node.find(qn('w:' + name))
        return None if found is None else found.get(qn('w:val'))
    kinds = {row.get(qn('w:abstractNumId')): {level.get(qn('w:ilvl')): 'bullets' if value(level, 'numFmt') == 'bullet' else 'numbers'
                                              for level in row.iterchildren(qn('w:lvl'))} for row in root.iterchildren(qn('w:abstractNum'))}
    return {row.get(qn('w:numId')): kinds.get(value(row, 'abstractNumId'), {}) for row in root.iterchildren(qn('w:num'))}


def _line(node, styles, lists):
    """How a paragraph is marked, when it is in a list, and the section that ends with it."""
    properties = node.find(qn('w:pPr'))
    if properties is None:
        return []
    def value(parent, name, default=''):
        found = None if parent is None else parent.find(qn('w:' + name))
        return default if found is None else found.get(qn('w:val')) or default
    direct, inherited = properties.find(qn('w:numPr')), styles.get(value(properties, 'pStyle'), (None, None))[1]
    number = value(direct, 'numId') or value(inherited, 'numId')
    level = value(direct, 'ilvl') or value(inherited, 'ilvl', '0')
    rows = [('list', lists[number].get(level, ''), level)] if number in lists else []
    section = properties.find(qn('w:sectPr'))
    if section is not None:
        page = section.find(qn('w:pgSz'))
        rows.append(('section', value(section, 'type', 'nextPage'), 'portrait' if page is None else page.get(qn('w:orient')) or 'portrait'))
    return rows


class _Size(tuple):
    """The size of a picture: the same when it differs by less than a millimetre, as programs round it."""
    def __eq__(self, other): return isinstance(other, _Size) and all(abs(a - b) < 36000 for a, b in zip(self, other))
    def __ne__(self, other): return not self == other
    def __hash__(self): return 0


def _tracked(node):
    """The changes that wait in the properties of a paragraph, a run, a table or one of its cells."""
    properties = node.find(node.tag + 'Pr')
    return [] if properties is None else [name for inner in properties.iter() if isinstance(inner.tag, str)
                                          and (name := inner.tag.rsplit('}', 1)[-1]) in TRACKED]


def _formula(node):
    if node.tag == MATH + 't':
        return ''.join(unicodedata.normalize('NFKC', node.text or '').split())
    inner = ''.join(_formula(child) for child in node if isinstance(child.tag, str) and not child.tag.endswith('Pr'))
    name = node.tag.rsplit('}', 1)[-1]
    return inner if name in {'r', 'oMath', 'oMathPara'} else f'{name}({inner})'


def _signature(element, document, own, known=None):
    """What the reader sees of one paragraph or table.

    Opening the file and saving it makes Word rewrite nearly all of the XML: identifiers,
    redundant properties, namespaces, how the text is cut into runs. None of that is an edit.
    """
    styles, lists = known or (_styles(document), _lists(document))
    if element.tag == qn('w:p') and next(element.iter(*map(qn, HOLDS), qn('w:commentReference')), None) is None:
        if mark := MARK.fullmatch(''.join(text.text or '' for text in element.iter(qn('w:t'), qn('w:delText')))):
            return ('mark', *mark.groups()), *_line(element, {}, {})
    seen = []
    def add(kind, value, look=()):
        if kind == 'text' and seen and seen[-1][0] == 'text' and seen[-1][2] == look:
            value = seen.pop()[1] + value
        if value or kind != 'text':
            seen.append((kind, value, look))
    def linked(node):
        """Pictures, ink and links by what they contain: Word renames them."""
        for key, value in node.attrib.items():
            if key.startswith(RELATED):
                rel = document.part.rels.get(value)
                add('linked', value if rel is None else rel.target_ref if rel.is_external else hashlib.sha256(rel.target_part.blob).hexdigest())
    def visit(node, look=()):
        if not isinstance(node.tag, str):
            return
        name = node.tag.rsplit('}', 1)[-1]
        for waiting in [name] * (name in TRACKED) + (_tracked(node) if name in {'p', 'r', 'tbl', 'tr', 'tc'} else []):
            add('tracked', waiting)
        if node.tag.startswith(MATH):
            add('formula', _formula(node))
        elif name in {'p', 'tbl', 'tr', 'tc'}:
            look_of = () if name == 'tr' else _look(node, name + 'Pr', PLACE, styles)  # Word aligns the rows of a centred table.
            if name == 'p' and node.find(MATH + 'oMathPara') is not None:
                look_of = tuple(row for row in look_of if row != ('jc', 'center'))  # LibreOffice centres a formula on its own line.
            add(name, look_of)
            for row in _line(node, styles, lists) if name == 'p' else ():
                add(*row)
            for child in node: visit(child)
            add('/' + name, '')
        elif name == 't':
            add('text', node.text or '', look)
        elif name in {'tab', 'br', 'cr', 'noBreakHyphen', 'sym'}:
            add('text', {'tab': '\t', 'noBreakHyphen': '-'}.get(name, '\n'), look)
        elif name in {'commentReference', 'footnoteReference', 'endnoteReference'}:
            if name != 'commentReference' or node.get(qn('w:id')) not in own:
                add(name, '')
        elif name == 'bookmarkStart':
            if not AUTOMATIC.match(node.get(qn('w:name')) or '_'):
                add(name, node.get(qn('w:name')))
        elif name == 'extent':
            add(name, _Size(int(node.get(side) or 0) for side in ('cx', 'cy')))
        elif not name.endswith('Pr') and name not in {'delText', 'lastRenderedPageBreak'}:
            if name in {'drawing', 'pict', 'object'}:
                add(name, '')
            linked(node)
            look = _look(node, 'rPr', LOOK, styles) if name == 'r' else look
            for child in node: visit(child, look)
    visit(element)
    return tuple(seen)


def _signatures(nodes, document, own):
    known = _styles(document), _lists(document)
    return [_signature(node, document, own, known) for node in nodes]


def _seen(row):
    """Without what has nothing to read, such as the end of a bookmark between two paragraphs."""
    return [signature for signature in row if signature]


def _edits(before, after):
    return [(a, b, c, d) for tag, a, b, c, d in SequenceMatcher(None, before, after, autojunk=False).get_opcodes() if tag != 'equal']


def _overlap(a, b, c, d):
    if a == b and c == d:
        return a == c
    if a == b:
        return c < a < d
    if c == d:
        return a < c < b
    return max(a, c) < min(b, d)


def _merge_text(base, personal, generated):
    # Token-level diff3 retains independent additions even inside a rewritten
    # paragraph. Overlapping contradictory edits are left for source review.
    import re
    a, b, c = [re.findall(r'\s+|\S+', value) for value in (base, personal, generated)]
    user, writer = _edits(a, b), _edits(a, c)
    if any(_overlap(i, j, x, y) and ((i, j) != (x, y) or b[k:l] != c[z:w]) for i, j, k, l in user for x, y, z, w in writer):
        return None
    combined = [(i, j, c[k:l]) for i, j, k, l in writer]
    for i, j, k, l in user:
        if not any(i == x and j == y and b[k:l] == c[z:w] for x, y, z, w in writer):
            combined.append((i, j, b[k:l]))
    result = list(a)
    for i, j, replacement in sorted(combined, reverse=True):
        result[i:j] = replacement
    return ''.join(result)


def _plain_text(node):
    ns = {'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
    if not node.tag.endswith('}p') or etree.XPath('.//w:drawing|.//w:fldChar|.//w:hyperlink|.//m:oMath', namespaces={**ns, 'm': 'http://schemas.openxmlformats.org/officeDocument/2006/math'})(node):
        return None
    return ''.join(etree.XPath('.//w:t/text()', namespaces=ns)(node))


def _only_words(before, after):
    """True when a student changed nothing but words: a comment, a footnote, a highlight or a new line has no place in rewritten text."""
    shape = lambda row: [(kind, value.count('\n') + value.count('\t') if kind == 'text' else value, look) for kind, value, look in row]
    return shape(before) == shape(after)


def _same_words(before, after):
    """True when a student changed nothing but the look of a paragraph: its place on the page, a bold, a highlight."""
    rest = lambda row: [(kind, [part for part in value if part[0] == 'pStyle'] if kind == 'p' else value, look) for kind, value, look in row if kind != 'text']
    text = lambda row: ''.join(value for kind, value, _ in row if kind == 'text')
    paragraphs = all(row and row[0][0] == 'p' for row in (before, after))
    return paragraphs and rest(before) == rest(after) and text(before) == text(after)


def _by_student(before, after):
    """What the student changed, as opcodes. If it is only the look, every paragraph is still in its place: of two with the same words none is taken for the other."""
    if len(before) == len(after) and all(one == two or _same_words(one, two) for one, two in zip(before, after)):
        return [('equal' if one == two else 'replace', i, i + 1, i, i + 1) for i, (one, two) in enumerate(zip(before, after))]
    return SequenceMatcher(None, before, after, autojunk=False).get_opcodes()


def _pairs(before, after):
    """[(i, k)] of the paragraphs that read the same in two versions with the same text."""
    return list(zip(*([index for index, row in enumerate(rows) if row] for rows in (before, after))))


def _reframed(before, after, frames, pairs):
    """{(i, k): what the student changed there in the space, the borders, the columns…}. `frames`: of the two Words."""
    rows = {(i, k): word_look.changed(before[i], after[k], *frames) for i, k in pairs if 'MYNOTES ' not in ''.join(before[i].itertext())}
    return {pair: found for pair, found in rows.items() if found}


def _everywhere(framed, pairs, nodes, frames):
    """What the student changed in every paragraph of a style, such as the space between the lines of the whole lesson: the new ones get it too."""
    alike = {}
    for i, k in pairs:
        if nodes[k].tag == qn('w:p') and 'MYNOTES ' not in ''.join(nodes[k].itertext()):
            alike.setdefault(frames.name(nodes[k]), []).append([row[:3] for row in framed.get((i, k), ())])
    first = {row[:3]: row for (_, k), found in framed.items() if nodes[k].tag == qn('w:p') for row in found}
    return {key: row for key, row in first.items() if len(alike.get(key[0], ())) > 1 and all(key in found for found in alike[key[0]])}


def _heir(index, base, generated, a, c, operation):
    """The new paragraph or table that takes the place of an old one: the only one of its kind there, or the only one with half of its words."""
    x, y, z, w = operation
    kind = lambda row: (row[0][0], [part for part in row[0][1] if part[0] == 'pStyle']) if row and row[0][0] in {'p', 'tbl'} else None
    if (mine := kind(a[index])) is None:
        return None
    old, new = [i for i in range(x, y) if kind(a[i]) == mine], [n for n in range(z, w) if kind(c[n]) == mine]
    if len(old) > 1 or len(new) > 1 or mine[0] == 'p':
        bags = {node: Counter(re.findall(r'\w+', ' '.join(text.text or '' for text in node.iter(qn('w:t'))))) for node in (*base[x:y], *generated[z:w])}
        def like(i, n):
            left, right = bags[base[i]], bags[generated[n]]
            return 4 * (left & right).total() >= left.total() + right.total() > 0
        new = [n for n in new if like(index, n)]
        old = [i for i in old if len(new) == 1 and like(i, new[0])]
    return new[0] - z if len(new) == len(old) == 1 else None


def _set_text(node, text):
    # Keep the generated paragraph/run formatting for unchanged portions.
    elements = etree.XPath('.//w:t', namespaces={'w': 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'})(node)
    if not elements:
        return False
    old = ''.join(element.text or '' for element in elements)
    edits = _edits(list(old), list(text))
    for a, b, c, d in reversed(edits):
        spans = []; position = 0
        for element in elements:
            value = element.text or ''; spans.append((element, position, position+len(value), value)); position += len(value)
        first = next((index for index, (_, start, end, _) in enumerate(spans) if start <= a <= end), len(spans)-1)
        for index, (element, position, end, value) in enumerate(spans):
            if index < first or (position >= b and index != first): continue
            start = min(len(value), max(0, a-position)); stop = min(len(value), max(start, b-position))
            element.text = value[:start] + (text[c:d] if index == first else '') + value[stop:]
            element.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
    return True


def _numbered(node):
    """(the style, the list) of a paragraph that says itself in which list it is, or (None, None)."""
    properties = node.find(qn('w:pPr')) if node.tag == qn('w:p') else None
    style, number = (None, None) if properties is None else (properties.find(qn('w:pStyle')), properties.find(f'{qn("w:numPr")}/{qn("w:numId")}'))
    return (None, None) if style is None or number is None else (style.get(qn('w:val')), number.get(qn('w:val')))


def _one_list(result, current, generated):
    """The overview has rows of the Word and new ones, each with the list of its own file: Word would count from 1 again."""
    style, new = next((row for row in map(_numbered, generated) if row[0] == 'MyNotesListNumber'), (None, None))
    old = next((number for name, number in map(_numbered, current) if name == style), None) if style else None
    if old is None:
        return result
    result = [deepcopy(node) if _numbered(node) == (style, new) else node for node in result]
    for node in result:
        if _numbered(node) == (style, new):
            node.find(f'.//{qn("w:numId")}').set(qn('w:val'), old)
    return result


def _split(old, new, place):
    """True when what is missing of a paragraph in the new one is in another beside it: its look would stay on half of it."""
    words = lambda node: Counter(re.findall(r'\w+', _plain_text(node) or ''))
    gone = words(old) - words(new[place])
    return any(2 * (gone & words(node)).total() > gone.total() > 2 for index, node in enumerate(new) if index != place)


LOST = 'Look without a place'


def merge_section(base, current, generated, base_doc, current_doc, generated_doc, said=()):
    """Return merged elements or a concrete conflict; never discard user changes.

    `said`: other comments that MyNotes wrote for this lesson. One with another text was changed by the student.
    """
    ours = _own_comments(base_doc, base)
    kept = {key for key, text in _own_comments(current_doc, current).items() if text in {*ours.values(), *said}}
    a, b, c = _signatures(base, base_doc, ours), _signatures(current, current_doc, kept), _signatures(generated, generated_doc, _own_comments(generated_doc))
    student = _by_student(a, b)
    if untouched := _seen(a) == _seen(b):
        pairs = _pairs(a, b)
    else:
        pairs = [(i + step, k + step) for tag, i, j, k, _ in student if tag == 'equal' for step in range(j - i) if a[i + step]]
    frames = word_look.Frames(base_doc), word_look.Frames(current_doc)
    framed = _reframed(base, current, frames, pairs)
    if untouched and not framed:
        return generated, []
    if b == c:
        return current, []
    writer = _edits(a, c)
    user = [part for tag, i, j, k, l in student if tag != 'equal' for part in (
        [(i + step, i + step + 1, k + step, k + step + 1) for step in range(j - i)]
        if j - i == l - k and all(map(_same_words, a[i:j], b[k:l])) else [(i, j, k, l)])]
    operations = [(i, j, list(generated[k:l])) for i, j, k, l in writer]
    preserved = []
    def reframe(node, i, k):
        for row in _reframed(base, current, frames, [(i, k)]).get((i, k), ()): row[3](node)
    def conflict(i, j, k, l, overlaps):
        text = lambda nodes: '\n'.join(''.join(etree.XPath('.//w:t/text()', namespaces={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'})(n)) for n in nodes)
        return None, [{'from': i, 'to': j, 'reason': 'Personal and generated changes overlap; current lesson retained for source-grounded reconciliation.',
                       'baseline_text': text(base[i:j]), 'current_text': text(current[k:l]),
                       'proposed_text': text([node for x,y,z,w in overlaps for node in generated[z:w]]),
                       'source_content_only': True}]
    looks = [lambda run, names=_styles(document): _look(run, 'rPr', LOOK, names) for document in (base_doc, current_doc)]
    for i, j, k, l in user:
        overlaps = [(x, y, z, w) for x, y, z, w in writer if _overlap(i, j, x, y)]
        if overlaps and untouched:
            continue  # The end of a bookmark that a program put there.
        if overlaps:
            # A historical renderer may replace an entire XML section while
            # retaining a paragraph's exact words. That uniquely unchanged
            # paragraph is a deterministic anchor for the user's text/format
            # additions, even though old/new paragraph styles differ. Never
            # guess a corresponding paragraph from fuzzy topic similarity.
            if len(overlaps) == 1 and j-i == l-k == 1:
                x, y, z, w = overlaps[0]
                original_text = _plain_text(base[i])
                personal_text = _plain_text(current[k])
                matches = [offset for offset, node in enumerate(generated[z:w])
                           if original_text and _plain_text(node) == original_text]
                if personal_text is not None and len(matches) == 1:
                    replacement = next((nodes for left, right, nodes in operations if (left, right) == (x, y)), None)
                    if replacement is not None:
                        replacement[matches[0]] = deepcopy(current[k])
                        preserved.append({'from': i, 'to': j, 'reason': 'Unique unchanged paragraph across renderer styles'})
                        continue
            if len(overlaps) == 1 and j-i == l-k == 1:
                x, y, z, w = overlaps[0]
                if _same_words(a[i], b[k]):  # Only its look is the student's: it goes on the new words, or everything stays.
                    replacement = next((nodes for left, right, nodes in operations if (left, right) == (x, y)), None)
                    place = _heir(i, base, generated, a, c, overlaps[0])
                    if place is not None and _split(base[i], generated[z:w], place): place = None
                    if replacement is not None and place is not None and all(_plain_text(node) is not None for node in (base[i], current[k], generated[z+place])):
                        node = deepcopy(generated[z+place])
                        if word_look.give_words(base[i], current[k], node, *looks):
                            for name in {part[0] for part in {*a[i][0][1]} ^ {*b[k][0][1]}}:
                                word_look.put_like(node, name, current[k])
                            reframe(node, i, k)
                            replacement[place] = node
                            preserved.append({'from': i, 'to': j, 'reason': 'Look'}); continue
                elif (i, j) == (x, y) and w-z == 1 and _only_words(a[i], b[k]) and not word_look.words_changed(base[i], current[k], *looks):
                    values = [_plain_text(node) for node in (base[i], current[k], generated[z])]
                    if all(value is not None for value in values):
                        text = _merge_text(*values)
                        if text is not None:
                            node = deepcopy(generated[z])
                            if _set_text(node, text):
                                reframe(node, i, k)
                                operations = [op for op in operations if op[:2] != (x, y)]
                                operations.append((i, j, [node])); preserved.append({'from': i, 'to': j}); continue
            return conflict(i, j, k, l, overlaps)
        operations.append((i, j, list(current[k:l]))); preserved.append({'from': i, 'to': j})
    if framed:
        wide = _everywhere(framed, pairs, current, frames[1])
        cells = {row[:3] for (_, k), found in framed.items() if current[k].tag == qn('w:tbl') for row in found}
        for _, _, nodes in operations if wide else ():
            for place, node in enumerate(nodes):
                if any(node is new for new in generated):
                    nodes[place] = deepcopy(node)
                    for part in nodes[place].iter(qn('w:p')):
                        for (style, what, value), row in wide.items():
                            if frames[1].name(part) == style and (part is nodes[place] or (style, what, value) in cells): row[3](part)
        for (i, k), found in framed.items():
            operation = next((row for row in writer if row[0] <= i < row[1]), None)
            left = [row for row in found if row[:3] not in wide]
            if operation is None or not left:
                continue  # Not written again: it comes from the Word of the student, below.
            nodes, place = next(nodes for x, y, nodes in operations if (x, y) == operation[:2]), _heir(i, base, generated, a, c, operation)
            if place is not None:
                nodes[place] = deepcopy(nodes[place])
            # A space or a width without a place never stops a lesson: the new text comes out, and the student is told.
            lost = place is None or [row for row in left if row[3](nodes[place]) is False]
            preserved.append({'from': i, 'to': i+1, 'reason': LOST if lost else 'Look'})
    result = list(base)
    # Unchanged base elements are taken from current, whose relationships exist
    # in generated_doc (it was opened from the current Word).
    for tag, i, j, k, l in student:
        if tag == 'equal': result[i:j] = current[k:l]
    for i, n, size in SequenceMatcher(None, a, c, autojunk=False).get_matching_blocks():
        result[i:i+size] = map(word_look.under_table, result[i:i+size], base[i:i+size], generated[n:n+size])
    for i, j, replacement in sorted(operations, key=lambda op: (op[0], op[1]), reverse=True):
        result[i:j] = replacement
    return _one_list(result, current, generated), preserved


def _retire_old_numbers(workspace, lectures, code, current, generated):
    """Take out of the Word the sections these lessons had under another number. One edited by hand stays, and it is said."""
    from . import publication as pub
    from .published_lessons import lessons_in, published_lessons
    published, retired = published_lessons(workspace), []
    for lecture, old in [(lecture, old) for lecture in lectures for old, taken in former_lectures(workspace, lecture).items() if not taken]:
        if old not in published:
            continue
        if not old.startswith(code + '-L'):  # Another course: its Word is not written here, and may have been studied from.
            before, number = parse_lecture_id(old)
            if (word := published[old][1]) and old in lessons_in(word):
                name = next((row['name'] for row in workspace.configuration_store().load()['courses'] if row['code'] == before), before)
                degrade(pub.PublicationError('The notes are also in the Word of the former course: ' + old), 'old_course_kept',
                        f'Gli appunti di questa lezione sono ancora anche nel Word di «{name}», alla lezione {number}: era in quel corso quando li hai chiesti. '
                        'Se lì non ti servono, cancellali da quel Word.')
            continue
        if not _marked(current, old) or _section(current, old):
            if not (_marked(current, old) and _marked(generated, old)) or _edited(workspace, code, old, current):
                number = parse_lecture_id(old)[1]
                degrade(pub.PublicationError('The section of the former number has personal edits: ' + old), 'old_number_kept',
                        f'La sezione della lezione {number} ha modifiche tue, o MyNotes non può escluderlo, ed è rimasta nel Word: '
                        'copia ciò che ti serve e poi toglila.')
                continue
            bounds = pub._boundaries(generated, old)
            body = generated._body._element
            for node in list(body)[bounds[0]:bounds[1]+1]: body.remove(node)
        retired.append(old)
    return retired


OPEN = {'code': 'word_open', 'reason': 'Il Word del corso sembrava aperto mentre MyNotes lo aggiornava. Se lo è, chiudilo senza salvare e riaprilo: così vedi '
        'la versione nuova. Se lì hai modifiche non ancora salvate, prima copiale in un altro file.'}


def _older_copy(workspace, code, target, current, digest, lectures):
    """(the lessons that should be in this Word and are not, the last version of it or None), when a copy from before took its place,
    through a cloud folder for example. None: nothing says so. Lessons deleted by hand usually leave their hidden marks, and are not here.
    """
    from . import publication as pub
    from .course_restore import _rows
    rows = [row for row in _rows(workspace, code) if Path(row[1]).resolve() == target.resolve()]
    if not rows or digest in {None, rows[0][2]}:
        return None
    here = {text for paragraph in current.paragraphs if len(text := paragraph.text.strip()) > 40}
    def reads(lecture):  # A program that drops hidden text took the marks and left the lesson.
        ours = own_text(workspace, code, lecture)
        texts = [text for node in _section(Document(ours), lecture) or () if len(text := pub._plain(node).strip()) > 40] if ours else []
        return texts and 2 * sum(text in here for text in texts) > len(texts)  # One sentence can be in two lessons.
    gone = [lecture for lecture, _, _ in rows if lecture not in lectures and _marked(current, lecture) and pub._boundaries(current, lecture) is None and not reads(lecture)]
    updates = pub._transactions(workspace, target)
    before = {row.get('sha256') for row in pub.publication_history(workspace, code)} | {row.get('target_hash') for row in updates if row.get('status') == 'COMPLETED'}
    if not gone and digest not in before - {row.get('target_hash') for row in updates if row.get('status') == 'UNDONE'}:
        return None
    saved = (_found(workspace, row.get('candidate'), rows[0][2]) for row in updates if row.get('target_hash') == rows[0][2])
    return gone, next(filter(None, saved), None)


def _say_older(gone, kept):
    from . import publication as pub
    numbers = [str(parse_lecture_id(lecture)[1]) for lecture in sorted(gone)]
    one, named = len(numbers) == 1, ' e '.join(filter(None, (', '.join(numbers[:-1]), *numbers[-1:])))
    degrade(pub.PublicationError('An older copy of the course Word came back'), 'older_word', ' '.join(filter(None, (
        f'Nel Word del corso non {"c’è più la lezione" if one else "ci sono più le lezioni"} {named}:' if gone else
        'Il Word del corso non era più quello lasciato da MyNotes, ma una versione di prima:',
        'forse era aperto in Word durante un aggiornamento e poi è stato salvato, oppure OneDrive o iCloud ha rimesso una copia vecchia.',
        kept and 'L’ultima versione scritta da MyNotes è nella Cronologia del corso.',
        'Se dopo avevi fatto altre modifiche, cercale tra le versioni precedenti del file nel tuo cloud.',
        gone and f'Se {"l’hai tolta" if one else "le hai tolte"} tu, va bene così.'))))


def _found(workspace, path, digest):
    """The saved Word with that content, also when the whole workspace was moved since. None when it is not there."""
    path = Path(path or '.')
    parts = path.parts
    moved = workspace.runs_dir.joinpath(*parts[parts.index('_course_updates'):]) if '_course_updates' in parts else path
    try:
        return next((place for place in (path, moved) if place.is_file() and file_sha256(place) == digest), None)
    except OSError:
        return None


def own_text(workspace, code, lecture):
    """The Word that proves what MyNotes last wrote for a lesson, before anybody touched it. None: there is no proof.

    Only an update of that lesson proves its text. A Word that holds it for another reason, such as the update of
    another lesson or a Word that was there already, may hold the student's words too: they are never taken for ours.
    """
    from . import publication as pub
    record = baseline_index(workspace, code).get(lecture)
    if record:
        if record.get('import_receipt'):
            receipt_path=Path(record['import_receipt'])
            if (not receipt_path.resolve().is_relative_to(workspace.archives_dir.resolve())
                    or file_sha256(receipt_path)!=record.get('import_receipt_sha256')):
                raise pub.PublicationError('Generated baseline import receipt changed')
            receipt=json.loads(receipt_path.read_text());journal=Path(receipt['journal'])
            if (receipt.get('kind')!='verified_generated_baseline_import' or receipt.get('course_code')!=code
                    or lecture not in receipt.get('lectures',[]) or receipt.get('document_sha256')!=record['sha256']
                    or not journal.resolve().is_relative_to(workspace.archives_dir.resolve())
                    or file_sha256(journal)!=receipt['journal_sha256']):
                raise pub.PublicationError('Generated baseline import provenance changed')
        if found := _found(workspace, record['path'], record['sha256']):
            return found
    # The index is lost: the journal of the last update that wrote this lesson says the same.
    return next(_own_texts(workspace, code, lecture), (None, None))[0]


def _own_texts(workspace, code, lecture):
    """The same proof for each update that wrote this lesson, the last one first: (None where a Word is gone, whose notes they were)."""
    from . import publication as pub
    for transaction in pub._transactions(workspace, pub._target(pub._course(workspace.configuration_store().load(), code), workspace)):
        if transaction.get('status') != 'COMPLETED' or lecture not in transaction.get('lecture_ids', [transaction.get('lecture_id')]):
            continue
        path, digest, lesson = transaction.get('candidate', ''), transaction.get('candidate_hash'), None
        if transaction.get('lecture_ids'):  # That candidate holds the student's edits as well: what was written is apart.
            candidate = _found(workspace, path, digest)
            validation = candidate and read_state(candidate.with_suffix('.validation.json')) or {}
            path, digest = validation.get('generated_baseline'), validation.get('generated_baseline_sha256')
            lesson = validation.get('lessons', {}).get(lecture)
        yield _found(workspace, path, digest), lesson


def _of_another_lesson(workspace, code, lecture):
    """True when the text under this number was written for a lesson that has another number now, or that may have."""
    kept = (baseline_index(workspace, code).get(lecture) or {}).get('lesson') or next(_own_texts(workspace, code, lecture), (None, None))[1]
    return another_lesson(workspace, lecture, kept)


def holds_edits(workspace, code, lecture, word):
    """True when the lesson in this Word is not exactly the text that MyNotes can prove it wrote."""
    return _edited(workspace, code, lecture, Document(word))


def _said(workspace, code, lecture, current, proof):
    """The comments that MyNotes wrote for this lesson, in this version or, when one is not among them, in the ones before."""
    said = {*_own_comments(proof, _section(proof, lecture)).values()}
    if not said >= {*_own_comments(current, _section(current, lecture)).values()}:
        for path, _ in _own_texts(workspace, code, lecture):
            if path and _section(older := Document(path), lecture):
                said |= {*_own_comments(older, _section(older, lecture)).values()}
    return said


def _edited(workspace, code, lecture, current):
    if not (now := _section(current, lecture)):
        return False
    if (proof := own_text(workspace, code, lecture)) is None:
        return True
    ours = Document(proof)
    said = _said(workspace, code, lecture, current, ours)
    kept = {key for key, text in _own_comments(current, now).items() if text in said}
    then = _section(ours, lecture)
    rows = _signatures(then, ours, _own_comments(ours, then)), _signatures(now, current, kept)
    if _seen(rows[0]) != _seen(rows[1]):
        return True
    return bool(_reframed(then, now, (word_look.Frames(ours), word_look.Frames(current)), _pairs(*rows)))


def course_word(workspace, code):
    """Where the course Word is and its last known content. A Word that disappeared is never replaced by an empty one."""
    from . import publication as pub
    target = pub._target(pub._course(workspace.configuration_store().load(), code), workspace)
    state = WorkflowState(workspace.database_path)
    try: expected = state.expected_output_hash(target)
    finally: state.close()
    from .course_restore import vanished
    from .note_files import missing_place, opens_as_word
    if absent := missing_place(target):
        raise CourseWordMissing(absent)
    if target.is_file() and not opens_as_word(target):
        raise CourseWordUnreadable(f'Il Word del corso non si apre: «{target.name}»')
    if vanished(workspace, code, target):
        raise CourseWordMissing(f'Non trovo più il Word del corso: «{target.name}»')
    return target, expected


def recover_interrupted(workspace, code):
    """Undo an update that stopped halfway, so its text is not taken for the user's edits, and finish an undo.

    Returns what was settled, the most recent first.
    """
    from . import publication as pub
    target = pub._target(pub._course(workspace.configuration_store().load(), code), workspace)
    settled = []
    from .course_word_moved import follow
    try:
        follow(workspace, code, target)  # The course points to a Word that was moved.
    except (OSError, ValueError, RuntimeError):
        pass  # Busy: next time.
    for transaction in pub._transactions(workspace, target):
        try:
            if transaction.get('undo', {}).get('status') == 'PREPARED':
                settled.append(pub.finish_undo(workspace, transaction))
            elif transaction.get('status') in {'PREPARED', 'BACKED_UP', 'PUBLISHED'} and transaction.get('original_candidates'):
                settled.append(recover_course_revision(workspace, transaction))
        except (OSError, ValueError, RuntimeError):
            continue  # Still running, or changed since: leave every file as it is.
    return settled


@collecting()
def build_course_revision(workspace, lectures, *, timeout_seconds=None, rebuild=False):
    from . import publication as pub
    lectures = sorted(set(lecture.upper() for lecture in lectures), key=lambda value: parse_lecture_id(value)[1])
    if not lectures or len({parse_lecture_id(value)[0] for value in lectures}) != 1:
        raise pub.PublicationError('A cumulative update requires lessons from one course')
    for lecture in lectures:
        course_code, number = parse_lecture_id(lecture)
        assert_generation_allowed(workspace, course_code, number)
    code = parse_lecture_id(lectures[0])[0]
    course = pub._course(workspace.configuration_store().load(), code)
    # `rebuild` is the student's explicit choice to make a lost Word again: see course_restore.
    target, expected = (pub._target(course, workspace), None) if rebuild else course_word(workspace, code)
    baseline_hash = file_sha256(target) if target.is_file() else None
    def opened():
        try:
            return Document(target) if target.is_file() else pub._new_document(course, pub.effective_style(workspace.configuration_store().load(), code))
        except (KeyError, ValueError, etree.LxmlError) as error:  # A template, a file with macros, «Strict Open XML»: Word itself may open it.
            raise CourseWordUnreadable(f'Il Word del corso non si apre: «{target.name}»') from error
    current, generated = opened(), opened()
    # Existing handouts may predate the shared MyNotes style names.
    pub._configure_document(generated, pub.effective_style(workspace.configuration_store().load(), code))
    sources, conflicts, preserved, applied, points = {}, {}, {}, [], []
    for lecture in lectures:
        for document in (current, generated): _drop_empty_marks(document, lecture, lambda: own_text(workspace, code, lecture))
    payloads, fresh = {}, {}
    order = _outer_first(current, lectures)
    for lecture in order:
        path = workspace.runs_dir / lecture / 'lecture_notes.candidate.json'
        payload, pack = pub._load_candidate(workspace, lecture)
        related = set(payload.get('related_lessons', [])) - set(lectures)
        if related:
            degrade(pub.PublicationError('Related published lessons require the same coordinated revision: ' + ', '.join(sorted(related))),
                    'related_lessons', 'Alcune slide sono passate da una lezione all’altra: possibili ripetizioni con ' + ', '.join(sorted(related)) + '.')
        from .memory import candidate_style
        profile = candidate_style(workspace.configuration_store().load(), code, payload)
        limit = payload.get('request_options', {}).get('image_limit')
        if limit is None: limit = profile.get('image_limit')
        count = sum(v.get('decision') == 'include' for v in payload['notes'].get('visual_decisions', []))
        if (limit is not None and (type(limit) is not int or limit < 0 or count > limit)) or (profile.get('image_policy') == 'none' and count):
            raise pub.PublicationError('Candidate exceeds the effective image policy; review it before cumulative update')
        payloads[lecture] = (payload, pack)
        sources[lecture] = file_sha256(path)
        if not (_marked(current, lecture) and _marked(generated, lecture)):
            conflicts[lecture] = [{'code': 'marks', 'reason': 'The marks of this lesson are repeated or missing in the Word; its current text was preserved.'}]
            continue
        pub._replace_or_append(generated, payload['notes'], pack, language=profile.get('notes_language') or course.get('languages', {}).get('notes', 'en'), recap_language=profile.get('recap_language', 'it'))
        fresh[lecture] = _section(generated, lecture)
        points += drain(lecture)
    directory = workspace.runs_dir / '_course_updates' / code / uuid.uuid4().hex
    directory.mkdir(parents=True, exist_ok=True)
    raw = directory / 'generated.docx'; generated.save(raw)
    body = generated._body._element
    for lecture in order:
        if lecture in conflicts: continue
        old = _section(current, lecture)
        if not old:
            applied.append(lecture); continue
        proof = own_text(workspace, code, lecture)
        base_doc = proof and Document(proof)
        if _edited(workspace, code, lecture, current) and _of_another_lesson(workspace, code, lecture):
            conflicts[lecture] = [{'code': 'another_lesson', 'reason': 'The section of this number may be of another lesson and has personal edits; it was preserved.'}]
            merged = old
        elif whole_lesson.worse(workspace, lecture, payloads[lecture][0], *map(_length, (old, fresh[lecture]))):
            conflicts[lecture] = [{'code': whole_lesson.CODE, 'reason': whole_lesson.said(payloads[lecture][0]['notes'])}]
            merged = old
        elif base_doc is None or not _section(base_doc, lecture):
            conflicts[lecture] = [{'code': 'not_ours', 'reason': 'Existing lesson has no verified generated baseline; its current text was preserved.'}]
            merged = old
        else:
            said = _said(workspace, code, lecture, current, base_doc)
            merged, details = merge_section(_section(base_doc, lecture), old, fresh[lecture], base_doc, current, generated, said)
            # Word was open during the last update, and the student saved the text of before over it: that one is ours too.
            for path, lesson in islice(_own_texts(workspace, code, lecture), 1, 6) if merged is None else ():
                if path and _section(older := Document(path), lecture) and not another_lesson(workspace, lecture, lesson):
                    again, added = merge_section(_section(older, lecture), old, fresh[lecture], older, current, generated, said)
                    if again is not None:
                        merged, details = again, added
                        break
            if merged is None:
                conflicts[lecture] = details; merged = old
            else:
                preserved[lecture] = details; applied.append(lecture)
                if any(row.get('reason') == LOST for row in details):
                    points.append({'lecture_id': lecture, 'code': 'look_lost', 'reason': 'Avevi cambiato gli spazi, i bordi o le colonne di un punto che ora è scritto '
                                   'in un altro modo: lì è tornato l’aspetto di MyNotes. «Annulla l’ultimo aggiornamento» rimette il Word di prima.'})
                if (baseline_index(workspace, code).get(lecture) or {}).get('import_receipt') and merged is not old:
                    points.append({'lecture_id': lecture, 'code': 'imported_text_replaced', 'reason': 'Il testo di prima veniva da un Word importato. '
                                   'Se ci avevi scritto note tue prima dell’importazione, MyNotes non poteva riconoscerle: '
                                   'controlla, e se mancano «Annulla l’ultimo aggiornamento» le rimette al loro posto.'})
        for inner in order[order.index(lecture) + 1:]:  # It comes with this one, and is merged there.
            if all(any(f'MYNOTES {side} {inner}' in pub._plain(node) for node in merged) for side in ('START', 'END')):
                for node in _section(generated, inner): body.remove(node)
        bounds = pub._boundaries(generated, lecture)
        for node in list(body)[bounds[0]:bounds[1]+1]: body.remove(node)
        for offset, node in enumerate(merged): body.insert(bounds[0]+offset, deepcopy(node))
    applied.sort(key=lectures.index)
    if not applied:
        return {'status': 'PERSONAL_CONTENT_CONFLICT', 'lectures': lectures, 'conflicts': conflicts, 'output': str(target), 'published_to_word': False}
    retired = []
    for lecture in applied:
        retired += _retire_old_numbers(workspace, [lecture], code, current, generated)
        points += drain(lecture)
    gone, last = [], None
    if not rebuild and (older := _older_copy(workspace, code, target, current, baseline_hash, [*lectures, *retired])):
        gone, last = older
        _say_older(gone, last)
    output = directory / 'course.candidate.docx'; generated.save(output)
    structure = {}
    for lecture in applied:
        payload, _ = payloads[lecture]; notes = payload['notes']
        visuals = sum(v.get('decision') == 'include' for v in notes.get('visual_decisions', []))
        formula = bool(notes.get('formula') or notes.get('formulas') or any(b.get('kind') == 'formula' for b in notes.get('blocks', [])))
        tables = [b['rows'] for b in notes.get('blocks', []) if b.get('kind') == 'table'] or ([notes['table']] if notes.get('table') else [])
        structure[lecture] = pub._docx_structure(output, lecture, visuals, formula, tables)
    render = (pub._render_and_validate(output, directory/'render', timeout_seconds=timeout_seconds)
              if timeout_seconds is not None else pub._render_and_validate(output, directory/'render'))
    points = summary(points + drain())
    if (file_sha256(target) if target.is_file() else None) != baseline_hash or any(file_sha256(workspace.runs_dir/l/'lecture_notes.candidate.json') != digest for l, digest in sources.items()):
        raise pub.PublicationError('Word or notes changed during the cumulative build; no file was overwritten')
    validation = {'lecture_id': lectures[0], 'lecture_ids': applied, 'requested_lectures': lectures, 'mode': 'course_update', 'target': str(target),
        'candidate': str(output), 'candidate_hash': file_sha256(output), 'baseline_hash': baseline_hash,
        'source_candidate_hashes': sources, 'generated_baseline': str(raw), 'generated_baseline_sha256': file_sha256(raw),
        'retired': retired, 'gone': gone, 'last_version': str(last or ''), 'lessons': identities(workspace, applied), 'structure': structure, 'render': render, 'conflicts': conflicts, 'preserved_edits': preserved, 'review_points': points,
        'content_hashes': {l: pub._content_fingerprint(payloads[l][0]) for l in applied},
        'renderer_hash': pub.word_renderer_hash(), 'validated_at': now_compact_utc()}
    atomic_json_write(output.with_suffix('.validation.json'), validation)
    return {'status': 'WORD_CANDIDATE_VALIDATED', **validation}


def publish_course_revision(workspace, candidate_path):
    from . import publication as pub
    from .note_files import is_open
    validation = json.loads(candidate_path.with_suffix('.validation.json').read_text())
    lectures = validation['lecture_ids']; code = parse_lecture_id(lectures[0])[0]
    course = pub._course(workspace.configuration_store().load(), code); target = pub._target(course, workspace)
    if validation['mode'] != 'course_update' or Path(validation['target']).resolve() != target.resolve():
        raise pub.PublicationError('Cumulative candidate target changed')
    with ExitStack() as locks:
        for lecture in validation['requested_lectures']: locks.enter_context(_generation_lock(workspace, lecture))
        locks.enter_context(pub._lock(target))
        if file_sha256(candidate_path) != validation['candidate_hash'] or file_sha256(Path(validation['generated_baseline'])) != validation['generated_baseline_sha256']:
            raise pub.PublicationError('Validated cumulative candidate or generated baseline changed')
        if (file_sha256(target) if target.is_file() else None) != validation['baseline_hash']:
            raise pub.PublicationError(OUTDATED)
        payloads = {}
        for lecture, digest in validation['source_candidate_hashes'].items():
            if file_sha256(workspace.runs_dir/lecture/'lecture_notes.candidate.json') != digest:
                raise pub.PublicationError(OUTDATED)
            payloads[lecture] = pub._load_candidate(workspace, lecture)
        if (last := validation.get('last_version')) and Path(last).is_file():
            pub._archive(workspace, target, code, reason='last version before an older copy came back', saved=Path(last))
        transaction = {'transaction_id': uuid.uuid4().hex, 'lecture_id': lectures[0], 'lecture_ids': lectures,
            'target': str(target), 'candidate': str(candidate_path), 'candidate_hash': validation['candidate_hash'],
            'baseline_hash': validation['baseline_hash'], 'status': 'PREPARED', 'created_at': now_compact_utc(),
            'content_hashes': validation['content_hashes'], 'content_hash': validation['content_hashes'][lectures[0]],
            'publication_state': pub._publication_state(workspace, target, code, lectures)}
        transaction['renderer_hash'] = validation.get('renderer_hash')
        originals_dir = candidate_path.parent / 'original-candidates'
        originals_dir.mkdir(exist_ok=True)
        transaction['original_candidates'] = {}
        for lecture in lectures:
            original = workspace.runs_dir/lecture/'lecture_notes.candidate.json'
            saved = originals_dir/(lecture+'.json'); saved.write_bytes(original.read_bytes())
            transaction['original_candidates'][lecture] = {'path': str(saved), 'sha256': file_sha256(saved)}
        journal = pub._journal(workspace, transaction)
        points = [*validation.get('review_points', []), *([OPEN] if is_open(target) else [])]
        transaction['backup'] = pub._archive(workspace, target, code, reason='before coordinated update ' + ', '.join(lectures), updated=lectures)
        transaction['status'] = 'BACKED_UP'; pub._journal(workspace, transaction)
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = temporary_beside(target)
        try:
            temporary.write_bytes(candidate_path.read_bytes())
            if file_sha256(temporary) != validation['candidate_hash'] or (file_sha256(target) if target.is_file() else None) != validation['baseline_hash']:
                raise pub.PublicationError(OUTDATED)
            replace_word(temporary, target)
        finally: temporary.unlink(missing_ok=True)
        transaction['status'] = 'PUBLISHED'; transaction['target_hash'] = file_sha256(target); pub._journal(workspace, transaction)
        originals = {lecture: (workspace.runs_dir/lecture/'lecture_notes.candidate.json').read_bytes() for lecture in lectures}
        try:
            index = baseline_index(workspace, code)
            with sqlite3.connect(workspace.database_path) as connection:
                for lecture in lectures:
                    payload, pack = payloads[lecture]
                    payload.update(published_to_word=True, published_path=str(target), published_hash=transaction['target_hash'])
                    path = workspace.runs_dir/lecture/'lecture_notes.candidate.json'; atomic_json_write(path, payload)
                    requested = payload.get('requested_model', {}); actual = payload.get('actual_model', {})
                    row = connection.execute('SELECT input_hash FROM candidate_runs WHERE lecture_id=?', (lecture,)).fetchone()
                    values = (lecture, row[0] if row else payload.get('source_pack_hash', ''), 'PUBLISHED', actual.get('provider', requested.get('provider', 'unknown')), actual.get('model', requested.get('model', 'unknown')), actual.get('effort', requested.get('effort', 'unknown')), payload.get('quality', 'standard'), str(target), transaction['target_hash'], json.dumps(pack.get('availability', {}), sort_keys=True), now_compact_utc())
                    connection.execute('INSERT OR REPLACE INTO lesson_runs VALUES(?,?,?,?,?,?,?,?,?,?,?)', values)
                    connection.execute("UPDATE candidate_runs SET status='PUBLISHED',candidate_hash=?,updated_at=? WHERE lecture_id=?", (file_sha256(path), now_compact_utc(), lecture))
                    index[lecture] = {'path': validation['generated_baseline'], 'sha256': validation['generated_baseline_sha256'],
                                      'lesson': validation.get('lessons', {}).get(lecture)}
                for status, lost in (('RENUMBERED', validation.get('retired', [])), ('REMOVED', validation.get('gone', []))):
                    for lecture in lost:
                        connection.execute('UPDATE lesson_runs SET status=?,updated_at=? WHERE lecture_id=?', (status, now_compact_utc(), lecture))
                        index.pop(lecture, None)
            atomic_json_write(_index_path(workspace, code), index)
            state = WorkflowState(workspace.database_path)
            try:
                from .workflow import _write_status_markdown
                _write_status_markdown(workspace, state.rows())
            finally: state.close()
            transaction['status'] = 'COMPLETED'; transaction['completed_at'] = now_compact_utc(); pub._journal(workspace, transaction)
        except Exception:
            backup = transaction.get('backup')
            if backup:
                saved = Path(backup['path'])
                if file_sha256(saved) != backup['sha256']:
                    transaction['status'] = 'RECOVERY_REQUIRED'; pub._journal(workspace, transaction); raise
                temporary = temporary_beside(target)
                try:
                    temporary.write_bytes(saved.read_bytes()); replace_word(temporary, target)
                finally: temporary.unlink(missing_ok=True)
            else:
                target.resolve().unlink(missing_ok=True)
            for lecture, content in originals.items():
                atomic_bytes_write(workspace.runs_dir/lecture/'lecture_notes.candidate.json', content)
            with sqlite3.connect(workspace.database_path) as connection:
                for lecture in originals:
                    path = workspace.runs_dir/lecture/'lecture_notes.candidate.json'
                    connection.execute('UPDATE candidate_runs SET candidate_hash=? WHERE lecture_id=?', (file_sha256(path), lecture))
            pub._restore_publication_state(workspace, target, transaction['publication_state'])
            transaction['status'] = 'ROLLED_BACK'; pub._journal(workspace, transaction)
            raise
    return {'status': 'PARTIALLY_PUBLISHED' if validation['conflicts'] else 'PUBLISHED', 'lecture_id': lectures[0], 'lectures': lectures,
        'output': str(target), 'backup': transaction['backup'], 'transaction': str(journal),
        'conflicts': validation['conflicts'], 'preserved_edits': validation['preserved_edits'],
        'review_points': points, 'validation': validation}


def recover_course_revision(workspace, transaction):
    """Rollback an interrupted multi-lesson commit, preserving its staged output."""
    from . import publication as pub
    target = Path(transaction['target'])
    with pub._restore_locks(workspace, target, transaction['lecture_ids']):
        transaction = pub._as_it_is_now(workspace, transaction)
        if transaction.get('status') in {'COMPLETED', 'UNDONE', 'ROLLED_BACK'}:
            return transaction
        current = file_sha256(target) if target.is_file() else None
        if current not in {transaction.get('baseline_hash'), transaction.get('candidate_hash')}:
            raise pub.PublicationError('Word changed after an interrupted update; current file preserved')
        originals = {}
        for lecture, record in transaction['original_candidates'].items():
            saved = Path(record['path']); actual = workspace.runs_dir/lecture/'lecture_notes.candidate.json'
            if not saved.resolve().is_relative_to(workspace.root.resolve()) or file_sha256(saved) != record['sha256']:
                raise pub.PublicationError('Interrupted update original candidate is missing or changed')
            original = json.loads(saved.read_text()); present = json.loads(actual.read_text())
            if pub._content_fingerprint(original) != pub._content_fingerprint(present):
                raise pub.PublicationError('Notes changed after an interrupted update; current files preserved')
            originals[actual] = saved.read_bytes()
        backup = transaction.get('backup')
        if backup:
            saved = Path(backup['path'])
            if file_sha256(saved) != backup['sha256']:
                raise pub.PublicationError('Interrupted update backup is missing or changed')
            temporary = temporary_beside(target)
            try:
                temporary.write_bytes(saved.read_bytes()); replace_word(temporary, target)
            finally: temporary.unlink(missing_ok=True)
        elif transaction.get('baseline_hash') is None:
            target.resolve().unlink(missing_ok=True)
        for path, content in originals.items(): atomic_bytes_write(path, content)
        with sqlite3.connect(workspace.database_path) as connection:
            for path in originals:
                connection.execute('UPDATE candidate_runs SET candidate_hash=? WHERE lecture_id=?', (file_sha256(path), path.parent.name))
        pub._restore_publication_state(workspace, target, transaction['publication_state'])
        transaction['status'] = 'ROLLED_BACK'; transaction['recovered_at'] = now_compact_utc(); pub._journal(workspace, transaction)
    return transaction


def update_course(workspace, lectures, *, timeout_seconds=None, before_publish=None):
    from . import publication as pub
    if isinstance(lectures, str): lectures = [lectures]
    lectures = [value.upper() for value in lectures]
    for lecture in lectures:
        course_code, number = parse_lecture_id(lecture)
        assert_generation_allowed(workspace, course_code, number)
    code = parse_lecture_id(lectures[0])[0]
    course = pub._course(workspace.configuration_store().load(), code); target = pub._target(course, workspace)
    recover_interrupted(workspace, code)  # Also what the first try of this same update left halfway.
    transactions = pub._transactions(workspace, target)
    state = WorkflowState(workspace.database_path)
    try:
        expected = state.expected_output_hash(target)
        published = {r[0] for r in state.connection.execute("SELECT lecture_id FROM lesson_runs WHERE status='PUBLISHED'")}
    finally: state.close()
    if target.is_file() and expected == file_sha256(target) and all(l in published for l in lectures):
        unchanged, word = True, Document(target)
        for lecture in lectures:
            # The records still say published for a lesson that the student deleted, or lost by saving an older copy over the Word.
            _drop_empty_marks(word, lecture, lambda: own_text(workspace, code, lecture))
            unchanged &= not _marked(word, lecture) or bool(_section(word, lecture))
            payload, _ = pub._load_candidate(workspace, lecture)
            previous = next((t for t in transactions if t.get('status') == 'COMPLETED'
                             and lecture in t.get('content_hashes', {t.get('lecture_id'): t.get('content_hash')})), {})
            content = previous.get('content_hashes', {previous.get('lecture_id'): previous.get('content_hash')}).get(lecture)
            unchanged &= (bool(payload.get('published_to_word')) and content == pub._content_fingerprint(payload)
                          and previous.get('renderer_hash') == pub.word_renderer_hash())
        if unchanged:
            return {'status': 'SKIPPED', 'lecture_id': lectures[0], 'lectures': lectures, 'output': str(target), 'reason': 'already_published'}
    built = build_course_revision(workspace, lectures, timeout_seconds=timeout_seconds)
    if built['status'] == 'PERSONAL_CONTENT_CONFLICT': return built
    if course['publication']['mode'] == 'review':
        return {**built, 'status': 'AWAITING_APPROVAL', 'next_action': 'Show the cumulative candidate and publish only after approval.'}
    if before_publish is not None:
        before_publish(built)
    return publish_course_revision(workspace, Path(built['candidate']))
