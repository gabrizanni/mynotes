"""Timetables as universities write them, for a whole semester: each lesson is recorded, once, and what is left out is said."""
import pytest

from mynotes import capture, lesson_registry
from test_capture import store, subscription, feed, component  # noqa: F401
from test_capture_calendar_all import capable

WEEKLY = 'RRULE:FREQ=WEEKLY;COUNT=3\r\n'
CENTRAL_EUROPE = '''BEGIN:VTIMEZONE
TZID:{name}
BEGIN:STANDARD
DTSTART:16010101T030000
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:16010101T020000
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3
END:DAYLIGHT
END:VTIMEZONE
'''.replace('\n', '\r\n')


def complete(**values):
    return subscription(**{'importMode': 'all_timed', 'mappings': [], **values})


def in_zone(name, start, end, uid='one', title='Math', extra=''):
    return component(uid=uid, title=title, extra=extra).replace('DTSTART:20261012T100000Z', f'DTSTART;TZID={name}:{start}').replace(
        'DTEND:20261012T110000Z', f'DTEND;TZID={name}:{end}')


def lessons(data, old=(), details=None, report=None, **values):
    return capture.calendar_events(data, complete(**values), list(old), {c['code'] for c in details or [{'code': 'MATH'}]}, course_details=details, report=report)


@pytest.fixture
def connected(store, monkeypatch):  # noqa: F811
    """A calendar that the test changes: `connected(data)` connects it, then refreshes it."""
    capable(store, monkeypatch)

    def refresh(data, name='teaching', now=None, **values):
        monkeypatch.setattr(capture, 'download', lambda *_: (data, {}))
        if name not in {source['sourceID'] for source in store.config()['sources']}:
            return capture.connect(store, complete(sourceID=name, url=f'https://{name}.example.invalid/feed', **values))
        return capture.sync(store, source_id=name, now=now)
    refresh.store = store
    refresh.events = lambda: store.schedule()['events']
    return refresh


@pytest.mark.parametrize('name, zone, described', [
    ('W. Europe Standard Time', 'Europe/Berlin', True), ('W. Europe Standard Time', 'Europe/Berlin', False),
    ('/mozilla.org/20050126_1/Europe/Rome', 'Europe/Rome', True), ('Orario di Ateneo', 'Asia/Kolkata', True)])
def test_a_zone_with_a_name_of_its_own_keeps_its_hours(name, zone, described):
    """Outlook, Exchange and Mozilla do not use the IANA names."""
    weekly = in_zone(name, '20261019T100000', '20261019T110000', extra='RRULE:FREQ=WEEKLY;COUNT=3\r\nEXDATE;TZID=' + name + ':20261102T100000\r\n')
    report = {}
    events = lessons(feed(CENTRAL_EUROPE.format(name=name) if described else '', weekly), report=report, timezone='Asia/Kolkata')
    assert [e['startsAt'] for e in events] == ['2026-10-19T08:00:00Z', '2026-10-26T09:00:00Z']
    assert {e['timezone'] for e in events} == {zone} and report['excluded'] == 0


def test_what_is_left_out_is_said_with_its_reason(connected):
    holiday = 'BEGIN:VEVENT\r\nUID:holiday\r\nDTSTART;VALUE=DATE:20261012\r\nDTEND;VALUE=DATE:20261013\r\nSUMMARY:Holiday\r\nEND:VEVENT\r\n'
    answer = connected(feed(holiday, in_zone('Nowhere', '20261013T100000', '20261013T110000', title='Physics', extra=WEEKLY)))
    assert answer['summary']['excluded'] == 2
    assert answer['summary']['issues'] == [
        {'uid': 'holiday', 'title': 'Holiday', 'code': 'ALL_DAY_EVENT', 'startsAt': '2026-10-12', 'repeats': False,
         'reason': 'Dura tutto il giorno: non c’è un’ora in cui cominciare a registrare.'},
        {'uid': 'one', 'title': 'Physics', 'code': 'INVALID_TIMEZONE', 'startsAt': '2026-10-13T08:00:00Z', 'repeats': True,
         'reason': 'Il fuso orario non è riconosciuto, oppure quell’ora non esiste per il cambio dell’ora.'}]
    assert 'non contiene lezioni' not in answer['message'] and 'Eventi che non si possono registrare: 1. Il fuso orario' in answer['message']


def states(events):
    return [(e['eligibility'], e['lessonNumber']) for e in events]


@pytest.mark.parametrize('title', ['Fisica 2', 'Fisica - Aula L2', 'Fisica - Lezione 2'])
def test_a_number_that_repeats_every_week_is_not_the_number_of_a_lesson(connected, title):
    course = connected.store.workspace.configuration_store()
    settings = course.load()
    settings['courses'][0]['name'] = 'Fisica'
    course.save(settings)
    connected(feed(component(title=title, extra=WEEKLY)))
    assert states(connected.events()) == [('SCHEDULED', None)] * 3


def test_a_lesson_split_by_a_break_is_recorded_twice(connected):
    connected(feed(component(uid='before', title='Math Lesson 3'), component(uid='after', title='Math Lesson 3', start='20261012T111500Z', end='20261012T121500Z'),
                   component(uid='next', title='Math Lesson 4', start='20261013T100000Z', end='20261013T110000Z')))
    assert states(connected.events()) == [('SCHEDULED', None), ('SCHEDULED', None), ('SCHEDULED', 4)]


def test_a_number_in_two_calendars_stays_with_the_first_lesson(connected):
    connected(feed(component(uid='a', title='Math Lesson 3')))
    connected(feed(component(uid='b', title='Math Lesson 3', start='20261013T100000Z', end='20261013T110000Z')), name='other')
    assert states(connected.events()) == [('SCHEDULED', 3), ('SCHEDULED', None)]


def choose(store, title, **patch):  # noqa: F811
    """The student edits a lesson in its window."""
    row = next(row for row in lesson_registry.snapshot(store.workspace)['lessons'].values() if row['title'] == title)
    shown = lesson_registry.update_lesson(store.workspace, {'id': row['id'], 'patch': patch, 'preview': True})
    assert lesson_registry.update_lesson(store.workspace, {'id': row['id'], 'patch': patch, 'token': shown['token']})['status'] == 'OK'


def test_a_number_the_student_gave_is_not_taken_by_a_new_lesson(connected):
    edited = component(uid='b', title='Math', start='20261013T100000Z', end='20261013T110000Z')
    connected(feed(edited))
    choose(connected.store, 'Math', course='MATH', number=4)
    connected(feed(edited, component(uid='c', title='Math Lesson 4')))
    assert states(connected.events()) == [('SCHEDULED', None), ('SCHEDULED', 4)]
    rows = lesson_registry.snapshot(connected.store.workspace)['lessons'].values()
    assert {row['title']: row['number'] for row in rows} == {'Math Lesson 4': None, 'Math': 4}
