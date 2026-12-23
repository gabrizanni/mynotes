"""Give a returned answer the shape the local steps rely on, keeping its words.

A model may put an answer in the wrong field, skip a cell or cite a source that
does not exist. The text is still the lesson, so it is moved, never discarded.
Nothing is invented: what cannot be checked becomes a point to review.
"""
from __future__ import annotations

from pathlib import Path
import re

from .evidence_refs import known_reference, reference_index
from .review_points import MISSING_FIGURE, attach, collecting, degrade
from .workflow import WorkflowError

NARRATIVE = {'paragraph', 'bullets', 'table', 'formula', 'visual'}
KINDS = NARRATIVE | {'overview', 'heading', 'qa', 'recap'}
MAIN_ROLES = {'full', 'supplement', 'new_insight'}
UNSTATED = 'Not stated by the writer.'
_TERM = re.compile(r'\[\[term:([^\[\]\n]*)\]\]')
_LINKED_TERM = re.compile(r'\[\[term:[^\[\]\n|()$]+\|([^\[\]\n|()$]+)\]\]')  # Link syntax: the shown form comes last.
_NUMBERED = re.compile(r'^\s*\d+(?:\.\d+)*[.)]?\s+')
_ESCAPED = re.compile(r'(?:\\u[0-9a-fA-F]{4})+')
_CONTROL = re.compile(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]')  # Not allowed inside a Word file.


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


def _strings(value, **options):
    rows = value if isinstance(value, list) else [value]
    return [text for text in (_text(row, **options) for row in rows) if text]


def _rows(value):
    if not isinstance(value, list):
        return [], False
    rows = [[_text(cell) for cell in row] for row in value if isinstance(row, list) and row]
    rows = [row for row in rows if any(row)]
    width = max(map(len, rows), default=0)
    return [row + [''] * (width - len(row)) for row in rows], any(len(row) != width for row in rows)


def _blocks(raw, index, formulas):
    """One returned block as one or more renderable blocks, in reading order."""
    if isinstance(raw, str):
        raw = {'kind': 'paragraph', 'text': raw}
    if not isinstance(raw, dict):
        return []
    text = _text(raw.get('text')) or _text(raw.get('heading')) or _text(raw.get('title'))
    items = _strings(raw.get('items')) if raw.get('items') else []
    question, answer = _text(raw.get('question'), terms=False), _text(raw.get('answer'))
    label, expression = _text(raw.get('label')), _text(raw.get('expression'))
    rows, padded = _rows(raw.get('rows'))
    kind = raw.get('kind')
    if not isinstance(kind, str) or kind not in KINDS:
        kind = ('table' if rows else 'bullets' if items else 'formula' if expression else
                'qa' if question else 'paragraph')
    ids, unknown = [], False
    listed = raw.get('evidence_ids')
    for value in listed if isinstance(listed, list) else [listed] if listed else []:
        identifier = known_reference(value, index)
        if identifier is None:
            unknown = True
        elif identifier not in ids:
            ids.append(identifier)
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
    if not isinstance(role, str) or role not in MAIN_ROLES | {'reference'}:
        role = 'full'

    def block(kind, **fields):
        return {**kept, 'kind': kind, 'evidence_ids': list(ids), 'coverage_role': role, **fields}

    result = []
    used = set()
    if kind == 'heading':
        text = _NUMBERED.sub('', _text(text, terms=False)) or text
        if text:
            level = raw.get('level')
            result = [block('heading', text=text, level=min(4, max(3, level)) if type(level) is int else 3)]
        used = {'text'}
    elif kind == 'overview':
        values = items or _strings(text.splitlines())
        if values:
            result = [block('overview', items=[_NUMBERED.sub('', item) or item for item in values])]
        used = {'items'} if items else {'text'}
    elif kind == 'qa':
        answer = answer or text
        if question and answer:
            result = [block('qa', question=question, answer=answer)]
        elif question:
            degrade(WorkflowError('Candidate qa block needs a question and answer'), 'question_without_answer',
                    f'Domanda senza risposta, tolta dagli appunti: «{question}»')
        elif answer:
            result = [block('paragraph', text=answer)]
        used = {'question', 'answer'} | ({'text'} if not raw.get('answer') else set())
    elif kind == 'recap':
        value = text or answer or '\n\n'.join(items)
        if value:
            result = [block('recap', text=value)]
        used = {'text'} if text else {'answer'} if answer else {'items'}
    elif kind == 'visual':
        identifier = known_reference(raw.get('visual_id'), index)
        identifier = identifier or next((i for i in ids if i.startswith('S')), None)
        if identifier:
            if identifier not in ids:
                ids.append(identifier)
            result = [block('visual', visual_id=identifier, **({'text': text} if text else {}), **({'label': label} if label else {}))]
            used = {'text'}
    elif kind == 'table' and rows:
        caption = label or text
        result = [block('table', rows=rows, **({'label': caption} if caption else {}))]
        used = {'rows'} | ({'text'} if caption == text else set())
    elif kind == 'formula':
        expression = expression or formulas.get(label, '')
        if expression:
            result = [block('formula', expression=expression, **({'label': label} if label else {}))]
        elif label:
            result = [block('paragraph', text=label)]
        used = {'expression'}
    elif kind == 'bullets' and items:
        result = [block('bullets', items=items)]
        used = {'items'}
    elif kind == 'paragraph' and text:
        result = [block('paragraph', text=text)]
        used = {'text'}
    # Words left in a field this kind does not show are still part of the lesson.
    shown = ' '.join(str(value) for row in result for value in row.values())
    before, after = [], []
    if text and 'text' not in used and text not in shown:
        before.append(block('paragraph', text=text))
    if items and 'items' not in used:
        after.append(block('bullets', items=items))
    if rows and 'rows' not in used:
        after.append(block('table', rows=rows))
    if answer and 'answer' not in used and answer not in shown:
        after.append(block('paragraph', text=answer))
    if expression and 'expression' not in used and expression not in shown:
        after.append(block('formula', expression=expression))
    result = [*before, *result, *after]
    if padded:
        degrade(WorkflowError('Candidate table rows must have the same number of cells'), 'table_cells',
                'Nella tabella mancavano alcune celle: sono state lasciate vuote.',
                block=next(block for block in result if block['kind'] == 'table'))
    if unknown and result:
        degrade(WorkflowError('Unknown source reference'), 'unknown_reference',
                'Citava una fonte che questa lezione non ha, e il riferimento è stato tolto: controlla questo passaggio.', block=result[0])
    return result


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


def tidy(notes, sources, *, interrupted=False):
    """Normalize one joint answer. Raise only when a lesson has no usable text.

    `sources` maps each requested lesson to the evidence ids it may cite.
    """
    lectures = list(sources)
    source = notes if isinstance(notes, dict) else {}
    returned = [row for row in _list(source.get('lessons')) if isinstance(row, dict) and isinstance(row.get('notes'), dict)]
    lessons = []
    for lecture, identifiers in sources.items():
        index = reference_index(identifiers)
        rows = [row for row in returned if str(row.get('lecture_id', '')).upper() == lecture]
        if not rows and len(lectures) == len(returned) == 1:
            rows = returned
        with collecting():
            if interrupted:
                degrade(WorkflowError('Interrupted answer'), 'provider_interrupted',
                        'Il modello ha segnalato un errore dopo aver consegnato il testo: controlla che gli ultimi argomenti della lezione ci siano.')
            note = {**(rows[0]['notes'] if rows else {})}
            formulas = {_text(row.get('label')): _text(row.get('expression')) for part in rows
                        for row in _list(part['notes'].get('formulas')) if isinstance(row, dict)}
            note['blocks'] = _ordered([block for part in rows for raw in _list(part['notes'].get('blocks'))
                                       for block in _blocks(raw, index, formulas)])
            if not any(block['kind'] in NARRATIVE - {'visual'} or block['kind'] in {'qa', 'recap'} for block in note['blocks']):
                raise WorkflowError(f'The saved answer has no usable text for {lecture}')
            joined = lambda key: [value for part in rows for value in _list(part['notes'].get(key))]
            # The ordered blocks are the lesson; the parallel legacy fields stay empty.
            note.update(title=_text(note.get('title'), terms=False) or lecture, summary=_text(note.get('summary')),
                        bullets=[], table=[], formula=None, formulas=[], sections=[],
                        evidence_coverage=_ledger(joined('evidence_coverage'), index, ('used', 'excluded', 'uncertain'), 'disposition', 'uncertain'),
                        visual_decisions=_ledger(joined('visual_decisions'), index, ('include', 'exclude', 'review'), 'decision', 'exclude'),
                        model_knowledge=_strings(joined('model_knowledge')), review_questions=_strings(joined('review_questions')))
            attach(note)
        lessons.append({'lecture_id': lecture, 'notes': note})
    return {**source, 'lessons': lessons, 'organization': _organization(source.get('organization'), lectures,
                                                                             reference_index(i for ids in sources.values() for i in ids))}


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
            row = {**row, 'reason': 'Relevant course visual'}  # The reason can become the caption in the Word.
        note['visual_decisions'].append({**row, 'decision': 'include' if identifier in placed else 'exclude'})
    return note


def page_list(rows, most=6):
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
        shown = ranges[:max(1, most // len(files))]
        parts.append(f'{name} p. ' + ', '.join(shown) + (' e altre' if len(shown) < len(ranges) else ''))
    return '; '.join(parts)
