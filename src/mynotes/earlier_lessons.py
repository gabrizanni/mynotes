"""What the student has read before a lesson: the notes of the earlier lessons of the same course.

It is context for the writer and never a source. It is read when the request is written and is no part of what
identifies it: earlier notes that are corrected, undone or written again leave the later ones as they are.
"""
from __future__ import annotations

import json


def earlier_lessons(workspace, lecture):
    """The lessons before this one that are in the course Word, or wait for the student to approve them, in order.

    Notes that stop halfway are left out: the next lesson would skip what they never explained.
    """
    from .batch import _continuity
    from .notes_scope import _in_word, job_state
    from .published_lessons import published_lessons
    from .whole_lesson import said
    from .workflow import parse_lecture_id
    code, number = parse_lecture_id(lecture)
    published, found = published_lessons(workspace), {}
    for path in workspace.runs_dir.glob(f'{code}-L*/lecture_notes.candidate.json'):
        other = path.parent.name
        try:
            before, payload = parse_lecture_id(other)[1], json.loads(path.read_text())
            if before >= number or said(payload['notes']):
                continue
            there = (_in_word(workspace, published[other][1], other) if other in published else
                     job_state(workspace.runs_dir / '_batches' / payload['batch_id'] / 'notes-run.json').get('status') == 'AWAITING_APPROVAL')
            if there:
                found[before] = _continuity(other, payload['notes'], fresh=True)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError):
            continue  # Context that cannot be read never holds a lesson back.
    return [found[before] for before in sorted(found)]
