"""Which lessons are in their course Word, from the engine's own records.

Read-only and without the Word libraries: the apps ask on every library refresh.
"""
from __future__ import annotations

from contextlib import closing
from functools import lru_cache
import json
import os
from pathlib import Path
import re
import sqlite3


def index_path(workspace, code):
    return workspace.state_dir / 'published-baselines' / (code + '.json')


def baseline_index(workspace, code):
    path = index_path(workspace, code)
    return json.loads(path.read_text()) if path.is_file() else {}


def _iso(compact):
    """`20261224T101112345678Z`, as the records write it, in ISO 8601."""
    found = re.fullmatch(r'(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)\d*Z', str(compact))
    return '{}-{}-{}T{}:{}:{}Z'.format(*found.groups()) if found else None


def published_lessons(workspace):
    """{lecture id: (when its notes were written or None, its course Word or None when the file is not there)}."""
    try:
        with closing(sqlite3.connect(workspace.database_path.absolute().as_uri() + '?mode=ro', uri=True)) as connection:
            rows = connection.execute("SELECT lecture_id,updated_at,output_path FROM lesson_runs WHERE status='PUBLISHED'").fetchall()
    except sqlite3.Error:  # No database or no table yet: nothing was published.
        rows = []
    found = {lecture: (_iso(updated), output) for lecture, updated, output in rows}
    # Lessons adopted from an existing Word have a baseline and no run, so no known date.
    for path in (workspace.state_dir / 'published-baselines').glob('*.json'):
        try:
            found.update({lecture: (None, None) for lecture in json.loads(path.read_text()) if lecture not in found})
        except (OSError, ValueError, TypeError):
            continue
    if not found:
        return {}
    from .note_files import handout_path
    current = {course['code']: str(handout_path(course, workspace)) for course in workspace.configuration_store().load()['courses']}
    present = lru_cache(None)(os.path.isfile)  # One look per Word, not per lesson: it may be in a cloud folder.

    def word(output, code):  # A Word that was moved and chosen again is where the course says.
        return next((os.path.abspath(path) for path in (output, current.get(code)) if path and present(path)), None)
    return {lecture: (updated, word(output, lecture.split('-L')[0])) for lecture, (updated, output) in found.items()}
