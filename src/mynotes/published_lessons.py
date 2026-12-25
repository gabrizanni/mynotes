"""Which lessons are in their course Word, from the engine's own records and from the marks in the Word itself.

Read-only and without the Word libraries: the apps ask on every library refresh.
"""
from __future__ import annotations

from contextlib import closing
from functools import lru_cache
import json
import os
import re
import sqlite3
import zipfile

from .utils import iso_utc, read_state


def index_path(workspace, code):
    return workspace.state_dir / 'published-baselines' / (code + '.json')


def baseline_index(workspace, code):
    return read_state(index_path(workspace, code)) or {}


MARKS = re.compile(rb'(?:MYNOTES (START|END) |-(START|END) course=[A-Z0-9]+ lecture=)([A-Z0-9]+-L\d+)')


@lru_cache(64)
def _marked(word, _changed, _size):
    from .note_files import main_part
    try:
        with zipfile.ZipFile(word) as archive:
            text = re.sub(rb'<[^>]*>', b'', archive.read(main_part(archive)).replace(b'</w:p>', b'\n'))  # The next line can begin with a digit.
    except (OSError, KeyError, ValueError, zipfile.BadZipFile, RuntimeError):
        return frozenset()
    seen = [((start or end) == b'START', lecture.decode()) for start, end, lecture in MARKS.findall(text)]
    return frozenset(lecture for start, lecture in seen if start and (False, lecture) in seen)


def lessons_in(word):
    """The lessons a Word has inside, whoever put them there. A file that is only in the cloud is not downloaded for this."""
    from .recording_library import local_audio
    if not word or not local_audio(word):
        return frozenset()
    state = os.stat(word)
    return _marked(str(word), state.st_mtime_ns, state.st_size)


def recorded_lessons(workspace):
    """{lecture id: (when its notes were written or None, the Word they were written in or None)}, from the records alone."""
    try:
        with closing(sqlite3.connect(workspace.database_path.absolute().as_uri() + '?mode=ro', uri=True)) as connection:
            rows = connection.execute("SELECT lecture_id,updated_at,output_path FROM lesson_runs WHERE status='PUBLISHED'").fetchall()
    except sqlite3.Error:  # No database or no table yet: nothing was published.
        rows = []
    found = {lecture: (iso_utc(updated), output) for lecture, updated, output in rows}
    # Lessons adopted from an existing Word have a baseline and no run, so no known date.
    for path in (workspace.state_dir / 'published-baselines').glob('*.json'):
        try:
            found.update({lecture: (None, None) for lecture in json.loads(path.read_text()) if lecture not in found})
        except (OSError, ValueError, TypeError):
            continue
    return found


def published_lessons(workspace):
    """{lecture id: (when its notes were written or None, its course Word or None when the file is not there)}."""
    from .note_files import handout_path
    found = recorded_lessons(workspace)
    current = {course['code']: str(handout_path(course, workspace)) for course in workspace.configuration_store().load()['courses']}
    present = lru_cache(None)(os.path.isfile)  # One look per Word, not per lesson: it may be in a cloud folder.

    def word(output, code):  # A Word that was moved and chosen again is where the course says.
        return next((os.path.abspath(path) for path in (output, current.get(code)) if path and present(path)), None)
    # The records may have been lost, or never made: a Word written on another computer says by itself what it has.
    for code, path in current.items():
        found.update({lecture: (None, None) for lecture in lessons_in(path) if lecture not in found and lecture.split('-L')[0] == code})
    return {lecture: (updated, word(output, lecture.split('-L')[0])) for lecture, (updated, output) in found.items()}
