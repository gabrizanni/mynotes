"""The look that a student gave to a paragraph or a table, put on the new version of it.

Two kinds. The frame: spacing, borders, alignment, widths of the columns… goes on what takes the place of the old paragraph
or table. The look of single words goes on the same words, when the new text still has them. What a program writes by itself
when it saves the file is not a change: every value is compared as it is seen, with what the style and the file already say.
"""
from __future__ import annotations

from collections import Counter
from copy import deepcopy
from difflib import SequenceMatcher
import re

from docx.oxml import OxmlElement
from docx.oxml.ns import qn

OFF = {'0', 'false', 'off'}
NONE = {None, '', 'nil', 'none'}
# Where Word wants each property: in another order it can refuse the file.
ORDER = {
    'p': 'pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap '
         'overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc '
         'textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange',
    'r': 'rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern '
         'position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange',
    'tbl': 'tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout '
           'tblCellMar tblLook tblCaption tblDescription tblPrChange',
    'tc': 'cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark headers cellIns cellDel cellMerge tcPrChange',
}
SIDES = {'start': 'left', 'end': 'right'}
# In twentieths of a point: programs count in units of their own, and round a space or a width by less.
HAIR, MILLIMETRE = 10, 57


def _name(node):
    return node.tag.rsplit('}', 1)[-1] if isinstance(node.tag, str) else ''


def _child(node, name):
    """One property of a paragraph, run, table, row or cell, or None."""
    return None if (found := node.find(node.tag + 'Pr')) is None else found.find(qn('w:' + name))


def _put(node, name, new):
    """Give it that property as it is in another one, or take it away."""
    kind, properties = _name(node), node.find(node.tag + 'Pr')
    if properties is None:
        if new is None:
            return
        node.insert(0, properties := OxmlElement(f'w:{kind}Pr'))
    for old in properties.findall(qn('w:' + name)):
        properties.remove(old)
    if new is not None:
        order = ORDER[kind].split()
        after = {qn('w:' + later) for later in order[order.index(name) + 1:]}
        place = next((index for index, child in enumerate(properties) if child.tag in after), len(properties))
        properties.insert(place, deepcopy(new))


def put_like(node, name, other):
    """The same property as in another paragraph, or none."""
    _put(node, name, _child(other, name))


def _number(value, default=0.0):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _borders(node, name):
    """{side: how it is drawn} of the borders written in these properties."""
    found = None if node is None else node.find(qn('w:' + name))
    return {} if found is None else {SIDES.get(side := _name(row), side): None if row.get(qn('w:val')) in NONE else (
        row.get(qn('w:val')), row.get(qn('w:sz')), {'auto': '000000'}.get(colour := (row.get(qn('w:color')) or 'auto').lower(), colour))
        for row in found if isinstance(row.tag, str)}


class Frames:
    """What the styles of this Word say of a paragraph or a table, so that the same thing said again by a program is no change."""

    def __init__(self, document):
        root = document.styles.element
        self.rows = {row.get(qn('w:styleId')): row for row in root.iterchildren(qn('w:style'))}
        self.names = {key: self._named(row) or key for key, row in self.rows.items()}
        self.ids = {name: key for key, name in reversed(self.names.items())}
        self.default = next((key for key, row in self.rows.items() if row.get(qn('w:type')) == 'paragraph' and row.get(qn('w:default')) not in {None, *OFF}), None)
        defaults = root.find(f'{qn("w:docDefaults")}/{qn("w:pPrDefault")}/{qn("w:pPr")}')
        self.defaults = [] if defaults is None else [defaults]
        from .publication import _usable_width
        self.page = _usable_width(document) / 635  # In twentieths of a point.

    @staticmethod
    def _named(row):
        name = row.find(qn('w:name'))
        return None if name is None else (name.get(qn('w:val')) or '').casefold()

    def name(self, node):
        style = _child(node, _name(node) + 'Style')
        return None if style is None else self.names.get(style.get(qn('w:val')), style.get(qn('w:val')))

    def said(self, name, properties):
        """The properties of a style and of those it is based on, the nearest first."""
        key, found = self.ids.get(name, self.default if properties == 'pPr' else None), []
        for _ in self.rows:
            if (row := self.rows.get(key)) is None:
                break
            found += row.findall(qn('w:' + properties))
            key = None if (based := row.find(qn('w:basedOn'))) is None else based.get(qn('w:val'))
        return found + (self.defaults if properties == 'pPr' else [])


def _after_table(node):
    """True when it has the space that MyNotes puts after a table."""
    from .publication import AFTER_TABLE
    found = _child(node, 'spacing')
    return found is not None and abs(_number(found.get(qn('w:before')), -1) - AFTER_TABLE * 20) <= HAIR


def _below_table(node):
    above = next((other for other in node.itersiblings(preceding=True) if other.tag in {qn('w:p'), qn('w:tbl')}), None)
    return above is not None and above.tag == qn('w:tbl')


def under_table(node, old, new):
    """The same paragraph in the next version: the space under a table comes and goes with the table above it."""
    if node.tag != qn('w:p') or _after_table(old) == _after_table(new) or _after_table(node) != _after_table(old):
        return node
    node, space = deepcopy(node), deepcopy(_child(node, 'spacing'))
    if space is None:
        space = OxmlElement('w:spacing')
    if _after_table(new):
        space.set(qn('w:before'), _child(new, 'spacing').get(qn('w:before')))
    else:
        space.attrib.pop(qn('w:before'))
    _put(node, 'spacing', space if len(space.attrib) else None)
    return node


def _paragraph(node, name, frames, ours):
    """How a paragraph stands on the page, as it is seen. `frames`: of the student's Word, also for a paragraph of MyNotes. `ours`: it has the space under a table."""
    own = node.find(qn('w:pPr'))
    rows = ([] if own is None else [own]) + frames.said(name, 'pPr')
    def spacing(key):
        return next((value for row in rows for found in row.findall(qn('w:spacing')) if (value := found.get(qn('w:' + key))) is not None
                     and not (key == 'before' and row is own and ours)), None)
    def room(side):
        return 'auto' if spacing(side + 'Autospacing') not in {None, *OFF} else round(_number(spacing(side)))
    def switch(key):
        found = next((found for row in rows if (found := row.find(qn('w:' + key))) is not None), None)
        return found is not None and found.get(qn('w:val')) not in OFF
    borders = {}
    for row in reversed(rows):
        borders.update(_borders(row, 'pBdr'))
    return {'before': room('before'), 'after': room('after'), 'line': (round(_number(spacing('line'), 240)), spacing('lineRule') or 'auto'),
            'contextualSpacing': switch('contextualSpacing'), 'pBdr': tuple(sorted((side, row) for side, row in borders.items() if row))}


def _same(what, before, after):
    if what == 'line':
        return before[1] == after[1] and abs(before[0] - after[0]) <= 2
    if what in {'before', 'after'} and 'auto' not in {before, after}:
        return abs(before - after) <= HAIR
    return before == after


def _widths(table):
    grid = table.find(qn('w:tblGrid'))
    return [] if grid is None else [_number(column.get(qn('w:w'))) for column in grid.iterchildren(qn('w:gridCol'))]


def _resized(before, after, same_page):
    """The student moved the line between two columns, or made the table narrower on the same page: with other margins its width follows them by itself."""
    before, after = _widths(before), _widths(after)
    if len(before) != len(after) or not sum(before) or not sum(after):
        return False
    if same_page and abs(sum(after) - sum(before)) > sum(before) / 20:
        return True
    return any(abs(new * sum(before) / sum(after) - old) > MILLIMETRE for old, new in zip(before, after))


def _drawn(table, style, frames):
    """The lines around every cell, as they are seen."""
    general = {}
    for row in [*reversed(frames.said(style, 'tblPr')), table.find(qn('w:tblPr'))]:
        general.update(_borders(row, 'tblBorders'))
    rows, sides = [row.findall(qn('w:tc')) for row in table.findall(qn('w:tr'))], {}
    for y, cells in enumerate(rows):
        for x, cell in enumerate(cells):
            own = _borders(cell.find(qn('w:tcPr')), 'tcBorders')
            for side, inside, edge, line in (('top', 'insideH', not y, ('across', y, x)), ('bottom', 'insideH', y == len(rows) - 1, ('across', y + 1, x)),
                                             ('left', 'insideV', not x, ('down', y, x)), ('right', 'insideV', x == len(cells) - 1, ('down', y, x + 1))):
                sides[line] = sides.get(line) or own.get(side, general.get(side if edge else inside))  # Two cells share it: one of them says it.
    return tuple(sorted((line, how) for line, how in sides.items() if how))


def _parts(table):
    return [node for node in table.iter(*map(qn, ('w:tr', 'w:tc', 'w:p')))]


def changed(before, after, old, new):
    """[(the style of the paragraph or None, what, its value, how to give it to another node)] for each thing the student changed in the frame.

    `before` is what MyNotes wrote and `after` the same in the Word of the student, with the same words; `old` and `new` are their `Frames`.
    A change gives back False when the other node has no place for it.
    """
    if before.tag != after.tag:
        return []
    if before.tag == qn('w:p'):
        # The style of `before` as the student's Word has it: they may have changed the style itself, and that is already everywhere.
        name = new.name(after)
        ours = _after_table(after) and (_after_table(before) or _below_table(after))
        was, now = _paragraph(before, name, new, ours), _paragraph(after, name, new, ours)
        return [(name, what, now[what], _giver(what, now[what], after)) for what in was
                if not _same(what, was[what], now[what]) and not (what == 'before' and ours)]
    if before.tag != qn('w:tbl'):
        return []
    found = []
    if _resized(before, after, abs(old.page - new.page) < MILLIMETRE):
        found.append((None, 'widths', tuple(_widths(after)), lambda table: _resize(table, _widths(after))))
    style, chosen = old.name(before), new.name(after)
    if chosen and chosen != style and style in new.ids:  # A program that forgets the styles of tables writes none, or one that is not there.
        found.append((None, 'style', chosen, lambda table: _put(table, 'tblStyle', _child(after, 'tblStyle'))))
        style = chosen
    if _drawn(after, style, new) not in (_drawn(before, style, new), _drawn(before, style, old)):
        def borders(table):
            cells = [_child(cell, 'tcBorders') for cell in after.iter(qn('w:tc'))]
            if any(cell is not None for cell in cells):
                if not _alike(table, after):
                    return False
                for cell, mine in zip(table.iter(qn('w:tc')), cells): _put(cell, 'tcBorders', mine)
            _put(table, 'tblBorders', _child(after, 'tblBorders'))
        found.append((None, 'borders', _drawn(after, style, new), borders))
    mine, theirs = _parts(before), _parts(after)
    for index, (one, two) in enumerate(zip(mine, theirs) if [node.tag for node in mine] == [node.tag for node in theirs] else ()):
        inner = changed(one, two, old, new) if one.tag == qn('w:p') else []
        found += [(style, what, value, lambda table, index=index, give=give: _alike(table, after) and give(_parts(table)[index]))
                  for style, what, value, give in inner]
    return found


def _alike(table, other):
    """The same rows and cells: each one has its place in the other table."""
    return [node.tag for node in _parts(table)] == [node.tag for node in _parts(other)]


def _resize(table, widths):
    grid = table.find(qn('w:tblGrid'))
    rows = table.findall(qn('w:tr'))
    if grid is None or len(grid) != len(widths) or any(len(row.findall(qn('w:tc'))) != len(widths) for row in rows):
        return False
    def width(value, name='tcW'):
        node = OxmlElement('w:' + name); node.set(qn('w:w'), str(round(value))); node.set(qn('w:type'), 'dxa')
        return node
    for column, value in zip(grid, widths):
        column.set(qn('w:w'), str(round(value)))
    for row in rows:
        for cell, value in zip(row.findall(qn('w:tc')), widths):
            _put(cell, 'tcW', width(value))
    _put(table, 'tblW', width(sum(widths), 'tblW'))


def _giver(what, value, mine):
    def give(node):
        if what == 'pBdr':
            return _put(node, what, _child(mine, what))
        if what == 'contextualSpacing':
            switch = OxmlElement('w:contextualSpacing'); switch.set(qn('w:val'), str(int(value)))
            return _put(node, what, switch)
        found = _child(node, 'spacing')
        spacing = OxmlElement('w:spacing') if found is None else deepcopy(found)
        if what == 'line':
            spacing.set(qn('w:line'), str(value[0])); spacing.set(qn('w:lineRule'), value[1])
        else:
            spacing.set(qn(f'w:{what}Autospacing'), str(int(value == 'auto')))
            if value != 'auto':
                spacing.set(qn('w:' + what), str(value))
        _put(node, 'spacing', spacing)
    return give


# The look of single words ------------------------------------------------

def _letters(node, look):
    """[(letter, its look, its run)] of a paragraph."""
    rows = []
    for text in node.iter(qn('w:t')):
        run = text.getparent()
        rows += [(letter, seen, run) for seen in [look(run)] for letter in text.text or '']
    return rows


def _kept(before, after):
    """{place in the old text: place in the new one} of the words that are still there.

    A common word alone among new ones, such as an article, may be another one.
    """
    a, b = (re.findall(r'\w+|\s+|[^\w\s]+', value) for value in (before, after))
    often, places, starts = Counter(a) + Counter(b), {}, []
    for row in (a, b):
        position, found = 0, []
        for word in row:
            found.append(position); position += len(word)
        starts.append(found)
    for i, j, size in SequenceMatcher(None, a, b, autojunk=False).get_matching_blocks():
        words = [word for word in a[i:i + size] if re.match(r'\w', word)]
        if len(words) > 1 or words and often[words[0]] == 2:
            places.update((starts[0][i + step] + offset, starts[1][j + step] + offset) for step in range(size) for offset in range(len(a[i + step])))
    return places


def words_changed(before, after, old_look, new_look):
    """True when the student gave another look to words that they left where they were, such as a bold moved to the next one."""
    old, new = _letters(before, old_look), _letters(after, new_look)
    places = _kept(*(''.join(row[0] for row in rows) for rows in (old, new)))
    return any(old[i][1] != new[j][1] and not old[i][0].isspace() for i, j in places.items())


def give_words(before, after, node, old_look, new_look):
    """Put on the new paragraph the look that the student gave to single words. False: some of those words are not there any more."""
    old, mine, new = _letters(before, old_look), _letters(after, new_look), _letters(node, lambda run: ())
    if [row[0] for row in old] != [row[0] for row in mine]:
        return False
    places = _kept(*(''.join(row[0] for row in rows) for rows in (old, new)))
    given = [({*was} ^ {*now}, {*now} - {*was}, run) for (_, was, _), (_, now, run) in zip(old, mine)]
    words = [index for index, row in enumerate(old) if row[0].isalnum()]
    names = {row[0] for row in given[words[0]][0]} if words and all(given[index][:2] == given[words[0]][:2] for index in words) else set()
    if names and not names & {'vanish', 'strike', 'dstrike'}:  # Not words, the whole paragraph. New words are never hidden or struck out.
        wanted = dict.fromkeys(range(len(new)), (tuple(sorted(names)), given[words[0]][2]))
    else:
        wanted = {places[index]: (tuple(sorted({row[0] for row in names})), run) for index, (names, _, run) in enumerate(given) if names and index in places}
        lost = [index for index, (names, _, _) in enumerate(given) if names and index not in places and not old[index][0].isspace()]
        if any(old[index][0].isalnum() for index in lost) or lost and not wanted:
            return False
    position = 0
    for text in list(node.iter(qn('w:t'))):
        run, letters = text.getparent(), text.text or ''
        rows = [wanted.get(position + offset) for offset in range(len(letters))]
        position += len(letters)
        if not any(rows):
            continue
        cuts = [0, *(at for at in range(1, len(rows)) if rows[at] != rows[at - 1]), len(rows)]
        if len(cuts) > 2 and [child.tag for child in run if child.tag != qn('w:rPr')] != [qn('w:t')]:
            return False
        pieces = [run, *(deepcopy(run) for _ in cuts[2:])]
        for piece, start, end in zip(pieces, cuts, cuts[1:]):
            if len(pieces) > 1:
                part = piece.find(qn('w:t'))
                part.text = letters[start:end]; part.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
            for name in rows[start][0] if rows[start] else ():
                for twin in (name, name + 'Cs') if name in {'b', 'i', 'sz'} else (name,):
                    _put(piece, twin, _child(rows[start][1], twin))
        for piece in reversed(pieces[1:]):
            run.addnext(piece)
    return True
