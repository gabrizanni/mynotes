"""The same lecture given to two lessons, as when one recording is transcribed twice.

Said before paying: the notes would be written, and paid for, a second time. Nothing is blocked,
because only the student knows whether the second text is a mistake.
"""
from __future__ import annotations

import json
import re
import zlib
from functools import lru_cache
from pathlib import Path

PHRASE = 8
# In 62 real lessons two different ones share 1% of their phrases, and the same one transcribed twice 76%.
SAME = 0.5
SHORTEST = 50
NOISE = re.compile(r'\[[^\]\n]{0,60}\]|\b(?:UNKNOWN|SPEAKER)(?:[ _]?\d+)?\b', re.I)


def _phrases(text: str) -> set[int]:
    """A quarter of the phrases, the same quarter in every lesson: enough to tell, and four times faster."""
    words = re.findall(r'\w+', NOISE.sub(' ', text).casefold())
    return {hash(tuple(words[at:at + PHRASE])) for at in range(len(words) - PHRASE + 1) if zlib.crc32(words[at].encode()) % 4 == 0}


def _heard(pack: Path) -> str:
    try:
        rows = json.loads(pack.read_text(encoding='utf-8'))['evidence']
        return ' '.join(str(row.get('text') or row.get('content') or '') for row in rows if str(row.get('id', '')).startswith('T'))
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return ''


@lru_cache(maxsize=64)
def _file_phrases(path: Path, _changed: int, _size: int) -> set[int]:
    """A plan for many lessons asks once for each: every text is read once."""
    from .transcript_text import read_transcript
    return _phrases(_heard(path) if path.name == 'source_pack.json' else read_transcript(path))


def _of(path: Path) -> set[int]:
    try:
        now = path.stat()
        return _file_phrases(path, now.st_mtime_ns, now.st_size)
    except (OSError, ValueError):
        return set()  # An unreadable text has its own message.


def _texts(workspace, code: str) -> dict[str, set[int]]:
    """What was said in each lesson of the course: the text it uses now, or what its notes were written from."""
    from .audio_sources import policy
    from .lesson_registry import lecture_key, lesson_texts, snapshot
    from .recording_library import discover
    from .transcript_library import scan
    said = {path.parent.name: _of(path) for path in workspace.runs_dir.glob(f'{code}-L*/source_pack.json')
            if re.fullmatch(rf'{re.escape(code)}-L\d+', path.parent.name)}
    try:
        files = {row['id']: row for row in scan(workspace)}
        lessons, choices = snapshot(workspace, discover(workspace), list(files.values()))['lessons'], policy(workspace)
    except ValueError:  # The collection is away, and says so by itself.
        return said
    for row in lessons.values():
        lecture = lecture_key(row)
        if row['hidden'] or not lecture or lecture.rsplit('-L', 1)[0] != code:
            continue
        chosen = lesson_texts(row, [files[key] for key in row['transcript_ids'] if key in files], choices)
        if len(chosen) == 1:
            said[lecture] = _of(Path(chosen[0]['path'])) or said.get(lecture, set())
    return said


def _number(lecture: str) -> int:
    return int(lecture.rsplit('-L', 1)[1])


def warnings(workspace, lectures: list[str]) -> list[dict]:
    """One row for each asked lesson whose lecture an earlier lesson, or one already in the Word, has too."""
    from .notes_scope import published_lessons
    if not lectures:
        return []
    texts = {lecture: said for lecture, said in _texts(workspace, lectures[0].rsplit('-L', 1)[0]).items() if len(said) >= SHORTEST}
    written, found = published_lessons(workspace), []
    for lecture in sorted(set(lectures) & set(texts), key=_number):
        for other in sorted(set(texts) - {lecture}, key=_number):
            if _number(other) > _number(lecture) and other not in written:
                continue  # Said once, on the lesson that would be written second.
            if len(texts[lecture] & texts[other]) >= SAME * min(len(texts[lecture]), len(texts[other])):
                a, b = _number(lecture), _number(other)
                found.append({'lecture_id': lecture, 'code': 'same_lecture', 'same_as': other, 'reason': (
                    f'Le lezioni {min(a, b)} e {max(a, b)} contengono la stessa lezione: controlla il testo della {a}. '
                    f'Se è un errore, dalle quello giusto: altrimenti i suoi appunti ripetono quelli della {b}.')})
                break
    return found
