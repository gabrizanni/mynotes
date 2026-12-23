"""One lesson, several screens: what the server answers must be what the library and the calendar show next."""
import os
import wave

import pytest

from mynotes import capture
from serve_helpers import COURSE, Client, build_workspace, environment


@pytest.fixture
def client(tmp_path, monkeypatch):
    workspace = build_workspace(tmp_path, monkeypatch)
    private = {'MYNOTES_USER_HOME': str(tmp_path / 'home'), 'MYNOTES_WORKSPACE': str(workspace.root)}
    for name, value in private.items():
        monkeypatch.setenv(name, value)
    config = workspace.configuration_store().load()
    config['providers']['configured']['claude'] = {}
    workspace.configuration_store().save(config)
    result = Client(workspace.root, {**environment(tmp_path), **private})
    result.folder, result.workspace = tmp_path, workspace
    yield result
    result.close()


def lessons(client) -> list[dict]:
    return client.call('library.list')['data']['lessons']


def lesson(client, identifier) -> dict:
    return next(row for row in lessons(client) if row['id'] == identifier)


def edit(client, identifier, **patch) -> None:
    payload = {'action': 'update', 'id': identifier, 'patch': patch}
    preview = client.call('library.editLesson', {'edit': {**payload, 'preview': True}})['data']
    saved = client.call('library.editLesson', {'edit': {**payload, 'token': preview['token']}})['data']
    assert saved['status'] == 'OK'


def transcript(client, name='Guest talk') -> dict:
    """A lesson that has a course and a transcript, and never had a number."""
    path = capture.CaptureStore(client.workspace).config()['outputDirectory']
    folder = os.path.join(path, 'Trascrizioni', COURSE)
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, name + '.txt'), 'w', encoding='utf-8') as handle:
        handle.write('[00:00:01–00:00:09] professor: Today, sampling distributions.\n')
    return next(row for row in lessons(client) if row['title'] == name)


def plan(client, number, course=COURSE) -> dict:
    """The plan only reads local sources: the provider is never called."""
    return client.request('notes.plan', {'course': course, 'lessons': str(number), 'provider': 'claude'}, timeout=120)


def refused(client, number, course=COURSE) -> bool:
    return 'verifica i collegamenti' in plan(client, number, course).get('error', {}).get('message', '')


def test_the_first_number_of_a_lesson_does_not_ask_for_a_review(client):
    row = transcript(client)
    assert row['course'] == COURSE and row['number'] is None
    edit(client, row['id'], number=7)
    assert lesson(client, row['id'])['revision_required'] is False
    answer = plan(client, 7)['result']['data']
    assert answer['lectures'] == [f'{COURSE}-L07'] and answer['provider_invoked'] is False


def test_a_second_number_and_the_folder_of_other_notes_still_ask_for_a_review(client):
    row = transcript(client)
    edit(client, row['id'], number=7)
    edit(client, row['id'], number=8)
    assert lesson(client, row['id'])['revision_required'] is True
    assert refused(client, 8)

    other = transcript(client, 'Another talk')
    (client.workspace.runs_dir / f'{COURSE}-L09').mkdir(parents=True)
    edit(client, other['id'], number=9)
    assert lesson(client, other['id'])['revision_required'] is True


def test_a_new_course_asks_for_a_review_until_the_lesson_is_back_in_its_own(client):
    second = client.call('course.add', {'name': 'Other Subject', 'deferContext': True})['data']['course']['code']
    row = transcript(client)
    edit(client, row['id'], number=7)
    edit(client, row['id'], course=second)
    assert lesson(client, row['id'])['revision_required'] is True
    assert refused(client, 7, second)
    # Number 7 again, but still in the other course: nothing was verified.
    edit(client, row['id'], number=8)
    edit(client, row['id'], number=7)
    assert lesson(client, row['id'])['revision_required'] is True
    edit(client, row['id'], course=COURSE)
    assert lesson(client, row['id'])['revision_required'] is False
    assert not refused(client, 7)
