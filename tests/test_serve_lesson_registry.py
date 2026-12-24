"""One lesson, several screens: what the server answers must be what the library and the calendar show next."""
import os
import wave

import pytest

from mynotes import capture, lesson_registry as registry
from mynotes.utils import atomic_json_write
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
    return plan(client, number, course).get('error', {}).get('data', {}).get('code') == 'LESSON_NEEDS_REVIEW'


def add_audio(folder, name) -> str:
    folder.mkdir(exist_ok=True)
    path = folder / name
    with wave.open(str(path), 'wb') as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(16000)
        handle.writeframes(bytes(31998) + name.encode()[:2])
    os.utime(path, (1_700_000_000, 1_700_000_000))
    return str(path)


def import_audio(client, name) -> str:
    path = add_audio(client.folder / 'outside', name)
    return client.call('library.importAudio', {'paths': [path]}, timeout=120)['data']['imported'][0]['recording_id']


def found_audio(client, name) -> str:
    """A file the student put in the recordings folder: the saved lessons do not know it."""
    path = add_audio(client.folder / 'recordings', name)
    return next(row['id'] for row in client.call('library.list')['data']['recordings'] if row['path'] == path)


def shown(client, identifier) -> tuple:
    """Course and number of a recording, and of the visible lesson that holds it."""
    data = client.call('library.list')['data']
    recording = next(row for row in data['recordings'] if row['id'] == identifier)
    holder, = [row for row in data['lessons'] if identifier in row['recording_ids'] and not row['hidden']]
    return recording['course_code'], recording['lecture_id'], holder['course'], holder['number']


def calendar_lesson(client, number) -> dict:
    return next(row for row in lessons(client) if row['number'] == number and row['event_ids'])


def save_registry(client) -> None:
    """Any removal and restore saves every lesson as it is now."""
    identifier = calendar_lesson(client, 2)['id']
    for action in ('hide', 'restore'):
        client.call('library.editLesson', {'edit': {'action': action, 'id': identifier}})


def test_the_first_number_of_a_lesson_does_not_ask_for_a_review(client):
    row = transcript(client)
    assert row['course'] == COURSE and row['number'] is None
    edit(client, row['id'], number=7)
    assert lesson(client, row['id'])['revision_required'] is False
    answer = plan(client, 7)['result']['data']
    assert answer['lectures'] == [f'{COURSE}-L07'] and answer['provider_invoked'] is False


def write_notes(client, number, course=COURSE):
    notes = client.workspace.runs_dir / f'{course}-L{number:02d}' / 'lecture_notes.candidate.json'
    notes.parent.mkdir(parents=True, exist_ok=True)
    notes.write_text('{}')


def test_only_a_lesson_with_notes_asks_for_a_review_after_a_new_number(client):
    row = transcript(client)
    for number in (7, 8):
        edit(client, row['id'], number=number)
        assert lesson(client, row['id'])['revision_required'] is False
        assert not refused(client, number)
    write_notes(client, 8)
    edit(client, row['id'], number=9)
    assert lesson(client, row['id'])['revision_required'] is True
    assert refused(client, 9)


def test_a_new_course_asks_for_a_review_until_the_lesson_is_back_in_its_own(client):
    second = client.call('course.add', {'name': 'Other Subject', 'deferContext': True})['data']['course']['code']
    row = transcript(client)
    edit(client, row['id'], number=7)
    write_notes(client, 7)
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


@pytest.mark.parametrize('method', ['library.associate', 'capture.assign'])
def test_add_to_course_reaches_imported_audio(client, method):
    recording = import_audio(client, 'memo.wav')
    assert shown(client, recording) == (None, None, None, None)
    for number in (None, 8):
        if method == 'library.associate':
            answer = client.call(method, {'recordingId': recording, 'course': COURSE, **({'lesson': number} if number else {})})
        else:
            answer = client.call(method, {'assignments': {'assignments': [{'recordingID': recording, 'courseCode': COURSE, 'lessonNumber': number}]}})
        assert answer['data'] == {'status': 'ASSIGNED', 'recordingIDs': [recording]}
        assert shown(client, recording) == (COURSE, f'{COURSE}-L08' if number else None, COURSE, number)


@pytest.mark.parametrize('saved', [False, True])
def test_audio_given_to_a_calendar_lesson_joins_it(client, saved):
    if saved:
        save_registry(client)
    recording = found_audio(client, 'loose.wav')
    answer = client.call('library.associate', {'recordingId': recording, 'course': COURSE, 'lesson': 3})
    assert answer['data']['status'] == 'ASSIGNED'
    assert shown(client, recording) == (COURSE, f'{COURSE}-L03', COURSE, 3)
    assert calendar_lesson(client, 3)['recording_ids'] == [recording]


def test_a_number_that_cannot_be_given_is_an_error_and_changes_nothing(client):
    first, second = import_audio(client, 'first.wav'), import_audio(client, 'second.wav')
    client.call('library.associate', {'recordingId': first, 'course': COURSE, 'lesson': 8})
    before = client.call('library.list')['data']
    error = client.request('library.associate', {'recordingId': second, 'course': COURSE, 'lesson': 8})['error']
    assert error['code'] == -32001 and 'Scegli un altro numero' in error['message']
    assert client.call('library.list')['data'] == before


def test_a_transcript_already_in_the_saved_lessons_gets_its_course_and_number(client):
    row = transcript(client)
    save_registry(client)
    identifier, = row['transcript_ids']
    second = client.call('course.add', {'name': 'Other Subject', 'deferContext': True})['data']['course']['code']
    answer = client.call('capture.assign', {'assignments': {'assignments': [{'transcriptID': identifier, 'courseCode': second, 'lessonNumber': 4}]}})
    assert answer['data'] == {'status': 'ASSIGNED', 'transcriptIDs': [identifier]}
    assert (lesson(client, row['id'])['course'], lesson(client, row['id'])['number']) == (second, 4)


def times(day) -> dict:
    return {'startsAt': f'2030-03-{day}T09:00:00Z', 'endsAt': f'2030-03-{day}T10:30:00Z'}


def from_calendar(client, event, **patch) -> None:
    assert client.call('capture.editLesson', {'event': event, 'patch': patch})['data']['localChanges'] is True


def everywhere(client, event) -> tuple:
    """Start, end and title for the recorder; the same start and title in the lesson page; whether they can be restored."""
    scheduled = next(row for row in client.call('capture.schedule')['data']['events'] if row['id'] == event)
    changed = next(row for row in client.call('capture.dashboard')['data']['events'] if row['id'] == event)['localChanges']
    row = next(row for row in lessons(client) if event in row['event_ids'])
    assert (row['date'], row['title']) == (scheduled['startsAt'], scheduled['title'])
    assert 'end_override' not in row
    return scheduled['startsAt'], scheduled['endsAt'], scheduled['title'], changed


def test_the_last_change_of_time_and_title_wins_from_any_page(client):
    row = calendar_lesson(client, 1)
    event, = row['event_ids']
    original = everywhere(client, event)
    assert original == (*times('01').values(), 'Lesson 1', False)
    edit(client, row['id'], date=times('11')['startsAt'], end=times('11')['endsAt'], title='From the page')
    assert everywhere(client, event) == (*times('11').values(), 'From the page', True)
    from_calendar(client, event, **times('12'), title='From the calendar')
    assert everywhere(client, event) == (*times('12').values(), 'From the calendar', True)
    edit(client, row['id'], date=times('13')['startsAt'], end=times('13')['endsAt'])
    assert everywhere(client, event) == (*times('13').values(), 'From the calendar', True)
    assert client.call('capture.resetLesson', {'event': event})['data']['status'] == 'RESET'
    assert everywhere(client, event) == original


def test_a_new_day_alone_keeps_the_duration_and_the_same_time_is_not_a_change(client):
    row = calendar_lesson(client, 1)
    event, = row['event_ids']
    # The Mac app always sends the whole form.
    edit(client, row['id'], course=COURSE, number=1, date='2030-03-01T10:00:00+01:00', end='2030-03-01T11:30:00+01:00', timezone='UTC')
    assert next(row for row in client.call('capture.dashboard')['data']['events'] if row['id'] == event)['localChanges'] is False
    edit(client, row['id'], date=times('14')['startsAt'])
    assert everywhere(client, event) == (*times('14').values(), 'Lesson 1', True)


def test_changes_saved_in_the_lesson_by_earlier_versions(client):
    save_registry(client)
    row, manual = calendar_lesson(client, 1), {'date': '2030-04-01T09:00:00Z', 'title': 'Guest lecture'}
    payload = {'action': 'create', 'patch': {'course': COURSE, 'number': 20, **manual}}
    preview = client.call('library.editLesson', {'edit': {**payload, 'preview': True}})['data']
    client.call('library.editLesson', {'edit': {**payload, 'token': preview['token'], 'new_id': preview['new_id']}})
    event, = row['event_ids']
    # As they wrote them: in the saved lesson, and in the schedule made from it.
    saved = registry.load(client.workspace)
    saved['lessons'][row['id']].update(title='Old title', title_override='Old title', date=times('21')['startsAt'],
                                       date_override=times('21')['startsAt'], end_override=times('21')['endsAt'])
    atomic_json_write(registry.path(client.workspace), saved)
    store = capture.CaptureStore(client.workspace)
    schedule = store.schedule()
    next(row for row in schedule['events'] if row['id'] == event).update(times('21'), title='Old title')
    atomic_json_write(store.schedule_path, schedule)

    dashboard = client.call('capture.dashboard')['data']['events']
    assert {row['id']: row['localChanges'] for row in dashboard if row['localChanges']} == {event: True}
    from_calendar(client, event, **times('22'))
    assert everywhere(client, event) == (*times('22').values(), 'Old title', True)
    client.call('capture.resetLesson', {'event': event})
    assert everywhere(client, event) == (*times('01').values(), 'Lesson 1', False)
    guest = lesson(client, preview['new_id'])
    assert {key: guest[key] for key in manual} == manual
