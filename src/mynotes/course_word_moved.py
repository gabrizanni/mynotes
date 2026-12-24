"""Find the course Word again when its folder was moved or renamed and the student chooses the new one.

A Word that is where the records say is never swapped for another. File names and sizes come first: only a file
that can be the right one is opened.
"""
from __future__ import annotations

from pathlib import Path
import re
from zipfile import BadZipFile

from docx import Document
from docx.oxml.ns import qn
from lxml.etree import LxmlError

from . import publication as pub
from .configuration import ConfigurationError
from .course_restore import _copies, _rows, can_restore
from .note_files import handout_path, missing_place
from .published_lessons import lessons_in
from .utils import atomic_json_write, file_sha256, read_state


def _courses_in(path, *, chosen=False):
    """The codes of the courses with lessons in this Word."""
    try:
        root = Document(path).element
        body = root.find(qn('w:body'))
        if root.tag != qn('w:document') or body is None:
            raise ValueError('Missing Word document body')
    except (OSError, ValueError, KeyError, BadZipFile, LxmlError, RuntimeError) as error:
        if chosen:
            raise ConfigurationError(
                f'«{path.name}» non si apre come Word: forse è protetto da una password o non è completo. Scegline un altro.'
            ) from error
        return set()
    courses = set()
    for node in body:
        text = pub._plain(node)
        courses.update(re.findall(r'MYNOTES START ([A-Z0-9]+)-L\d', text))
        if (legacy := pub._LEGACY_LESSON_MARK.fullmatch(text)) and legacy[2] == 'START':
            courses.add(legacy[3])
    return courses


def _belongs_to(path, code):
    """True for a Word that holds lessons of this course."""
    return code in _courses_in(path)


def _here(workspace, code, words, old):
    """The files that are the course Word: the same content, or else the same name with lessons of this course."""
    rows, same = _rows(workspace, code), []
    if rows:
        copy = next((copy for copy in _copies(workspace, code, old, rows) if copy[1] == rows[0][2] and copy[0] and Path(copy[0]).is_file()), None)
        size = copy and Path(copy[0]).stat().st_size  # Without a copy the size is not known, and nothing is read just to look.
        same = [path for path in words if size and path.stat().st_size == size and file_sha256(path) == rows[0][2]]
    return same or [path for path in words if path.name == old.name and _belongs_to(path, code)]


def owner(workspace, courses, code, root, words):
    """The other course this folder is of: its folder, or the one its Word was moved to with none of ours."""
    mine = next(course for course in courses if course['code'] == code)
    if mine['folders'].get('materials') and Path(mine['folders']['materials']).resolve() == root:
        return None
    for other in courses:
        if other['code'] == code:
            continue
        folder = other['folders'].get('materials')
        if folder and root == Path(folder).resolve():
            return other
    ours = handout_path(mine, workspace)
    if not any(path.name == ours.name and _belongs_to(path, code) for path in words):
        return next((other for other in courses if other['code'] != code and any(
            path.name == handout_path(other, workspace).name and _belongs_to(path, other['code']) for path in words)), None)
    return None


def word_of_another(workspace, courses, code, chosen):
    """The other course whose lessons go in this file. Two courses in one Word could not be undone one at a time."""
    # Lessons of a course that is not in MyNotes are no obstacle: the same course can have had another code.
    inside = _courses_in(chosen, chosen=True) if chosen.is_file() else ()  # One that is not there yet can already be of another course.
    return next((other['name'] for other in courses if other['code'] != code and (
        other['code'] in inside or handout_path(other, workspace).resolve() == chosen)), None)


def look(workspace, course, root, words, chosen=None):
    """(the Word to use, several to choose from, what to tell the student) for the folder just chosen. Changes nothing."""
    code, old = course['code'], handout_path(course, workspace).resolve()
    rows = _rows(workspace, code)
    others = [path for path in _here(workspace, code, words, old) if path != old] if chosen is None else []
    answer = {'path': str(chosen or old), 'previous': None, 'edited_since': None, 'also_here': []}
    if chosen is None and old.is_file():
        more = f' Nella cartella scelta ce n’è un altro, che non uso: {others[0]}.' if others else ''
        return old, [], {**answer, 'status': 'IN_USE', 'also_here': [str(path) for path in others], 'edited_since': _edited(old, rows),
                         'message': f'Il Word del corso resta quello in uso: {old}.{more}'}
    if len(others) > 1:
        return old, others, {**answer, 'status': 'NEEDS_SELECTION', 'also_here': [str(path) for path in others],
                             'message': 'In questa cartella ci sono più copie del Word del corso: scegli quale usare.'}
    word = chosen or (others[0] if others else None)
    if word and word.is_file():
        if word == old:
            return word, [], {**answer, 'status': 'IN_USE', 'edited_since': _edited(word, rows), 'message': f'Il Word del corso resta quello in uso: {word}.'}
        edited = _edited(word, rows)
        if not _belongs_to(word, code):
            return word, [], {**answer, 'path': str(word), 'status': 'CONTINUES', 'previous': str(old) if rows else None, 'message':
                              f'Le nuove lezioni si aggiungono in fondo a «{word.name}». Quello che c’è già resta com’è, e prima di ogni aggiornamento ne salvo una copia.'}
        return word, [], {**answer, 'path': str(word), 'status': 'RELINKED', 'previous': str(old), 'edited_since': edited, 'message':
                          f'Il Word del corso è in questa posizione: {word}. MyNotes usa questo.' + (' Le modifiche che ci hai fatto restano.' if edited else '')}
    if not rows or chosen and old.is_file():
        stays = f' Quello di prima resta dov’è: {old}.' if rows else ''
        return word or old, [], {**answer, 'status': 'NOT_YET', 'message': f'Il Word del corso nascerà con i prossimi appunti: {word or old}.{stays}'}
    absent = missing_place(old)
    if word is None and not absent and not old.parent.is_dir():  # The old folder is gone: a new Word, or a restored one, goes in this one.
        inside = root / old.parent.name
        word = (inside if inside.is_dir() else root) / old.name
    return word or old, [], {**answer, 'path': str(word or old), 'previous': str(old) if word else None, 'status': 'MISSING', 'message':
                             f'{absent} Il Word del corso è lì.' if absent else 'In questa cartella non trovo il Word del corso.'
                             + (' Se non c’è più, puoi ripristinarlo dall’ultima copia conservata.' if can_restore(workspace, code) else '')}


def _edited(word, rows):
    """Since the last update of this Word: the last one of the course can be in another. Of a Word that was moved, the course's."""
    return file_sha256(word) != next((row for row in rows if row[1] == str(word)), rows[0])[2] if rows else None


def follow(workspace, code, word):
    """Make the records of the lessons and of the updates point to the file the course has now, so that undo works there.

    Only for the lessons that are inside it: when the course went on in another Word, the earlier ones stay in theirs.
    """
    import sqlite3
    if not word.is_file() or not _belongs_to(word, code):
        return
    inside = lessons_in(word)
    away = [(lecture, path) for lecture, path, _ in _rows(workspace, code) if lecture in inside and Path(path) != word]
    if not away:
        return
    places = {Path(path) for _, path in away}
    with pub._restore_locks(workspace, word, [lecture for lecture, _ in away]):
        with sqlite3.connect(workspace.database_path) as connection:
            connection.executemany('UPDATE lesson_runs SET output_path=? WHERE lecture_id=?', [(str(word), lecture) for lecture, _ in away])
        for path in (workspace.state_dir / 'publication-transactions').glob('*.json'):
            record = read_state(path)
            if record and Path(record.get('target', '')) in places and (
                    not Path(record['target']).is_file() or inside & {record['lecture_id'], *record.get('lecture_ids', [])}):
                atomic_json_write(path, {**record, 'target': str(word), 'moved_from': record['target']})
