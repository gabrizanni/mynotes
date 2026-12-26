"""Put back a course Word that is not there any more, from the copies MyNotes keeps.

Only on an explicit command, never over an existing file. The last copy with the student's edits comes first; when no copy is
intact the Word is made again from the notes of each lesson. What was written while it was missing is then added
from the saved notes: no agent is ever called.
"""
from __future__ import annotations

from contextlib import closing
from datetime import datetime
import errno
from pathlib import Path
import shutil
import sqlite3

from docx import Document

from . import publication as pub
from .course_update import _marked, build_course_revision, publish_course_revision, recover_interrupted
from .note_files import missing_place, opens_as_word
from .published_lessons import baseline_index, index_path
from .utils import atomic_json_write, file_sha256, give_name, iso_utc, read_state, temporary_beside
from .workflow import WorkflowState, parse_lecture_id, settle_database


def _rows(workspace, code):
    """The lessons the records put in the Word of this course: [(lecture, path of the Word, its hash)], the last update first."""
    try:
        with closing(sqlite3.connect(workspace.database_path.absolute().as_uri() + '?mode=ro', uri=True)) as connection:
            rows = connection.execute("SELECT lecture_id,output_path,output_hash FROM lesson_runs WHERE status='PUBLISHED' ORDER BY updated_at DESC").fetchall()
    except sqlite3.Error:
        rows = []
    # The database was lost: the index says which lessons, the journal which file.
    if not rows and (index := baseline_index(workspace, code)):
        journals = filter(None, map(read_state, (workspace.state_dir / 'publication-transactions').glob('*.json')))
        last = max((row for row in journals if row.get('status') == 'COMPLETED' and parse_lecture_id(row['lecture_id'])[0] == code),
                   key=lambda row: row.get('created_at', ''), default=None)
        rows = [(lecture, last['target'], last['target_hash']) for lecture in index] if last else []
    return [row for row in rows if parse_lecture_id(row[0])[0] == code]


def vanished(workspace, code, target):
    """The published lessons of a course whose Word is nowhere: neither where the course says nor where it was last written.

    Those that are in another Word, from before the course went on in this one, have not vanished.
    """
    if Path(target).is_file() and opens_as_word(target):
        return []
    rows = _rows(workspace, code)
    gone = [row for row in rows if row[1] == str(target) or not Path(row[1]).is_file()]
    return gone if gone and (gone[0] == rows[0] or any(row[1] == str(target) for row in gone)) else []


def _has_later_edits(copy, code, expected):
    """True when the records are still those of when this copy was made: its update did not go through, so it has what the student wrote until then."""
    lessons = [row for row in (copy.get('publication_state') or {}).get('lessons', []) if row['status'] == 'PUBLISHED' and parse_lecture_id(row['lecture_id'])[0] == code]
    return bool(lessons) and max(lessons, key=lambda row: row['updated_at'])['output_hash'] == expected


def _copies(workspace, code, target, rows):
    """The copies, the best first: [(file, hash, when, the records that go with it or None for the current ones)]."""
    expected, places = rows[0][2], {str(target), *(path for _, path, _ in rows)}
    # A Word of this course that is still there is another one: its copies are not of the Word that is missing.
    saved = sorted((row for row in pub.publication_history(workspace, code) if row.get('source') == str(target) or not Path(row.get('source') or '.').is_file()),
                   key=lambda row: str(row.get('created_at')), reverse=True)
    for row in saved:
        if _has_later_edits(row, code, expected):
            yield row.get('path', ''), row.get('sha256'), row.get('created_at'), None
    for place in sorted(places):
        for record in pub._transactions(workspace, Path(place)):
            if record.get('target_hash') == expected:
                yield record.get('candidate', ''), expected, record.get('completed_at') or record.get('created_at'), None
    for same in (True, False):
        for row in saved:
            if (row.get('sha256') == expected) == same:
                yield row.get('path', ''), row.get('sha256'), row.get('created_at'), None if same else row.get('publication_state')


def _intact(copy):
    try:
        return bool(copy[0]) and Path(copy[0]).is_file() and file_sha256(Path(copy[0])) == copy[1]
    except OSError:
        return False


def _usable(workspace, lectures):
    """The lessons whose saved notes can go in a Word as they are."""
    found = []
    for lecture in lectures:
        try:
            pub._load_candidate(workspace, lecture)
            found.append(lecture)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError):
            continue
    return sorted(found, key=lambda lecture: parse_lecture_id(lecture)[1])


def can_restore(workspace, code):
    """True when `restore_course_word` has something to put back."""
    course = next((course for course in workspace.configuration_store().load()['courses'] if course['code'] == code), None)
    target = course and pub._target(course, workspace)
    rows = course and not missing_place(target) and vanished(workspace, code, target)
    return bool(rows) and (any(map(_intact, _copies(workspace, code, target, rows))) or bool(_usable(workspace, [row[0] for row in rows])))


def _waiting(workspace, code):
    """The jobs that wrote a lesson while the Word was missing, oldest first."""
    from .batch import _read
    found = []
    for path in sorted((workspace.runs_dir / '_batches').glob(f'{code}-*/notes-run.json'), key=lambda path: path.stat().st_mtime_ns):
        try:
            state = _read(path)
        except RuntimeError:
            continue
        if state.get('status') == 'COURSE_WORD_MISSING':
            found.append((path.parent.name, [l for l in state['lectures'] if l not in state.get('unwritten', {})]))
    return found


def _place(source, digest, target):
    """Copy beside the target, verify, then give it its name: never over a file that came back meanwhile."""
    target = target.resolve()  # Of a Word kept elsewhere, the link is still there.
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = temporary_beside(target)
    try:
        shutil.copyfile(source, temporary)
        if file_sha256(temporary) != digest:
            raise pub.PublicationError('La copia conservata è cambiata mentre la rimettevo al suo posto: riprova.')
        give_name(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def _forget(workspace, code, lectures):
    """These lessons are not in the Word any more, and nothing is left to put them back."""
    with sqlite3.connect(workspace.database_path) as connection:
        connection.executemany("UPDATE lesson_runs SET status='ROLLED_BACK' WHERE lecture_id=?", [(lecture,) for lecture in lectures])
    atomic_json_write(index_path(workspace, code), {l: row for l, row in baseline_index(workspace, code).items() if l not in lectures})


class _NoAgent:
    def generate(self, _request):
        raise pub.PublicationError('Gli appunti salvati di questa lezione non bastano: serve «Genera da capo».')


def _names(lectures):
    numbers = [str(parse_lecture_id(lecture)[1]) for lecture in lectures]
    return f'la lezione {numbers[0]}' if len(numbers) == 1 else f"le lezioni {', '.join(numbers[:-1])} e {numbers[-1]}"


def restore_course_word(workspace, code):
    code = code.upper()
    target = pub._target(pub._course(workspace.configuration_store().load(), code), workspace)
    settle_database(workspace.database_path)
    WorkflowState(workspace.database_path).close()
    rows, waiting = vanished(workspace, code, target), _waiting(workspace, code)
    answer = {'course': code, 'output': str(target), 'copy_date': None, 'lectures': [], 'added': [], 'not_restored': [], 'provider_invoked': False}
    there = {**answer, 'status': 'ALREADY_THERE', 'message': 'Il Word del corso è al suo posto: non ho toccato nulla.'}
    if target.is_file():
        return there if opens_as_word(target) else {**there, 'message': 'Al posto del Word del corso c’è un file che non si apre: è rovinato, oppure '
                'protetto da una password. Spostalo o cambiagli nome, poi ripristina il Word. Non ho toccato nulla.'}
    if absent := missing_place(target):
        return {**answer, 'status': 'NOTHING_TO_RESTORE', 'message': f'{absent} Il Word del corso è lì, quindi non l’ho ricreato: quando torna, è tutto al suo posto.'}
    if not rows:
        elsewhere = next((path for _, path, _ in _rows(workspace, code) if Path(path).is_file()), None)
        return {**answer, 'status': 'NOTHING_TO_RESTORE', 'message': f'Il Word di questo corso è in un’altra cartella: {elsewhere}. Indicala nelle impostazioni del corso.'
                if elsewhere else 'Questo corso non ha ancora un Word da ripristinare.'}
    recover_interrupted(workspace, code)
    published = sorted({row[0] for row in rows}, key=lambda lecture: parse_lecture_id(lecture)[1])
    written = sorted({lecture for _, lectures in waiting for lecture in lectures})
    copy = next(filter(_intact, _copies(workspace, code, target, rows)), None)
    try:
        with pub._restore_locks(workspace, target, {*published, *written}):
            if target.is_file():
                return there
            if copy:
                _place(copy[0], copy[1], target)
                try:
                    _settle(workspace, published, target, copy[3])
                except BaseException:
                    target.resolve().unlink()  # Placed by this call a moment ago, and its copy is intact: as if it had not begun.
                    raise
        if not copy:
            usable = _usable(workspace, {*published, *written})
            if not usable:
                return {**answer, 'status': 'NOTHING_TO_RESTORE', 'not_restored': published, 'message':
                        'Non è rimasta nessuna copia integra del Word, e nemmeno gli appunti delle singole lezioni. Se hai una copia tua, rimettila al suo posto; '
                        'altrimenti le lezioni vanno generate da capo.'}
            built = build_course_revision(workspace, usable, timeout_seconds=900, rebuild=True)
            publish_course_revision(workspace, Path(built['candidate']))
            _forget(workspace, code, [lecture for lecture in published if lecture not in usable])
    except FileExistsError:
        return there
    except OSError as error:
        raise pub.PublicationError(('Lo spazio sul disco è finito: libera spazio e riprova.' if error.errno in {errno.ENOSPC, errno.EDQUOT} else
                                    f'Non riesco a scrivere nella cartella del corso ({target.parent}).') + ' Il Word non è stato ripristinato: non ho cambiato nulla.') from error
    inside = _inside(target, {*published, *written})
    added, left = _add(workspace, code, [lecture for lecture in published if copy and lecture not in inside], waiting)
    inside = _inside(target, {*published, *written})
    missing = [lecture for lecture in published if lecture not in inside]
    when = iso_utc(copy[2]) if copy else None
    if copy:
        day = datetime.fromisoformat(when).astimezone().strftime('%d/%m/%Y alle %H:%M') if when else 'una data non nota'
        message = f'Il Word del corso è di nuovo al suo posto, dalla copia del {day}. Le modifiche fatte a mano dopo quella data non ci sono.'
        if added:
            message += f' Ho aggiunto {_names(added)} dagli appunti salvati.'
    else:
        message = (f"Non c’era una copia integra: ho rifatto il Word dagli appunti salvati, con {_names(inside)}. "
                   'Le modifiche fatte a mano nel Word di prima non ci sono.')
    if left:
        message += f' Non sono riuscito ad aggiungere {_names(left)}: gli appunti sono salvati, chiedili di nuovo dalla lezione, non costa nulla.'
    if gone := [lecture for lecture in missing if lecture not in left]:
        message += f' Non è rimasto nulla per {_names(gone)}.'
    return {**answer, 'status': 'RESTORED' if copy else 'REBUILT', 'copy_date': when, 'lectures': inside, 'added': added,
            'not_restored': sorted({*missing, *left}), 'message': message}


def _settle(workspace, lectures, target, records):
    """Make the records say what this copy holds, in the place the course has now."""
    with sqlite3.connect(workspace.database_path) as connection:
        connection.executemany('UPDATE lesson_runs SET output_path=? WHERE lecture_id=?', [(str(target), lecture) for lecture in lectures])
    if records is not None:
        lessons = [row if row['lecture_id'] not in lectures and Path(row['output_path']).is_file() else {**row, 'output_path': str(target)}
                   for row in records.get('lessons', [])]
        pub._restore_publication_state(workspace, target, {**records, 'lessons': lessons})


def _inside(target, lectures):
    document = Document(target)
    return sorted((lecture for lecture in lectures if not _marked(document, lecture) or pub._boundaries(document, lecture)), key=lambda lecture: parse_lecture_id(lecture)[1])


def _add(workspace, code, lost, waiting):
    """Lessons that this copy does not have yet, from their saved notes: (added, those that could not be)."""
    from .notes_run import run_notes
    added, left = [], []
    lost = [lecture for lecture in lost if lecture not in {l for _, lectures in waiting for l in lectures}]
    if usable := _usable(workspace, lost):
        try:
            built = build_course_revision(workspace, usable, timeout_seconds=900)
            publish_course_revision(workspace, Path(built['candidate']))
            added += usable
        except (OSError, ValueError, RuntimeError):
            left += usable
    for batch_id, lectures in waiting:
        try:
            result = run_notes(workspace, code, resume=batch_id, provider_adapter=_NoAgent())
            (added if result['status'] in {'COMPLETED', 'COMPLETED_WITH_WARNINGS'} else left).extend(lectures)
        except (OSError, ValueError, RuntimeError):
            left += lectures
    return sorted({*added} - {*left}), sorted({*left})
