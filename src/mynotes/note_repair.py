"""Give a returned answer the shape the local steps rely on, keeping its words.

A model may put an answer in the wrong field, skip a cell or cite a source that
does not exist. The text is still the lesson: every word it returned is in a
block, in a Word comment or in a point to review. Only the reasons of the page
and figure ledgers stay in the saved notes. Nothing is invented.
"""
from __future__ import annotations

import json
from pathlib import Path
import re

from .evidence_refs import known_reference, reference_index, spread
from .review_points import MISSING_FIGURE, attach, collecting, comment, degrade
from .workflow import WRITTEN_NUMBER, NewGenerationNeeded, WorkflowError

NARRATIVE = {'paragraph', 'bullets', 'table', 'formula', 'visual'}
KINDS = NARRATIVE | {'overview', 'heading', 'qa', 'recap'}
MAIN_ROLES = {'full', 'supplement', 'new_insight'}
UNSTATED = 'Not stated by the writer.'
# Identifiers and layout hints, never words of the lesson.
BOOKKEEPING = {'kind', 'level', 'coverage_role', 'evidence_ids', 'visual_id', 'prior_lecture_id', 'supplement_labelled',
               'review_comments', 'source_derivation'}
LESSON_FIELDS = {'title', 'summary', 'blocks', 'sections', 'bullets', 'table', 'formula', 'formulas', 'evidence_coverage',
                 'visual_decisions', 'model_knowledge', 'review_questions', 'review_issues'}
_TERM = re.compile(r'\[\[term:([^\[\]\n]*)\]\]')
_LINKED_TERM = re.compile(r'\[\[term:[^\[\]\n|()$]+\|([^\[\]\n|()$]+)\]\]')  # Link syntax: the shown form comes last.
_ESCAPED = re.compile(r'(?:\\u[0-9a-fA-F]{4})+')
# Not allowed inside a Word file; and the hidden marks around each lesson, which only MyNotes writes.
_CONTROL = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]|MYNOTES (?:START|END) [A-Z0-9]+-L\d+')


def _decoded(match):
    units = bytes.fromhex(match[0].replace('\\u', ''))
    return units.decode('utf-16-be', errors='replace')


def _text(value, *, terms=True):
    """Text of one field, without doubly escaped letters or broken term marks."""
    if value is None or isinstance(value, (dict, list, bool)):
        return ''
    text = _LINKED_TERM.sub(r'[[term:\1]]', _CONTROL.sub('', _ESCAPED.sub(_decoded, str(value))))
    valid = [match for match in _TERM.finditer(text) if match[1].strip()]
    if not terms or text.count('[[term:') != len(valid) or (valid and text.count(']]') != len(valid)):
        text = _TERM.sub(r'\1', text).replace('[[term:', '')
        if valid or '[[term:' in str(value):
            text = text.replace(']]', '')
    return text.strip()


def _list(value):
    return value if isinstance(value, list) else []


def _many(value):
    """The entries of a field that should be a list."""
    return value if isinstance(value, list) else [value] if value else []


def _opened(value):
    """A part of the answer written as JSON inside a text, as models do with nested fields: the student never reads the braces."""
    if isinstance(value, str) and value.lstrip()[:1] in ('{', '['):
        try:
            inside = json.loads(value)
        except ValueError:
            return value
        if isinstance(inside, dict) or any(isinstance(row, dict) for row in inside):
            return inside
    return value


def _table(rows):
    """Rows also when the whole table came as one JSON text."""
    try:
        inside = json.loads(rows) if isinstance(rows, str) else rows
    except ValueError:
        return rows
    return inside if isinstance(inside, list) else rows


def _words(value):
    """Every text inside a value of any shape, in reading order."""
    if isinstance(value, dict):
        return [text for key, item in value.items() if key not in BOOKKEEPING for text in _words(item)]
    if isinstance(value, list):
        return [text for item in value for text in _words(item)]
    return [text] if (text := _text(value)) else []


def _strings(value):
    return [text for text in (': '.join(_words(row)) for row in _many(value)) if text]


def _aside(intro, texts):
    """One line for a comment or a point, where Word shows no emphasis."""
    return intro + ' · '.join(dict.fromkeys(_TERM.sub(r'\1', text).replace('**', '') for text in texts))


def _rows(value):
    rows = [row for row in _list(value) if row]
    if rows and all(isinstance(row, dict) for row in rows):
        columns = list(dict.fromkeys(key for row in rows for key in row))
        rows = [columns, *([row.get(column) for column in columns] for row in rows)]
    rows = [[' '.join(_words(cell)) for cell in (row if isinstance(row, list) else [row])] for row in rows]
    rows = [row for row in rows if any(row)]
    width = max(map(len, rows), default=0)
    return [row + [''] * (width - len(row)) for row in rows], any(len(row) != width for row in rows)


def _tokens(text):
    return re.findall(r'\w+', re.sub(r'\[\[term:', '', text).casefold())


def _shown(text, blocks):
    """True when these words already follow one another in the blocks. Word numbers headings and topics itself."""
    def flat(values):
        return ' '.join(['', *(token for value in values for line in value.splitlines()
                               for token in _tokens(WRITTEN_NUMBER.sub('', line))), ''])
    return flat([text]) in flat(_words(blocks))


def _source(reference, index):
    """The one source a reference can mean. When the whole recording is one passage, every T is that passage."""
    found = known_reference(reference, index)
    if found is None and isinstance(reference, str) and re.fullmatch(r'T\d+', reference):
        turns = [identifier for identifier in index[0] if identifier.startswith('T')]
        found = turns[0] if len(turns) == 1 else None
    return found


def _blocks(raw, index, formulas):
    """One returned block as one or more renderable blocks, in reading order."""
    if isinstance(raw, list):
        return [block for row in raw for block in _blocks(row, index, formulas)]
    if isinstance(raw, str):
        raw = {'kind': 'paragraph', 'text': raw}
    if not isinstance(raw, dict):
        return []
    if 'kind' not in raw and isinstance(raw.get('type'), str) and raw['type'] in KINDS:  # Hydrogen's own name for the field.
        raw = {**{key: value for key, value in raw.items() if key != 'type'}, 'kind': raw['type']}
    if raw.get('rows'):
        rows, head = _table(raw['rows']), raw.get('headers')
        if isinstance(rows, list) and isinstance(head, list):
            raw = {key: value for key, value in raw.items() if key != 'headers'}
            rows = rows if rows[:1] == [head] else [head, *rows]
        raw = {**raw, 'rows': rows}
    if raw.get('kind') != 'heading':  # A model sometimes writes the name of a kind where the words go: "paragraph" stood alone in a Word.
        raw = {key: value for key, value in raw.items() if key == 'kind' or not isinstance(value, str) or value.strip() not in KINDS}
    text = next(filter(None, (_text(raw.get(key)) for key in ('text', 'body', 'heading', 'title'))), '')
    items = _strings(raw.get('items'))
    question, answer = _text(raw.get('question'), terms=False), _text(raw.get('answer'))
    label, expression = _text(raw.get('label')), _text(raw.get('expression'))
    rows, padded = _rows(raw.get('rows'))
    kind = raw.get('kind')
    if not isinstance(kind, str) or kind not in KINDS:
        kind = ('table' if rows else 'bullets' if items else 'formula' if expression else
                'qa' if question else 'paragraph')
    ids, unknown = [], False
    for value in _many(raw.get('evidence_ids')):
        found = [_source(reference, index) for reference in spread(value)]
        known = [i for i in found if i]
        unknown |= not known or not (found[0] and found[-1])  # A range that runs past the sources is a guess.
        ids += [i for i in dict.fromkeys(known) if i not in ids]
    kept = {}
    if isinstance(raw.get('prior_lecture_id'), str) and raw['prior_lecture_id']:
        kept['prior_lecture_id'] = raw['prior_lecture_id']
    if raw.get('supplement_labelled') is True:
        kept['supplement_labelled'] = True
    if raw.get('review_comments'):
        kept['review_comments'] = _strings(raw['review_comments'])
    derivation = raw.get('source_derivation')  # Present only when a projected checkpoint is reopened.
    if isinstance(derivation, dict) and derivation.get('source_evidence_id') in index[0]:
        kept['source_derivation'] = derivation
    role = raw.get('coverage_role')
    if isinstance(role, str) and role in MAIN_ROLES | {'reference'}:
        kept['coverage_role'] = role  # Otherwise settle_pages derives it from the cited slides.

    def block(kind, **fields):
        return {**kept, 'kind': kind, 'evidence_ids': list(ids), **fields}

    result, named = [], ''
    if kind == 'heading':
        title = WRITTEN_NUMBER.sub('', _text(text, terms=False)) or text
        if title:
            level = raw.get('level')
            result = [block('heading', text=title, level=min(4, max(3, level)) if type(level) is int else 3)]
    elif kind == 'overview':
        values = items or _strings(text.splitlines())
        if values:
            result = [block('overview', items=[WRITTEN_NUMBER.sub('', item) or item for item in values])]
    elif kind == 'qa':
        answer = answer or text
        if question and answer:
            result = [block('qa', question=question, answer=answer)]
        elif question:
            named = question
            degrade(WorkflowError('Candidate qa block needs a question and answer'), 'question_without_answer',
                    f'Ho tolto dagli appunti una domanda senza risposta: «{question}»')
    elif kind == 'recap':
        value = text or answer or '\n\n'.join(items)
        if value:
            result = [block('recap', text=value)]
    elif kind == 'visual':
        identifier = known_reference(raw.get('visual_id'), index)
        identifier = identifier or next((i for i in ids if i.startswith('S')), None)
        if identifier:
            if identifier not in ids:
                ids.append(identifier)
            caption = text if not label or label in text else f'{label}: {text}' if text else label
            result = [block('visual', visual_id=identifier, **({'text': caption} if caption else {}))]
    elif kind == 'table' and rows:
        caption = label or text
        result = [block('table', rows=rows, **({'label': caption} if caption else {}))]
    elif kind == 'formula':
        expression = expression or formulas.get(label, '')
        if expression:
            result = [block('formula', expression=expression, **({'label': label} if label else {}))]
    elif kind == 'bullets' and items:
        result = [block('bullets', items=items)]
    elif kind == 'paragraph' and text:
        result = [block('paragraph', text=text)]
    # Words left in a field this kind does not show are still part of the lesson.
    result = [block('paragraph', text=value) for value in dict.fromkeys((label, text)) if value and not _shown(value, result)] + result
    if items and not all(_shown(item, result) for item in items):
        result.append(block('bullets', items=items))
    if rows and not any(row['kind'] == 'table' for row in result):
        result.append(block('table', rows=rows))
    if expression and expression not in ' '.join(_words(result)):
        result.append(block('formula', expression=expression))
    for value in _words(raw):
        if re.search(r'[^\W\d_]', value) and not _shown(value, [result, named]):
            result.append(block('paragraph', text=value))
    if padded:
        degrade(WorkflowError('Candidate table rows must have the same number of cells'), 'table_cells',
                'Nella tabella mancavano alcune celle: sono state lasciate vuote.',
                block=next(block for block in result if block['kind'] == 'table'))
    if unknown and result:
        degrade(WorkflowError('Unknown source reference'), 'unknown_reference',
                'Citava una fonte che questa lezione non ha, e il riferimento è stato tolto: controlla questo passaggio.', block=result[0])
    return result


def _outside(note, index, formulas):
    """The lesson fields that should be empty, as blocks: an answer may carry its text there."""
    rows = []
    for section in _many(note.get('sections')):
        section = section if isinstance(section, dict) else {'body': section}
        cited = {'evidence_ids': section.get('evidence_ids')}
        rows += [{'kind': 'heading', 'text': section.get('heading'), 'level': section.get('level'), **cited},
                 {**{key: value for key, value in section.items() if key not in {'heading', 'bullets'}}, 'kind': 'paragraph'},
                 {'kind': 'bullets', 'items': section.get('bullets'), **cited}]
    rows += [{'kind': 'bullets', 'items': note.get('bullets')}, {'kind': 'table', 'rows': note.get('table')}]
    rows += [{**(row if isinstance(row, dict) else {'expression': row}), 'kind': 'formula'}
             for row in [*_many(note.get('formula')), *_many(note.get('formulas'))]]
    return [block for row in rows for block in _blocks(row, index, formulas)]


def _once(blocks):
    """A model that loops repeats itself: an identical passage stays once, with all its references."""
    first, result = {}, []
    for block in blocks:
        said = tuple(_words({key: value for key, value in block.items() if key not in {'evidence_ids', 'coverage_role', 'review_comments'}}))
        same = first.setdefault((block['kind'], said), block) if len(_tokens(' '.join(said))) >= 8 else block
        if same is block or block['kind'] not in {'paragraph', 'bullets', 'qa'}:
            result.append(block)
            continue
        same['evidence_ids'] = list(dict.fromkeys([*same.get('evidence_ids', []), *block.get('evidence_ids', [])]))
        for reason in block.get('review_comments', []):
            comment(same, reason)
    return result


def _missing(blocks, outside):
    """What the other fields say with words the lesson does not have.

    Real answers repeat the lesson there in other words, so a passage whose words
    are all in the lesson is left out and the others are listed once, at the end.
    """
    written = {token for value in _words(blocks) for token in _tokens(value)}
    passages, formulas, ids = [], [], []
    for block in outside:
        if block['kind'] == 'formula':
            if not _shown(block['expression'], blocks) or ''.join(block['expression'].split()) not in ''.join(''.join(_words(blocks)).split()):
                formulas.append(block)
                continue
            texts = [block.get('label', '')]
        elif block['kind'] == 'table':
            texts = [block.get('label', ''), *(' | '.join(filter(None, row)) for row in block['rows'])]
        else:
            texts = block.get('items') or re.split(r'(?<=[.!?])\s+', block.get('text', ''))
        found = [text for text in texts if not set(_tokens(text)) <= written and text not in passages]
        passages += found
        ids += [i for i in block['evidence_ids'] if found and i not in ids]
    if passages:
        formulas.insert(0, {'kind': 'bullets', 'items': passages, 'evidence_ids': ids})
    return formulas


def _ordered(blocks):
    """Overview first, then the lesson, then questions and one recap."""
    overviews = [block for block in blocks if block['kind'] == 'overview']
    recaps = [block for block in blocks if block['kind'] == 'recap']
    body = [{**block, 'kind': 'bullets'} if block['kind'] == 'overview' else block for block in blocks
            if block['kind'] not in {'qa', 'recap'} and block is not next(iter(overviews), None)]
    if len(recaps) > 1:
        recaps = [{**recaps[0], 'text': '\n\n'.join(block['text'] for block in recaps),
                   'evidence_ids': list(dict.fromkeys(i for block in recaps for i in block['evidence_ids']))}]
    return [*overviews[:1], *body, *(block for block in blocks if block['kind'] == 'qa'), *recaps]


def _ledger(rows, index, allowed, field, default):
    result = {}
    for row in _list(rows):
        identifier = known_reference(row.get('evidence_id'), index) if isinstance(row, dict) else None
        if identifier and identifier not in result:
            kept = {key: value for key, value in row.items() if isinstance(value, (str, bool))}
            result[identifier] = {**kept, 'evidence_id': identifier, 'reason': _text(row.get('reason')) or UNSTATED,
                                  field: row.get(field) if row.get(field) in allowed else default}
    return list(result.values())


def _rows_of(lessons):
    """The lesson entries, also when an answer lists them by name."""
    lessons = _opened(lessons)
    if isinstance(lessons, dict) and not {'lecture_id', 'notes', 'blocks'} & set(lessons):
        return [{'lecture_id': name, 'notes': note} for name, note in lessons.items()]
    return _many(lessons)


def has_text(lessons):
    """True when some lesson carries words besides its name and title."""
    return any(_words({key: value for key, value in (row if isinstance(row, dict) else {'blocks': row}).items()
                       if key not in {'lecture_id', 'title'}}) for row in _rows_of(lessons))


def _requested(name, lectures):
    """The requested lesson this name means: `OPS-L2` and `Lecture 2` are `OPS-L02`, and so is `OPS-L02 part 1`."""
    if part := next((lecture for lecture in lectures if re.match(re.escape(lecture) + r'(?!\d)', name)), None):
        return part
    number = re.search(r'(\d+)$', name)
    same = [lecture for lecture in lectures if number and int(re.search(r'(\d+)$', lecture)[1]) == int(number[1])]
    return same[0] if name not in lectures and same else name


def _returned(source, lectures):
    """The returned parts of each requested lesson, and the points about their names."""
    parts = []
    for row in _rows_of(source.get('lessons')):
        row = _opened(row)
        row = row if isinstance(row, dict) else {'blocks': row}
        inner = _opened(row.get('notes'))
        inner = inner if isinstance(inner, dict) else {'blocks': inner} if inner else {}
        beside = {key: [value, inner[key]] if key in inner else value for key, value in row.items() if key not in {'lecture_id', 'notes'}}
        part = {**inner, **beside}
        part['blocks'] = [_opened(block) for block in _many(_opened(part.get('blocks')))]
        parts.append((_requested(str(row.get('lecture_id') or '').upper(), lectures), part))
    result = {lecture: ([part for name, part in parts if name == lecture], None) for lecture in lectures}
    others = [(name, part) for name, part in parts if name not in result]
    for lecture in lectures:
        if not has_text(result[lecture][0]) and others:
            name, part = others.pop(0)
            result[lecture] = ([*result[lecture][0], part], name and f'La risposta chiamava questa lezione «{name}»: controlla che il testo sia quello giusto.')
    if others:
        names = ', '.join(f"«{name or _text(part.get('title')) or '?'}»" for name, part in others)
        rows, reason = result[lectures[-1]]
        result[lectures[-1]] = (rows, ' '.join(filter(None, [reason, f'La risposta conteneva anche testo per {names}, non richiesto: non è stato inserito.'])))
    return result


def tidy(notes, sources, *, interrupted=False):
    """Normalize one joint answer. Raise only when no lesson has usable text.

    `sources` maps each requested lesson to the evidence ids it may cite. A lesson
    the model left out is named in `unwritten`: it never holds back the others.
    """
    lectures = list(sources)
    source = notes if isinstance(notes, dict) and 'lessons' in notes else {'lessons': notes}
    returned = _returned(source, lectures)
    def written(lecture, identifiers):
        index = reference_index(identifiers)
        parts, misnamed = returned[lecture]
        with collecting():
            if misnamed:
                degrade(WorkflowError('Unexpected lesson name in the answer'), 'lesson_name', misnamed)
            if interrupted:
                degrade(WorkflowError('Interrupted answer'), 'provider_interrupted',
                        'Il modello ha segnalato un errore dopo aver consegnato il testo: controlla che gli ultimi argomenti della lezione ci siano.')
            note = {**(parts[0] if parts else {})}
            formulas = {_text(row.get('label')): _text(row.get('expression')) for part in parts
                        for row in _list(part.get('formulas')) if isinstance(row, dict)}
            blocks = _once([block for part in parts for raw in _many(part.get('blocks')) for block in _blocks(raw, index, formulas)])
            outside = [block for part in parts for block in _outside(part, index, formulas)]
            unknown = [text for part in parts for key, value in part.items() if key not in LESSON_FIELDS for text in _words(value)]
            joined = lambda key: [value for part in parts for value in _many(part.get(key))]
            titles = list(dict.fromkeys(_strings([part.get('title') for part in parts])))
            summary = [*titles[1:], *_strings(joined('summary'))]
            if _narrative(blocks):
                extra = _missing(blocks, outside)
                if extra:
                    degrade(WorkflowError('Text outside the ordered blocks'), 'outside_main_text',
                            'Il modello ha messo questi passaggi fuori dal testo principale: possono ripetere la lezione con altre parole.', block=extra[0])
                blocks += extra
                # Fields nobody asked for: tool notes and labels, seldom a passage of the lesson.
                if unasked := [text for text in unknown if re.search(r'[^\W\d_]', text) and not set(_tokens(text)) <= {t for v in _words(blocks) for t in _tokens(v)}]:
                    degrade(WorkflowError('Fields outside the contract'), 'outside_the_notes',
                            _aside('Il modello ha restituito anche questo testo, non inserito negli appunti: ', unasked))
            else:
                blocks += [block for text in [*summary, *unknown] for block in _blocks(text, index, formulas)] + outside
                if not _narrative(blocks):
                    raise NewGenerationNeeded('La risposta non ha un testo da mettere negli appunti di questa lezione.', 'no_lesson_in_answer')
                degrade(WorkflowError('No ordered blocks'), 'rebuilt_lesson',
                        'La risposta non aveva il testo principale: la lezione è stata composta dagli altri campi. Controlla che sia completa.')
            note['blocks'] = _ordered(blocks)
            said = _words([{k: v for k, v in block.items() if k != 'review_comments'} for block in blocks])
            quoted = any(raw.get('evidence_ids') for part in parts for raw in _many(part.get('blocks')) if isinstance(raw, dict))
            if len(blocks) <= 2 and not quoted and sum(len(_tokens(text)) for text in said) < 60:
                # A refusal or an apology is not a lesson, and must not replace one.
                raise NewGenerationNeeded(f'Il modello non ha scritto una lezione: «{" ".join(said)[:300]}»', 'no_lesson_in_answer')
            knowledge, questions = _strings(joined('model_knowledge')), _strings(joined('review_questions'))
            start = next(block for block in note['blocks'] if block['kind'] != 'visual')
            for intro, texts in (('Riassunto del modello, non riportato nel testo: ', [text for text in summary if not _shown(text, blocks)]),
                                 ('Il modello dichiara queste aggiunte, che non vengono dalla lezione: ', knowledge)):
                if texts:
                    comment(start, _aside(intro, texts))
            if questions:
                degrade(WorkflowError('Open questions'), 'open_question', _aside('Il modello ha lasciato aperto: ', questions))
            # The ordered blocks are the lesson; the parallel legacy fields stay empty.
            note = {key: value for key, value in note.items() if key in LESSON_FIELDS}
            # Only MyNotes writes this list: it is there when a saved draft is reopened.
            note['review_issues'] = [row for row in _list(note.get('review_issues')) if isinstance(row, dict)
                                     and isinstance(row.get('issue_code'), str) and isinstance(row.get('reason'), str)]
            if not note['review_issues']:
                del note['review_issues']
            note.update(title=_text(next(iter(titles), ''), terms=False) or lecture, summary=_text(note.get('summary')),
                        bullets=[], table=[], formula=None, formulas=[], sections=[],
                        evidence_coverage=_ledger(joined('evidence_coverage'), index, ('used', 'excluded', 'uncertain'), 'disposition', 'uncertain'),
                        visual_decisions=_ledger(joined('visual_decisions'), index, ('include', 'exclude', 'review'), 'decision', 'exclude'),
                        model_knowledge=knowledge, review_questions=questions)
            attach(note)
        return {'lecture_id': lecture, 'notes': note}

    lessons, unwritten = [], {}
    for lecture, identifiers in sources.items():
        try:
            lessons.append(written(lecture, identifiers))
        except NewGenerationNeeded as error:
            unwritten[lecture] = error
    if not lessons:
        raise next(iter(unwritten.values()))
    source = {key: value for key, value in source.items() if key != 'unwritten'}
    if unwritten:
        source['unwritten'] = {lecture: str(error) for lecture, error in unwritten.items()}
    return {**source, 'lessons': lessons, 'organization': _organization(source.get('organization'), lectures,
                                                                             reference_index(i for ids in sources.values() for i in ids))}


def _narrative(blocks):
    return any(block['kind'] in NARRATIVE - {'visual'} or block['kind'] in {'qa', 'recap'} for block in blocks)


def _organization(rows, lectures, index):
    """Page decisions that can be read; the narrative settles every other page."""
    result = []
    for row in _list(rows):
        if not isinstance(row, dict) or not isinstance(row.get('canonical_slide_id'), str):
            continue
        owner = str(row.get('owner') or (lectures[0] if len(lectures) == 1 else '')).upper()
        if not owner or row.get('status') not in ('taught', 'supplement', 'pending', 'material'):
            continue
        known = [known_reference(value, index) for value in _list(row.get('evidence_ids'))]
        review = row.get('structural_review')
        valid_review = (isinstance(review, dict) and review.get('kind') in ('title', 'section_divider')
                        and _text(review.get('reason')) and isinstance(review.get('image_sha256'), str))
        result.append({'canonical_slide_id': known_reference(row['canonical_slide_id'], index) or row['canonical_slide_id'],
                       'owner': owner, 'status': row['status'], 'reason': _text(row.get('reason')) or UNSTATED,
                       'evidence_ids': list(dict.fromkeys(i for i in known if i)),
                       **({'structural_review': {key: review[key] for key in ('kind', 'reason', 'image_sha256')}} if valid_review else {})})
    return result


def settle_figures(note, pack, style, source_root):
    """Make figure decisions agree with the placed figures and the real images."""
    images = {}
    for visual in pack.get('visuals', []):
        path = visual.get('image_path')
        if visual.get('evidence_id') and visual.get('visual_decision') != 'exclude':
            usable = bool(path) and Path(path).is_file() and Path(path).resolve().is_relative_to(source_root.resolve())
            images[visual['evidence_id']] = images.get(visual['evidence_id']) or usable
    limit = 0 if style.get('image_policy') == 'none' else style.get('image_limit')
    decisions = {row['evidence_id']: row for row in note['visual_decisions'] if row['evidence_id'] in images}
    blocks, placed = [], []
    for block in note['blocks']:
        if block['kind'] == 'visual':
            identifier = block['visual_id']
            missing = not images.get(identifier)
            if missing or identifier in placed or (limit is not None and len(placed) >= limit):
                if missing:
                    degrade(WorkflowError(f'Included visual image is missing: {identifier}'), 'figure_missing',
                            MISSING_FIGURE, evidence_id=identifier)
                words = block.get('text') or block.get('label')
                if words:
                    blocks.append({**{key: value for key, value in block.items() if key not in {'visual_id', 'label'}},
                                   'kind': 'paragraph', 'text': words})
                continue
            placed.append(identifier)
        blocks.append(block)
    note['blocks'] = blocks
    note['visual_decisions'] = []
    for identifier in images:
        row = decisions.get(identifier) or {'evidence_id': identifier, 'inspected': False, 'reason': UNSTATED}
        if identifier in placed and row['reason'] == UNSTATED:
            row = {**row, 'reason': 'Relevant course visual'}
        note['visual_decisions'].append({**row, 'decision': 'include' if identifier in placed else 'exclude'})
    return note


_SLIDE_CODE = re.compile(r'(?P<word>\b(?i:slides?|diapositiv[ae])\s+)?\b(?P<id>S\d{3,})\b')
_AFTER_ANOTHER = re.compile(r'\bS\d{3,}(?P<range>\s?[-–]\s?)?(?:,? (?:(?:e|o|and|or) )?)?$')


def name_slides(note, pages):
    """The writer reads the slides by their code. The student has never seen it: "slide S027" is slide 27 of the file."""
    def number(match):
        page, another = pages.get(match['id']), _AFTER_ANOTHER.search(match.string[:match.start()])
        # A product or a grade can look like a code: MyNotes' own ones begin with S0, or follow the word "slide".
        if page is None or not (match['word'] or another or match['id'].startswith('S0')):
            return match[0]
        return f"{match['word'] or ('' if another else 'slide ')}{page}"

    def named(value):
        if isinstance(value, str):
            return _SLIDE_CODE.sub(number, value)
        return [named(part) for part in value] if isinstance(value, list) else value

    note['blocks'] = [{key: value if key in BOOKKEEPING - {'review_comments'} | {'expression'} else named(value) for key, value in block.items()}
                      for block in note['blocks']]
    return note


def page_list(rows):
    """Readable slide pages grouped by file, short enough to be read."""
    files = {}
    for row in rows:
        files.setdefault(Path(str(row.get('source_file') or 'slide')).name, set()).add(row.get('page') or 0)
    parts = []
    for name, pages in sorted(files.items()):
        ranges, start, last = [], None, None
        for page in [*sorted(pages), None]:
            if start is not None and page != last + 1 if page is not None else start is not None:
                ranges.append(str(start) if start == last else f'{start}–{last}')
                start = None
            if page is not None and start is None:
                start = page
            last = page
        shown = ranges[:max(1, 6 // len(files))]
        parts.append(f'{name} p. ' + ', '.join(shown) + ('…' if len(shown) < len(ranges) else ''))
    return '; '.join(parts)
