"""Is this the whole lesson? An agent can list every topic, write the first one, and end as if it had finished.

Read from the structure of the notes alone, at no cost: a short lesson is not an incomplete one. One sign can be the
lesson itself (nobody asked questions, the last part was an exam simulation), so it takes two.
"""
from __future__ import annotations

import json
import re
from pathlib import Path

from .utils import atomic_json_write, file_sha256

CODE = 'lesson_incomplete'
KEPT = 'Nel Word del corso resta la versione di prima, più completa; questa è nel Word della lezione.'
WRITTEN = {'paragraph', 'bullets', 'formula', 'table', 'visual'}


def _sections(blocks):
    """The titles that have something under them."""
    titles = []
    for index, block in enumerate(blocks):
        if block.get('kind') != 'heading':
            continue
        for after in blocks[index + 1:]:
            if after.get('kind') == 'heading' and after.get('level', 3) <= block.get('level', 3) or after.get('kind') in {'qa', 'recap'}:
                break
            if after.get('kind') in WRITTEN:
                titles.append(re.sub(r'\[\[term:([^\]]*)\]\]|\*\*', lambda found: found[1] or '', str(block.get('text', ''))).strip())
                break
    return titles


def _reach(blocks, evidence, lecture):
    """(share of the recording that is cited, how to say where it ends), or None when its passages cannot tell."""
    turns = [row for row in evidence if str(row['id']).startswith('T') and row.get('origin_lecture_id') in (None, lecture)]
    cited = {identifier for block in blocks for identifier in block.get('evidence_ids') or []}
    last = max((place for place, row in enumerate(turns) if row['id'] in cited), default=None)
    if len(turns) < 5 or last is None:
        return None
    ends = [row.get('end_seconds') or row.get('start_seconds') for row in turns]
    if all(isinstance(end, (int, float)) for end in ends) and max(ends) > 0:
        return ends[last] / max(ends), f'si fermano al minuto {round(ends[last] / 60)} di {round(max(ends) / 60)}'
    share = sum(len(str(row.get('text', ''))) for row in turns[:last + 1]) / max(1, sum(len(str(row.get('text', ''))) for row in turns))
    return share, f'usano solo la prima parte della trascrizione, circa il {max(1, round(share * 100))}%'


def missing(notes, evidence, lecture, style):
    """What these notes leave out, as a sentence for the student, or None when they look whole."""
    blocks = [block for block in notes.get('blocks') or [] if isinstance(block, dict)]
    kinds = {block.get('kind') for block in blocks}
    topics = [item for block in blocks if block.get('kind') == 'overview' for item in block.get('items') or []]
    sections, reach = _sections(blocks), _reach(blocks, evidence, lecture)
    recap = (style or {}).get('recap', True)
    signs = []
    if reach and reach[0] < 2 / 3:
        signs.append(reach[1])
    if len(topics) >= 3 and len(sections) * 2 < len(topics):
        done = 'nessuno è svolto' if not sections else 'uno solo è svolto' if len(sections) == 1 else f'solo {len(sections)} sono svolti'
        signs.append(f'dei {len(topics)} argomenti elencati all’inizio {done}' + (f' («{sections[0]}»)' if len(sections) == 1 else f' (l’ultimo è «{sections[-1]}»)' if sections else ''))
    elif not topics and not sections:
        signs.append('non hanno né argomenti né sezioni')
    if 'qa' not in kinds and not (recap and 'recap' in kinds):
        signs.append('mancano le domande di ripasso' + (' e il riepilogo' if recap else ''))
    return 'Questi appunti sono incompleti: ' + ', '.join(signs[:-1]) + ' e ' + signs[-1] + '.' if len(signs) > 1 else None


def said(notes):
    """The sentence saved with notes that were found incomplete, or None."""
    return next((row['reason'] for row in notes.get('review_issues') or [] if row.get('issue_code') == CODE), None)


def _before(workspace, lecture, payload):
    """The notes that this answer replaced: its job kept them as they were."""
    root = workspace.runs_dir / '_batches' / str(payload.get('batch_id')) / str(payload.get('batch_fingerprint'))
    kept = sorted((root / 'previous-candidates').glob(f'{lecture}-*.json'), key=lambda path: path.stat().st_mtime_ns)
    return kept[-1] if kept and kept[-1].stem.endswith(file_sha256(kept[-1])) else None


def worse(workspace, lecture, payload, words_there, words_new):
    """True when these incomplete notes would take the place of more complete ones in the course Word."""
    if not said(payload['notes']):
        return False
    try:
        old = json.loads(_before(workspace, lecture, payload).read_text())['notes']
        if not said(old) and not missing(old, [], lecture, payload.get('effective_style')):
            return True
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        pass  # Not known any more: the longer one stays.
    return words_there > words_new


def _same(first, second):
    """The same notes, whatever a publication has marked on them since."""
    marks = {'published_to_word', 'published_path', 'published_hash'}
    return all(first.get(key) == second.get(key) for key in {*first, *second} - marks)


def bring_back(workspace, lecture):
    """The notes in the Word are again the notes of the lesson, for the lessons that follow and for the next update.

    The incomplete ones stay with their job, which finds them there if it is resumed: see `set_out`.
    """
    path = workspace.runs_dir / lecture / 'lecture_notes.candidate.json'
    payload = json.loads(path.read_text())
    before = _before(workspace, lecture, payload)
    if before:
        atomic_json_write(before.parent.parent / 'incomplete' / f'{lecture}.json', payload)
        atomic_json_write(path, json.loads(before.read_text()))


def set_out(workspace, root):
    """A job that is resumed works on its own notes, unless the lesson got others in the meantime."""
    for kept in root.glob('*/incomplete/*.json'):
        path, payload = workspace.runs_dir / kept.stem / 'lecture_notes.candidate.json', json.loads(kept.read_text())
        before = _before(workspace, kept.stem, payload)
        if before and path.is_file() and _same(json.loads(path.read_text()), json.loads(before.read_text())):
            atomic_json_write(path, payload)
