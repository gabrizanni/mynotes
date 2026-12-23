"""One way to keep going after a failed local check.

`docs/PRINCIPLES.md` lets a local check stop a delivery only when there is no
usable text, when the DOCX cannot be opened, or when existing work is at risk.
Every other check calls `degrade` and then repairs what it found. Inside
`collecting()` the reader gets one short point to review; outside it the error
is raised, so saved jobs of earlier contracts keep their original behavior.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar

MISSING_FIGURE = 'Una figura scelta per questa lezione non è disponibile e non è stata inserita.'
UNOPENED_FIGURE = 'Il modello non ha aperto per intero questa figura o tabella: confronta la spiegazione con la slide.'

_POINTS: ContextVar[list | None] = ContextVar('review_points', default=None)


@contextmanager
def collecting(active=True):
    """Turn failed checks into points. Undrained points reach the outer collector."""
    outer = _POINTS.get()
    points = [] if active else None
    token = _POINTS.set(points)
    try:
        yield points if active else []
    finally:
        _POINTS.reset(token)
        for point in points or ():
            _add(outer, point)


def _add(points, point):
    if points is not None and point not in points:
        points.append(point)


def degrade(error, code=None, reason=None, *, block=None, evidence_id=None):
    """Record a point instead of stopping, or raise for a strict caller.

    Leave out `reason` when the repair is bookkeeping the reader cannot see.
    """
    points = _POINTS.get()
    if points is None:
        raise error
    if reason is None:
        return
    if block is not None:
        comments = block.setdefault('review_comments', [])
        if reason not in comments:
            comments.append(reason)
    _add(points, {'issue_code': code, 'reason': reason, **({'evidence_id': evidence_id} if evidence_id else {}),
                  **({'anchored': True} if block is not None else {})})


def tolerant():
    """True while failed checks become points instead of stopping the caller."""
    return _POINTS.get() is not None


def advise(check, *args, code, reason, block, **options):
    """Run one raising check as advice about `block`."""
    from .workflow import WorkflowError
    try:
        check(*args, **options)
    except WorkflowError as error:
        degrade(error, code, reason, block=block)


def attach(note):
    """Move the points collected so far into one lesson's notes and Word comments."""
    points = _POINTS.get()
    if not points:
        return note
    blocks = note.get('blocks') or []
    for point in points:
        anchored = point.pop('anchored', False)
        _add(note.setdefault('review_issues', []), point)
        if not anchored and blocks:
            comments = blocks[0].setdefault('review_comments', [])
            if point['reason'] not in comments:
                comments.append(point['reason'])
    points.clear()
    return note


def drain(lecture_id=None):
    """Take the points collected while building a Word, as rows for the final list."""
    points = _POINTS.get()
    if not points:
        return []
    rows = [{**({'lecture_id': lecture_id} if lecture_id else {}), 'code': point['issue_code'], 'reason': point['reason'], 'word': True}
            for point in points]
    points.clear()
    return rows


def summary(rows):
    """The short list shown at the end, each text once per lesson.

    A row about a whole document is left out when a lesson already has it.
    """
    rows = [{**row, 'reason': row.get('reason') or row.get('message') or str(row.get('code', ''))} for row in rows]
    located = {row.get('code') for row in rows if row.get('lecture_id')}
    result = []
    for row in rows:
        if row not in result and (row.get('lecture_id') or row.get('code') not in located):
            result.append(row)
    return result
