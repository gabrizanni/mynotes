"""Whoever opens MyNotes with settings that are spoiled, half made or gone: the work goes on, or a sentence says how.

One case is one row. Everything goes through the methods of `mynotes serve` (see student_helpers).
"""
import json
import shutil

import pytest

from mynotes import note_files, workspace as workspaces
from student_helpers import Student, plain, section


@pytest.fixture
def student(tmp_path, monkeypatch):
    return Student(tmp_path, monkeypatch)


def rewrite(**changes):
    return lambda path: path.write_text(json.dumps({**json.loads(path.read_text()), **changes}))


# --- The settings file ------------------------------------------------------------------------------

SPOILED = {
    # case: what happened to the settings file
    'cut': lambda path: path.write_bytes(path.read_bytes()[:200]),
    'empty': lambda path: path.write_bytes(b''),
    'not text': lambda path: path.write_bytes(bytes(range(128, 255))),
    'a list': lambda path: path.write_text('[1, 2]'),
    'another program’s': lambda path: path.write_text('{"theme": "dark"}'),
    'one wrong field': rewrite(style={'quality': 'super', 'freeform_preferences': ''}),
    'courses that are not courses': rewrite(courses=['Statistica']),
    'onboarding of another shape': rewrite(onboarding=[1]),
    'deleted': lambda path: path.unlink(),
}
ASKED = (('config.get', {}), ('library.list', {}), ('capture.dashboard', {}), ('preferences.get', {}), ('style.show', {}),
         ('course.add', {'name': 'Statistica', 'deferContext': True}), ('notes.plan', {'course': 'GESTIONEOPER', 'lessons': '3'}),
         ('notes.run', {'course': 'GESTIONEOPER', 'lessons': '3'}))


@pytest.mark.parametrize('spoil', SPOILED.values(), ids=SPOILED)
def test_spoiled_settings_are_kept_and_the_last_saved_ones_come_back(student, spoil):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Lezione.txt', 'TEXTMINE')), course=course, lesson=3)
    path = student.workspace.configuration_path
    before = path.read_bytes()
    spoil(path)
    damaged = path.read_bytes() if path.exists() else None
    for method, params in ASKED:
        reply = student.call(method, **params)
        assert reply.detail['code'] == 'SETTINGS_DAMAGED' and plain(reply.error) and 'ripristinala' in reply.error, (method, reply.error)
    assert (path.read_bytes() if path.exists() else None) == damaged and not student.writer.requests
    check = student.call('doctor.get').data['checks']['installation']
    assert check['status'] == 'missing' and check['code'] == 'SETTINGS_DAMAGED' and plain(check['action'])
    done = student.call('config.restore')
    assert done.status == 'RESTORED' and plain(done.message) and done.data['courses'] == [course] and done.data['saved_at'].endswith('Z')
    assert path.read_bytes() == before
    kept = [entry for entry in path.parent.glob('settings.json.damaged-*')]
    assert [entry.read_bytes() for entry in kept] == ([damaged] if damaged is not None else [])
    assert str(kept[0] if kept else None) == str(done.data['damaged_file'])
    assert student.call('config.restore').status == 'ALREADY_FINE' and path.read_bytes() == before
    assert 'TEXTMINE' in section(student.notes(course, 3).word, f'{course}-L03')


@pytest.mark.parametrize('history', ['never kept', 'spoiled too'])
def test_without_an_intact_copy_new_settings_find_the_same_lessons(student, history):
    course = student.course()
    student.call('library.importTranscript', path=str(student.text('Lezione.txt', 'TEXTMINE')), course=course, lesson=3)
    student.workspace.configuration_path.write_text('{')
    for entry in student.workspace.configuration_store().history():
        entry.unlink() if history == 'never kept' else entry.write_text('{')
    reply = student.call('library.list')
    assert reply.detail['code'] == 'SETTINGS_LOST' and plain(reply.error)
    done = student.call('config.restore')
    assert done.status == 'RESET' and plain(done.message) and done.data['saved_at'] is None
    student.cli('preferences', '--provider', 'claude', '--model', 'claude-sonnet-5')
    assert student.course() == course and student.lesson(course, 3)
    assert 'TEXTMINE' in section(student.notes(course, 3).word, f'{course}-L03')


UNTOUCHED = {
    # case: (what is wrong, code). Nothing to repair: the file is good, only not for now or not for this version.
    'saved by a newer version': (rewrite(workspace_schema_version=3), 'SETTINGS_NEWER'),
    'no permission': (lambda path: path.chmod(0), 'SETTINGS_UNREADABLE'),
}


@pytest.mark.parametrize('spoil,code', UNTOUCHED.values(), ids=UNTOUCHED)
def test_settings_that_are_good_but_not_readable_now_are_never_replaced(student, spoil, code):
    path = student.workspace.configuration_path
    spoil(path)
    before = path.stat()
    for method, params in (*ASKED, ('config.restore', {})):
        reply = student.call(method, **params)
        assert reply.detail['code'] == code and plain(reply.error), (method, reply.error)
    assert (path.stat().st_mtime_ns, path.stat().st_ino) == (before.st_mtime_ns, before.st_ino)
    path.chmod(0o600)


def test_every_saved_version_is_kept_once(student):
    student.course('Statistica')
    store = student.workspace.configuration_store()
    assert json.loads(store.history()[-1].read_text()) == store.load()
    kept = len(store.history())
    student.course('Statistica')  # Nothing new: nothing kept.
    assert len(store.history()) == kept
    by_hand = {**store.load(), 'note': 'mine'}
    store.path.write_text(json.dumps(by_hand))
    student.course('Diritto')
    assert [json.loads(entry.read_text()).get('note') for entry in store.history()[-2:]] == ['mine', 'mine'] and len(store.history()) == kept + 2


# --- The folder with everything ------------------------------------------------------------------------

def set_up(student):
    """What the installer writes outside the workspace when it has prepared one."""
    home = student.root / 'runtime'
    home.mkdir(exist_ok=True)
    (home / 'setup.json').write_text(json.dumps({'workspace': str(student.workspace.root), 'provider': 'claude'}))


@pytest.mark.parametrize('noticed', ['while MyNotes is open', 'before opening it'])
def test_a_workspace_that_disappeared_is_not_replaced_by_an_empty_one(student, noticed):
    course, root = student.course(), student.workspace.root
    if noticed == 'before opening it':
        set_up(student)
        workspaces._seen.clear()
    moved = root.rename(student.root / 'Spostata')
    for method, params in ASKED:
        reply = student.call(method, **params)
        assert reply.detail['code'] == 'WORKSPACE_GONE' and plain(reply.error) and str(root) in reply.error, (method, reply.error)
    assert not root.exists()
    check = student.call('doctor.get').data['checks']['installation']
    assert check['code'] == 'WORKSPACE_GONE' and not root.exists()
    moved.rename(root)
    assert [row['code'] for row in student.call('config.get').data['courses']] == [course]


def test_a_student_can_start_again_after_the_workspace_disappeared(student):
    shutil.rmtree(student.workspace.root)
    assert student.call('course.add', name='Statistica').detail['code'] == 'WORKSPACE_GONE'
    assert student.call('workspace.create').code == 0
    assert student.course('Statistica') == 'STATISTICA'


@pytest.mark.parametrize('method,params', ASKED[:4], ids=[row[0] for row in ASKED[:4]])
def test_a_workspace_that_was_never_made_makes_itself(tmp_path, monkeypatch, method, params):
    student = Student(tmp_path, monkeypatch, setup=False)
    assert student.call(method, **params).code == 0 and student.workspace.is_initialized()


def test_a_workspace_on_a_disk_that_is_not_connected_is_waited_for(student, monkeypatch):
    disk = student.root / 'Volumes'
    monkeypatch.setattr(note_files, 'VOLUMES', disk)
    disk.mkdir()
    student.workspace = workspaces.Workspace.from_value(disk / 'Chiavetta/MyNotes')
    for method, params in ASKED:
        reply = student.call(method, **params)
        assert reply.detail['code'] == 'WORKSPACE_UNREACHABLE' and plain(reply.error) and '«Chiavetta»' in reply.error, (method, reply.error)
    assert not list(disk.iterdir())
