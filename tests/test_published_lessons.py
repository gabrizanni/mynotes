"""Every app must know which lessons already have notes, whoever wrote them: showing "no notes yet" invites paying twice."""
import json
from pathlib import Path
import sqlite3

import pytest

from mynotes import lesson_registry as registry, publication as pub
from mynotes.configuration import course_template
from mynotes.generated_baseline import import_generated_baseline
from mynotes.published_lessons import published_lessons
from mynotes.serve_watch import Commits
from mynotes.utils import atomic_json_write, file_sha256
from serve_helpers import Client, environment
from test_generated_baseline import legacy_fixture
from test_note_update_undo import add_second
from test_publication import fake_render, prepared


@pytest.fixture(autouse=True)
def word(monkeypatch):
    monkeypatch.setattr(pub, '_render_and_validate', fake_render)


def lesson(ws, number, course='OPS7', *, first=True):
    """A lesson created from the app, usually before anything is written for its number; its id."""
    payload = {'action': 'create', 'patch': {'course': course, 'number': number, 'title': f'{course} {number}'}}
    runs, aside = ws.runs_dir, ws.root / 'aside'
    if first:
        runs.rename(aside)
    try:
        preview = registry.update_lesson(ws, {**payload, 'preview': True})
        return registry.update_lesson(ws, {**payload, 'new_id': preview['new_id'], 'token': preview['token']})['id']
    finally:
        if first:
            aside.rename(runs)


def before_the_word(ws, target, *numbers):
    """Lessons created before their old Word was put in its place: once it is there, they are in the list already."""
    aside = target.rename(target.with_suffix('.aside'))
    rows = [lesson(ws, number) for number in numbers]
    aside.rename(target)
    return rows


def write(ws, number, publish=pub.update_course_notes):
    """Notes prepared from the lesson as it is now, then put in the course Word."""
    lecture = f'OPS7-L{number:02d}'
    if number == 2:
        add_second(ws)
    pack, notes = (ws.runs_dir / lecture / name for name in ('source_pack.json', 'lecture_notes.candidate.json'))
    atomic_json_write(pack, {**json.loads(pack.read_text()), 'lesson_sources_revision': registry.source_revision(ws, lecture)})
    atomic_json_write(notes, {**json.loads(notes.read_text()), 'source_pack_hash': file_sha256(pack)})
    assert publish(ws, lecture)['status'] == 'PUBLISHED'


def build_then_publish(ws, lecture):
    """The two commands of the terminal; they do not save a baseline."""
    return pub.publish_word_candidate(ws, lecture, Path(pub.build_word_candidate(ws, lecture)['candidate']))


def renumber(ws, **changes):
    changes = [{'id': key, 'number': number} for key, number in changes.items()]
    registry.renumber(ws, changes, expected=registry.renumber(ws, changes, preview=True)['token'])


def shown(ws, identifier):
    row = next(row for row in registry.listing(ws) if row['id'] == identifier)
    return row['in_course_word'], row['notes_updated_at'], row['course_word']


def written(ws, lecture):
    """When the records say the notes were written, as the apps read it."""
    with sqlite3.connect(ws.database_path) as db:
        stamp, = db.execute('SELECT updated_at FROM lesson_runs WHERE lecture_id=?', (lecture,)).fetchone()
    return f'{stamp[:4]}-{stamp[4:6]}-{stamp[6:8]}T{stamp[9:11]}:{stamp[11:13]}:{stamp[13:15]}Z'


ABSENT = (False, None, None)


def test_the_library_says_which_lessons_are_in_the_course_word(tmp_path):
    ws, target = prepared(tmp_path)
    first, second = lesson(ws, 1), lesson(ws, 2)
    assert shown(ws, first) == shown(ws, second) == ABSENT
    write(ws, 1)
    assert shown(ws, first) == (True, written(ws, 'OPS7-L01'), str(target)) and shown(ws, second) == ABSENT
    pub.undo_last_update(ws, 'OPS7')
    assert shown(ws, first) == ABSENT
    write(ws, 1)
    kept = target.rename(tmp_path / 'My notes.docx')
    assert shown(ws, first) == (True, written(ws, 'OPS7-L01'), None)  # The notes exist; there is nothing to open.
    ws.configuration_store().update(lambda config: config['courses'][0]['files'].update(handout=str(kept)) or config)
    assert shown(ws, first)[2] == str(kept)


def test_an_undo_changes_only_the_lesson_it_removes(tmp_path):
    ws, target = prepared(tmp_path)
    first, second = lesson(ws, 1), lesson(ws, 2)
    write(ws, 1)
    with sqlite3.connect(ws.database_path) as db:
        db.execute("UPDATE lesson_runs SET updated_at='20260301T080910123456Z'")
    write(ws, 2)
    assert shown(ws, second)[0]
    pub.undo_last_update(ws, 'OPS7')
    assert shown(ws, first) == (True, '2026-03-01T08:09:10Z', str(target)) and shown(ws, second) == ABSENT


def test_an_undo_reaches_a_word_known_by_two_paths(tmp_path):
    """A cloud folder has a short link and a real path: a course linked again is saved with the other one."""
    ws, target = prepared(tmp_path)
    target.parent.mkdir()
    (tmp_path / 'cloud').symlink_to(target.parent, target_is_directory=True)
    for folder in (tmp_path / 'cloud', target.parent):
        ws.configuration_store().update(lambda config: config['courses'][0]['folders'].update(handout=str(folder)) or config)
        if folder != target.parent:
            write(ws, 1)
    (first,) = (row['id'] for row in registry.listing(ws))
    assert shown(ws, first)[0]
    pub.undo_last_update(ws, 'OPS7')
    assert not target.exists() and not registry.listing(ws)


def test_lessons_adopted_from_an_existing_word_have_notes_without_a_date(tmp_path):
    ws, target, source, journal = legacy_fixture(tmp_path)
    first, second = before_the_word(ws, target, 1, 2)
    # The Word says it by itself; importing its baseline lets MyNotes tell the student's words from its own.
    assert shown(ws, first) == (True, None, str(target)) and shown(ws, second) == ABSENT
    import_generated_baseline(ws, 'OPS7', journal=journal, document=source)
    assert shown(ws, first) == (True, None, str(target)) and shown(ws, second) == ABSENT
    write(ws, 2)
    pub.undo_last_update(ws, 'OPS7')
    # The first update of an adopted Word was undone: the adopted lessons are still there.
    assert shown(ws, first) == (True, None, str(target)) and shown(ws, second) == ABSENT


def test_missing_or_unreadable_records_never_stop_the_library(tmp_path):
    ws, _ = prepared(tmp_path)
    first = lesson(ws, 1)
    assert published_lessons(ws) == {}  # The table is created by the first notes.
    ws.database_path.unlink()
    assert published_lessons(ws) == {} and not ws.database_path.exists()
    ws.database_path.write_bytes(b'not a database')
    folder = ws.state_dir / 'published-baselines'
    folder.mkdir()
    for name, content in (('AAA', '{"half'), ('BBB', '3'), ('OPS7', '{"OPS7-L01": {}}')):
        (folder / (name + '.json')).write_text(content)
    assert shown(ws, first) == (True, None, None)


def test_a_number_belongs_to_its_course_and_a_lesson_without_one_has_no_notes(tmp_path):
    ws, _ = prepared(tmp_path)
    other = course_template()
    other.update(code='HIST', name='History')
    ws.configuration_store().update(lambda config: config['courses'].append(other) or config)
    history = lesson(ws, 1, 'HIST')
    value = registry.load(ws)
    value['lessons']['loose'] = {**value['lessons'][history], 'id': 'loose', 'course': None, 'number': None, 'aliases': []}
    registry.save(ws, value)
    write(ws, 1)
    assert shown(ws, history) == shown(ws, 'loose') == ABSENT


def test_notes_follow_a_renumbered_lesson_until_it_is_reviewed(tmp_path):
    ws, target = prepared(tmp_path)
    first, second = lesson(ws, 1), lesson(ws, 2)
    (ws.runs_dir / 'OPS7-L02').mkdir()
    write(ws, 1)
    here = (True, written(ws, 'OPS7-L01'), str(target))
    renumber(ws, **{first: 2, second: 1})
    # Swapped: "Lesson 1" of the Word was written from what is now lesson 2.
    assert shown(ws, first) == here and shown(ws, second) == ABSENT
    value = registry.load(ws)
    value['lessons'][second].update(revision_required=False)  # As the reviewed sources are confirmed.
    for key in ('review_original', 'review_course'):
        value['lessons'][second].pop(key)
    registry.save(ws, value)
    assert shown(ws, second) == here and shown(ws, first) == ABSENT  # Never two lessons for the same notes.


def test_a_lesson_written_from_a_text_file_is_in_the_library(tmp_path):
    """No recording and no transcript of its own: only the course Word knows it, and the student must find it."""
    ws, target = prepared(tmp_path)
    assert registry.listing(ws) == []
    write(ws, 1)
    (row,) = registry.listing(ws)
    assert (row['course'], row['number'], row['title'], row['hidden']) == ('OPS7', 1, 'Lezione 1', False)
    assert (row['in_course_word'], row['notes_updated_at'], row['course_word']) == (True, written(ws, 'OPS7-L01'), str(target))
    again = registry.update_lesson(ws, {'action': 'create', 'patch': {'course': 'OPS7', 'number': 1, 'title': 'Twice'}, 'preview': True})
    assert again['status'] == 'CONFLICT'  # Shown as the lesson it is, not written over.
    pub.undo_last_update(ws, 'OPS7')
    assert registry.listing(ws) == []


def test_a_lesson_known_only_from_its_notes_keeps_what_the_student_changes(tmp_path):
    ws, _ = prepared(tmp_path)
    write(ws, 1)
    (row,) = registry.listing(ws)
    edit = {'action': 'update', 'id': row['id'], 'patch': {'title': 'Queues'}}
    registry.update_lesson(ws, {**edit, 'token': registry.update_lesson(ws, {**edit, 'preview': True})['token']})
    (row,) = registry.listing(ws)
    assert (row['title'], row['number'], row['in_course_word']) == ('Queues', 1, True)
    pub.undo_last_update(ws, 'OPS7')
    assert registry.listing(ws)[0]['title'] == 'Queues'


def test_the_calendar_lesson_takes_the_place_of_one_known_only_from_its_notes(tmp_path, monkeypatch):
    ws, _ = prepared(tmp_path)
    write(ws, 1)
    lesson(ws, 2)  # Any change saves the registry, with the lesson known only from its notes.
    assert len(registry.load(ws)['lessons']) == 2
    from mynotes import capture_associations
    event = {'id': 'e1', 'title': 'Operations', 'courseCode': 'OPS7', 'lessonNumber': 1,
             'startsAt': '2030-03-01T09:00:00Z', 'endsAt': '2030-03-01T10:00:00Z', 'timezone': 'UTC'}
    monkeypatch.setattr(capture_associations, 'project_events', lambda store, events: [dict(event)])
    rows = {row['number']: row for row in registry.listing(ws)}
    assert len(rows) == 2 == len(registry.listing(ws)) and rows[1]['event_ids'] == ['e1'] and rows[1]['in_course_word']


def test_a_new_lesson_does_not_take_the_notes_of_the_one_that_had_its_number(tmp_path):
    ws, _ = prepared(tmp_path)
    old = lesson(ws, 1)
    write(ws, 1)
    renumber(ws, **{old: 5})
    new = lesson(ws, 1, first=False)
    assert shown(ws, old)[0] and shown(ws, new) == ABSENT


def test_a_removed_lesson_leaves_its_notes_to_the_one_with_its_number(tmp_path):
    ws, _ = prepared(tmp_path)
    first = lesson(ws, 1)
    write(ws, 1)
    registry.action(ws, {'action': 'hide', 'id': first})
    assert shown(ws, first)[0]
    value = registry.load(ws)
    value['lessons']['next'] = {**value['lessons'][first], 'id': 'next', 'hidden': False, 'aliases': []}
    registry.save(ws, value)
    assert shown(ws, 'next')[0] and not shown(ws, first)[0]


def test_a_commit_is_seen_when_its_data_can_be_read_and_not_before(tmp_path):
    ws, _ = prepared(tmp_path)
    with sqlite3.connect(ws.database_path) as db:
        db.execute('CREATE TABLE sample(value)')
    commits = Commits(ws.database_path)
    before = commits.version()
    with sqlite3.connect(ws.database_path) as db:
        db.execute('INSERT INTO sample VALUES (1)')
        assert commits.version() == before
    assert commits.version() != before
    commits.close()
    absent = Commits(tmp_path / 'none.sqlite3')
    assert absent.version() is None and absent.version() == absent.version()


@pytest.mark.parametrize('publish', [pub.update_course_notes, build_then_publish])
def test_an_open_app_sees_notes_written_undone_and_restored_elsewhere(tmp_path, publish):
    ws, target = prepared(tmp_path)
    first = lesson(ws, 1)
    client = Client(ws.root, environment(tmp_path))
    here = {'in_course_word': True, 'course_word': str(target)}
    gone = {'in_course_word': False, 'course_word': None}

    def follows(expected):
        """Well before the 30 s refresh of the library."""
        def matches(params):
            row = next(row for row in params['data']['lessons'] if row['id'] == first)
            return {key: row[key] for key in expected} == expected
        client.notification('library.changed', timeout=8, where=matches)
        client.drain()
    try:
        client.call('watch.subscribe', {'topics': ['library']})
        write(ws, 1, publish)
        follows(here)
        undone = pub.undo_last_update(ws, 'OPS7')
        follows(gone)
        pub.restore_backup(ws, undone['pre_restore_backup']['backup_id'])
        follows(here)
    finally:
        client.close()


def test_an_open_app_sees_lessons_adopted_from_an_existing_word(tmp_path):
    ws, target, source, journal = legacy_fixture(tmp_path)
    first, = before_the_word(ws, target, 1)
    aside = target.rename(target.with_suffix('.aside'))
    client = Client(ws.root, environment(tmp_path))
    try:
        client.call('watch.subscribe', {'topics': ['library']})
        aside.rename(target)
        import_generated_baseline(ws, 'OPS7', journal=journal, document=source)
        client.notification('library.changed', timeout=8, where=lambda params: any(
            row['id'] == first and row['in_course_word'] for row in params['data']['lessons']))
    finally:
        client.close()
