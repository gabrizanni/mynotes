"""A calendar of a student has dentists and dinners besides the lessons: only the lessons are recorded, unless they say otherwise."""
import json
import sys
from datetime import UTC, datetime, timedelta

import pytest

from mynotes import capture, capture_associations as links, capture_dashboard, lesson_registry
from mynotes.capture_calendar import name_key, series_name
from mynotes.cli import main
from mynotes.configuration import course_template
from mynotes.utils import atomic_json_write
from test_capture import store, feed, component  # noqa: F401
from test_capture_calendar_all import capable

LAW, OFFICE = 'Diritto Internazionale', 'Ricevimento di Diritto Internazionale'
MONDAY = (datetime.now(UTC) + timedelta(days=7)).replace(hour=10, minute=0, second=0, microsecond=0)


def at(days, hour=10):
    return MONDAY + timedelta(days=days, hours=hour - 10)


def one(uid, title, days=0, hour=10, hours=2, extra=''):
    start = at(days, hour)
    return component(uid, f'{start:%Y%m%dT%H%M%SZ}', f'{start + timedelta(hours=hours):%Y%m%dT%H%M%SZ}', title, extra)


def weekly(uid, title, *arguments, count=3, **values):
    return one(uid, title, *arguments, extra=f'RRULE:FREQ=WEEKLY;COUNT={count}\r\n', **values)


# Gym at the time of a lesson, and two things of the student's own at the same time.
PERSONAL = (weekly('gym', 'Palestra', 0, 11), one('dentist', 'Dentista', 1), one('dinner', 'Cena da Ada', 1, 11))
MIXED = (weekly('law', LAW), *PERSONAL)


@pytest.fixture
def calendar(store, monkeypatch):  # noqa: F811
    """`calendar(*events)` connects it as the app does, then refreshes it; `calendar.offline()` leaves the network."""
    capable(store, monkeypatch)
    settings = store.workspace.configuration_store().load()
    course = course_template()
    course.update(code='LAW', name=LAW)
    settings['courses'].append(course)
    store.workspace.configuration_store().save(settings)
    asked = []

    def refresh(*events, connect=False, **values):
        monkeypatch.setattr(capture, 'download', lambda _, metadata: (asked.append(dict(metadata)) or feed(*events), {'etag': 'one'}))
        if connect or not store.config()['sources']:
            return capture.connect(store, {'sourceID': 'mine', 'url': 'https://calendar.example.invalid/feed', 'timezone': 'Europe/Rome',
                                           'periodStart': capture.iso(MONDAY - timedelta(days=60)), 'periodEnd': capture.iso(MONDAY + timedelta(days=200)), **values})
        return capture.sync(store)

    def offline():
        monkeypatch.setattr(capture, 'download', lambda *_: pytest.fail('there is no network'))
    refresh.store, refresh.asked, refresh.offline = store, asked, offline
    return refresh


def recorded(store):  # noqa: F811
    """What the recorders take, by title."""
    return sorted(event['title'] for event in store.schedule()['events'] if event['eligibility'] == 'SCHEDULED')


def why(store, title):  # noqa: F811
    return {(event['eligibility'], event.get('reasonCode')) for event in store.schedule()['events'] if event['title'] == title}


def shown(store):  # noqa: F811
    source, = capture_dashboard.dashboard(store)['sources']
    return {row['title']: (row['courseCode'], row['count'], row['records']) for row in source['titles']}


def is_lesson(store, title, course='LAW', **rule):  # noqa: F811
    """«È una lezione»: as the app asks it."""
    rows = [{'recordingID': event['recordingID'], 'courseCode': course, 'lessonNumber': None, 'rule': {'match': title, 'exact': True, **rule}}
            for event in store.source_events() if event['title'] == title]
    return links.assign(store, {'assignments': rows})


def test_only_the_lessons_of_the_courses_are_recorded_and_the_rest_stays_in_sight(calendar):
    answer = calendar(*MIXED)
    store = calendar.store
    assert store.config()['sources'][0]['importMode'] == 'courses'  # Nothing was said of it.
    assert recorded(store) == [LAW] * 3
    assert {code for title in ('Palestra', 'Dentista', 'Cena da Ada') for code in why(store, title)} == {('CANCELLED', 'NOT_A_LESSON')}
    # The gym at the time of the lesson, and the dentist at the time of the dinner, are no clash.
    assert not any(event['eligibility'] == 'CONFLICT' or event.get('reasonCode') in capture.GIVES_WAY for event in store.schedule()['events'])
    assert answer['message'].endswith('Si registrano solo le lezioni dei tuoi corsi: 3.')
    assert {item['title'] for item in links.pending(store)['items']} == {LAW}  # They have no number yet.
    assert shown(store) == {LAW: ('LAW', 3, 3), 'Palestra': (None, 3, 0), 'Dentista': (None, 1, 0), 'Cena da Ada': (None, 1, 0)}


def test_what_is_added_to_the_calendar_later_is_no_exception(calendar):
    calendar(*MIXED)
    assert calendar(*MIXED, one('party', 'Festa di Ada', 3), one('extra', f'{LAW} - recupero', 4))['status'] == 'SYNCED'
    assert why(calendar.store, 'Festa di Ada') == {('CANCELLED', 'NOT_A_LESSON')}
    assert recorded(calendar.store) == [LAW] * 3 + [f'{LAW} - recupero']


def test_a_name_that_no_course_has_becomes_a_lesson_now_and_at_every_refresh(calendar):
    """The timetable calls it otherwise: nothing is recorded until the student says which one it is."""
    events = (weekly('law', 'Aula 4 Rossi'), *PERSONAL)
    assert 'per ora non se ne registra nessuno' in calendar(*events)['message']
    store = calendar.store
    assert recorded(store) == [] and shown(store)['Aula 4 Rossi'] == (None, 3, 0)
    synced = capture.read_json(store.directory / 'sync.json')['sources']['mine']
    calendar.offline()
    assert is_lesson(store, 'Aula 4 Rossi')['status'] == 'ASSIGNED'
    assert recorded(store) == ['Aula 4 Rossi'] * 3 and shown(store)['Aula 4 Rossi'] == ('LAW', 3, 3)
    # What is known of the calendar is still there, and the next refresh reads all of it again.
    assert capture.read_json(store.directory / 'sync.json')['sources']['mine'] == synced
    calendar(*events, one('more', 'Aula 4 Rossi', 30), one('other', 'Aula 4 Rossi bis', 31))
    assert calendar.asked[-1] == {}
    # The whole name, not its words: another event that has them is not a lesson.
    assert recorded(store) == ['Aula 4 Rossi'] * 4
    assert why(store, 'Aula 4 Rossi bis') == {('CANCELLED', 'NOT_A_LESSON')}


def test_a_rule_reaches_the_events_that_were_not_in_the_request(calendar):
    calendar(weekly('law', 'Aula 4 Rossi'))
    first = calendar.store.source_events()[0]
    links.assign(calendar.store, {'assignments': [{'recordingID': first['recordingID'], 'courseCode': 'LAW', 'rule': {'match': 'Aula 4 Rossi'}}]})
    assert recorded(calendar.store) == ['Aula 4 Rossi'] * 3


def test_what_is_recorded_changes_at_once_and_without_a_network(calendar):
    calendar(*MIXED)
    store, mine = calendar.store, capture.read_json(calendar.store.directory / 'sync.json')['sources']['mine']
    calendar.offline()
    revision = store.config()['revision']
    assert capture.set_import_mode(store, 'mine', 'all_timed') == {'status': 'UPDATED', 'sourceID': 'mine', 'importMode': 'all_timed', 'refresh': False}
    assert store.config()['revision'] == revision + 1  # The recorders watch it.
    # As a calendar with every event has always been: the lesson wins over the gym, and one of two others is recorded.
    assert recorded(store) == ['Dentista'] + [LAW] * 3
    assert {code for _, code in why(store, 'Palestra')} == {'OTHER_LESSON'}
    capture.set_import_mode(store, 'mine', 'courses')
    assert recorded(store) == [LAW] * 3 and why(store, 'Palestra') == {('CANCELLED', 'NOT_A_LESSON')}
    assert capture.read_json(store.directory / 'sync.json')['sources']['mine'] == mine
    capture.sync(store, if_due=True)  # It is read the same way: nothing to download before its time.
    with pytest.raises(capture.CaptureError, match='non è più collegato'):
        capture.set_import_mode(store, 'gone', 'courses')


def test_the_command_line_changes_it_too(calendar, capsys, tmp_path):
    calendar(*MIXED)
    root = str(calendar.store.workspace.root)
    calendar.offline()
    assert main(['capture', 'set-import-mode', '--workspace', root, '--source', 'mine', '--mode', 'all_timed', '--json']) == 0
    assert json.loads(capsys.readouterr().out)['importMode'] == 'all_timed'
    assert main(['capture', 'exclude-title', '--workspace', root, '--source', 'mine', '--title', 'Dentista', '--json']) == 0
    assert json.loads(capsys.readouterr().out)['status'] == 'EXCLUDED'
    assert why(calendar.store, 'Dentista') == {('CANCELLED', 'NOT_A_LESSON')} and 'Cena da Ada' in recorded(calendar.store)


def test_one_event_alone_can_be_recorded(calendar):
    calendar(*MIXED)
    store = calendar.store
    dentist = next(event['id'] for event in store.schedule()['events'] if event['title'] == 'Dentista')

    def said():
        return next(event['recordingEnabled'] for event in capture_dashboard.dashboard(store)['events'] if event['id'] == dentist)
    assert said() is False
    capture_dashboard.edit_lesson(store, dentist, {'recordingEnabled': True})
    calendar(*MIXED)
    assert recorded(store) == ['Dentista'] + [LAW] * 3 and said() is True
    assert shown(store)['Dentista'] == (None, 1, 1)
    capture_dashboard.edit_lesson(store, dentist, {'recordingEnabled': False})
    assert recorded(store) == [LAW] * 3 and said() is False
    capture_dashboard.reset_lesson(store, dentist)
    assert why(store, 'Dentista') == {('CANCELLED', 'NOT_A_LESSON')}
    # A new time or title does not make a lesson of it.
    capture_dashboard.edit_lesson(store, dentist, {'title': 'Dentista, Milano'})
    assert recorded(store) == [LAW] * 3


def test_a_calendar_that_records_everything_goes_on_as_it_is_until_the_student_answers(calendar):
    calendar(*MIXED, importMode='all_timed')
    store = calendar.store
    everything = recorded(store)
    assert len(everything) == 4  # Three lessons, and one of the two events at the same time.
    calendar(*MIXED)
    assert recorded(store) == everything
    source, = capture_dashboard.dashboard(store)['sources']
    assert source['importMode'] == 'all_timed' and source['modeChosen'] is False
    assert sum(row['records'] for row in source['titles'] if row['courseCode'] is None) == 1
    capture.set_import_mode(store, 'mine', 'all_timed')  # «Sì, sono lezioni».
    source, = capture_dashboard.dashboard(store)['sources']
    assert source['modeChosen'] is True and recorded(store) == everything
    assert not any(event.get('reasonCode') == 'NOT_A_LESSON' for event in store.schedule()['events'])


@pytest.mark.parametrize('mode', ['courses', 'all_timed'])
@pytest.mark.parametrize('registry', [False, True])
def test_a_name_recognized_by_mistake_is_no_lesson_any_more(calendar, mode, registry):
    events = (weekly('law', LAW), weekly('office', OFFICE, 2))
    calendar(*events, importMode=mode)
    store = calendar.store
    if registry:
        lesson_registry.save(store.workspace, lesson_registry.snapshot(store.workspace))
    assert recorded(store) == [LAW] * 3 + [OFFICE] * 3
    links.exclude_title(store, 'mine', OFFICE)
    for _ in range(2):
        assert recorded(store) == [LAW] * 3 and why(store, OFFICE) == {('CANCELLED', 'NOT_A_LESSON')}
        assert shown(store) == {LAW: ('LAW', 3, 3), OFFICE: (None, 3, 0)}
        calendar(*events)
    assert is_lesson(store, OFFICE, 'MATH')['status'] == 'ASSIGNED'  # They changed their mind, and it was another course.
    assert shown(store)[OFFICE] == ('MATH', 3, 3)
    links.exclude_title(store, 'mine', OFFICE)
    calendar(*events)
    assert recorded(store) == [LAW] * 3
    assert len(store.config()['sources'][0]['mappings']) == 1
    # A rule on its words, as the calendar page makes, is a word on this name too.
    assert is_lesson(store, OFFICE, exact=False)['status'] == 'ASSIGNED'
    assert store.config()['sources'][0]['mappings'] == [{'match': OFFICE, 'courseCode': 'LAW'}]


def test_an_event_of_an_older_calendar_can_be_left_out_by_name(calendar):
    calendar(weekly('law', LAW), importMode='mapped', mappings=[{'match': 'Diritto', 'courseCode': 'LAW', 'firstLesson': 1}])
    store = calendar.store
    with pytest.raises(capture.CaptureError):
        links.exclude_title(store, 'mine', LAW)
    before = {event['id'] for event in store.schedule()['events']}
    assert capture.set_import_mode(store, 'mine', 'courses')['refresh'] is True
    assert recorded(store) == [LAW] * 3  # Already, before it is read again.
    calendar(*MIXED)
    assert calendar.asked[-1] == {} and recorded(store) == [LAW] * 3
    assert before < {event['id'] for event in store.schedule()['events']}  # The same lessons, with the same numbers, and the rest.
    links.exclude_title(store, 'mine', LAW)
    assert recorded(store) == []


def test_going_back_to_rules_needs_them_and_records_nothing_else(calendar):
    calendar(*MIXED)
    with pytest.raises(capture.CaptureError):
        capture.set_import_mode(calendar.store, 'mine', 'mapped')
    assert calendar.store.config()['sources'][0]['importMode'] == 'courses'


def test_a_recording_already_made_keeps_its_place(calendar):
    """The mode changes after a seminar without a course was recorded: its audio still waits for one."""
    calendar(one('past', 'Seminario', -20), one('missed', 'Dentista', -19), importMode='all_timed')
    store = calendar.store
    past = next(event for event in store.schedule()['events'] if event['title'] == 'Seminario')
    atomic_json_write(store.runtime_path, {'sessions': [{'id': 'one', 'status': 'COMPLETED', 'event': past, 'outputPath': '/srv/one.m4a'}]})
    capture.set_import_mode(store, 'mine', 'courses')
    assert recorded(store) == ['Seminario'] and why(store, 'Dentista') == {('CANCELLED', 'NOT_A_LESSON')}
    assert capture_dashboard.dashboard(store)['sources'][0]['titles'] == []  # Nothing of it is still to come.


def test_the_lessons_of_a_series_are_one_name(calendar):
    calendar(*(one(f'law{number}', f'{LAW} (Lezione {number})', number) for number in range(1, 5)), one('one', 'Analisi 1', 1, 15), one('two', 'Analisi 2', 2, 15),
             one('gone', LAW, 9, extra='STATUS:CANCELLED\r\n'))
    store = calendar.store
    source, = capture_dashboard.dashboard(store)['sources']
    assert [(row['title'], row['count']) for row in source['titles']] == [(LAW, 4), ('Analisi 1', 1), ('Analisi 2', 1)]
    first = source['titles'][0]
    assert first['next'] == capture.iso(at(1)) and len(first['eventIDs']) == 4
    by_id = {event['id']: event for event in store.schedule()['events']}
    assert [by_id[key]['lessonNumber'] for key in first['eventIDs']] == [1, 2, 3, 4]
    # The next one that is recorded, not one that the student left out.
    capture_dashboard.edit_lesson(store, first['eventIDs'][0], {'recordingEnabled': False})
    row = capture_dashboard.dashboard(store)['sources'][0]['titles'][0]
    assert (row['count'], row['records'], row['next']) == (4, 3, capture.iso(at(2)))
    links.exclude_title(store, 'mine', LAW)
    assert recorded(store) == []


@pytest.mark.parametrize('first, second, same', [
    ('Fisica - Lezione 3', 'FISICA lezione 12', True), ('Lezione 1', 'Lezione 2', True), ('Fisica L03', 'Fisica', True),
    ('Fisica 1', 'Fisica 2', False), ('Diritto', 'Diritto Penale', False), ('🎉', '🎂', False), ('101', '102', False)])
def test_when_two_titles_are_one_name(first, second, same):
    assert (name_key(first) == name_key(second)) is same
    assert name_key(series_name(first)) == name_key(first)


@pytest.mark.skipif(sys.platform == 'win32', reason='The Linux recorder needs a POSIX system')
def test_the_linux_recorder_leaves_it_alone(calendar):
    from mynotes import capture_linux
    calendar(*MIXED)
    now = at(1, 11) + timedelta(minutes=30)  # The dentist and the dinner.
    assert not [event['title'] for event in map(capture_linux.lesson, calendar.store.schedule()['events']) if capture_linux.is_current(event, now)]
    now = at(0, 11) + timedelta(minutes=30)  # The lesson and the gym.
    assert [event['title'] for event in map(capture_linux.lesson, calendar.store.schedule()['events']) if capture_linux.is_current(event, now)] == [LAW]
