"""Timetables as universities write them, for a whole semester: each lesson is recorded, once, and what is left out is said."""
from datetime import UTC, datetime

import pytest

from mynotes import capture, capture_dashboard, lesson_registry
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


MONDAY = component(uid='math@university', title='Math')
TUESDAY = component(uid='math@university', title='Math', start='20261013T100000Z', end='20261013T110000Z')
FRIDAY = component(uid='math@university', title='Math', start='20261016T100000Z', end='20261016T110000Z', extra=WEEKLY)


def test_lessons_that_share_one_uid_are_all_recorded(connected):
    connected(feed(MONDAY))
    first, = connected.events()
    connected(feed(MONDAY, TUESDAY, FRIDAY, MONDAY))
    shown = connected.events()
    assert [e['startsAt'][5:10] for e in shown] == ['10-12', '10-13', '10-16', '10-23', '10-30'] and {e['eligibility'] for e in shown} == {'SCHEDULED'}
    assert (shown[0]['id'], shown[0]['recordingID']) == (first['id'], first['recordingID'])
    connected(feed(MONDAY, TUESDAY, FRIDAY))
    assert [e['id'] for e in connected.events()] == [e['id'] for e in shown]


def test_one_of_the_lessons_that_share_a_uid_is_cancelled_or_unreadable_alone(connected):
    connected(feed(MONDAY, TUESDAY.replace('SUMMARY', 'STATUS:CANCELLED\r\nSUMMARY'), FRIDAY.replace('RRULE', 'X-RULE').replace('DTEND:20261016T11', 'DTEND:20261016T09')))
    assert [(e['startsAt'][5:10], e['eligibility']) for e in connected.events()] == [('10-12', 'SCHEDULED'), ('10-13', 'CANCELLED')]


def test_one_moved_lesson_of_a_series_that_shares_its_uid_is_recorded_once(connected):
    moved = component(uid='math@university', title='Math', start='20261024T140000Z', end='20261024T150000Z', extra='RECURRENCE-ID:20261023T100000Z\r\n')
    connected(feed(MONDAY, TUESDAY, FRIDAY, moved))
    assert [e['startsAt'][5:10] for e in connected.events()] == ['10-12', '10-13', '10-16', '10-24', '10-30']


def test_a_new_version_of_an_event_is_not_a_second_lesson():
    events = lessons(feed(MONDAY.replace('SUMMARY', 'SEQUENCE:0\r\nSUMMARY'), TUESDAY.replace('SUMMARY', 'SEQUENCE:1\r\nSUMMARY')))
    assert [e['startsAt'][5:10] for e in events] == ['10-13']


def test_this_and_the_following_lessons_moved(connected):
    series = component(title='Math', extra='RRULE:FREQ=WEEKLY;COUNT=4\r\n')
    moved = component(title='Math', start='20261019T140000Z', end='20261019T150000Z', extra='RECURRENCE-ID;RANGE=THISANDFUTURE:20261019T100000Z\r\n')
    connected(feed(series, moved))
    shown = connected.events()
    assert [e['startsAt'][5:13] for e in shown] == ['10-12T10', '10-19T14', '10-26T14', '11-02T14'] and {e['eligibility'] for e in shown} == {'SCHEDULED'}
    connected(feed(series, moved))
    assert [e['id'] for e in connected.events()] == [e['id'] for e in shown]


def test_a_title_on_several_lines_is_recorded(connected):
    connected(feed(component(title='Math\\nRoom 5\tBuilding A')))
    assert [(e['title'], e['courseCode'], e['eligibility']) for e in connected.events()] == [('Math Room 5 Building A', 'MATH', 'SCHEDULED')]


def test_a_description_in_html_does_not_make_the_calendar_a_web_page(connected):
    answer = connected(feed(component(extra='X-ALT-DESC;FMTTYPE=text/html:<!DOCTYPE HTML><html><body>Room 5</body></html>\r\n')))
    assert answer['status'] == 'CONNECTED' and states(connected.events()) == [('SCHEDULED', None)]


def test_a_calendar_that_is_empty_for_a_day_keeps_its_lessons(connected):
    semester = feed(component(uid='a', title='Math Lesson 1'), component(uid='b', title='Math Lesson 2', start='20261019T100000Z', end='20261019T110000Z'))
    connected(semester)
    between = datetime(2026, 10, 14, tzinfo=UTC)
    answer = connected(feed(), now=between)
    assert answer['status'] == 'SYNC_FAILED' and answer['sources'][0]['code'] == 'CALENDAR_EMPTY' and 'è vuoto' in answer['message']
    assert {e['eligibility'] for e in connected.events()} == {'SCHEDULED'}
    assert capture.read_json(connected.store.directory / 'sync.json')['sources']['teaching']['nextAttempt'] == '2026-10-14T00:15:00Z'
    assert connected(semester, now=between)['status'] == 'SYNCED'


def test_a_calendar_may_be_empty_after_its_last_lesson_or_when_it_cancels(connected):
    lesson = component(title='Math')
    connected(feed(lesson))
    before = datetime(2026, 10, 10, tzinfo=UTC)
    assert connected(feed(lesson.replace('SUMMARY', 'STATUS:CANCELLED\r\nSUMMARY')), now=before)['status'] == 'SYNCED'
    assert connected(feed(lesson), now=before)['status'] == 'SYNCED'
    assert connected(feed(), now=datetime(2026, 10, 13, tzinfo=UTC))['status'] == 'SYNCED'


def test_an_empty_download_is_a_fault_also_after_a_cancellation_and_a_deleted_event_is_not(connected):
    past, ahead, off = (component(uid=uid, title='Math', start=f'202610{day}T100000Z', end=f'202610{day}T110000Z') for uid, day in (('p', 12), ('a', 15), ('c', 16)))
    now = datetime(2026, 10, 14, tzinfo=UTC)
    connected(feed(past, ahead, off))
    connected(feed(past, ahead, off.replace('SUMMARY', 'STATUS:CANCELLED\r\nSUMMARY')), now=now)
    assert connected(feed(), now=now)['sources'][0]['code'] == 'CALENDAR_EMPTY'
    assert chosen(connected.events()) == {'p': 'SCHEDULED', 'a': 'SCHEDULED', 'c': 'CALENDAR_CANCELLED'}
    assert connected(feed(past), now=now)['status'] == 'SYNCED', 'the student has removed what was still to come'
    assert chosen(connected.events())['a'] == 'EVENT_DISAPPEARED'


@pytest.mark.parametrize('mode', ['all_timed', 'mapped'])
def test_the_last_day_of_the_period_and_of_a_series_counts(store, mode):  # noqa: F811
    mappings = subscription()['mappings']
    until = lambda day, last: capture.calendar_events(  # noqa: E731
        feed(component(title='Math', extra=f'RRULE:FREQ=WEEKLY;UNTIL={last}\r\n')),
        capture.prepare_source(store, subscription(periodStart='2026-10-12', periodEnd=day, mappings=mappings)) | {'importMode': mode}, [], {'MATH'})
    assert [e['startsAt'][5:10] for e in until('2026-10-26', '20261130T235959Z')] == ['10-12', '10-19', '10-26']
    assert [e['startsAt'][5:10] for e in until('2026-12-01', '20261026')] == ['10-12', '10-19', '10-26']


def chosen(events):
    return {e['id'].split(':')[1]: e.get('reasonCode') or e['eligibility'] for e in events}


def test_the_same_lesson_in_two_calendars_is_recorded_once(connected):
    connected(feed(component(uid='a', title='Math'), component(uid='c', title='Seminar', start='20261013T100000Z', end='20261013T110000Z')))
    connected(feed(component(uid='b', title='Math Lesson 3'), component(uid='d', title='seminar', start='20261013T100000Z', end='20261013T110000Z')), name='other')
    assert chosen(connected.events()) == {'a': 'SCHEDULED', 'b': 'SAME_LESSON', 'c': 'SCHEDULED', 'd': 'SAME_LESSON'}
    assert [(e['courseCode'], e['lessonNumber']) for e in connected.events() if e['eligibility'] == 'SCHEDULED'] == [('MATH', 3), (None, None)]
    assert next(e['reason'] for e in connected.events() if e['id'].endswith('b:single')) == 'È la stessa lezione di «Math»: si registra una volta sola.'
    before = connected.events()
    source = capture.read_json(connected.store.config_path)['sources'][0]
    assert source['sourceID'] == 'teaching' and capture.subscribe(connected.store, source)
    capture.configure(connected.store, {'refreshHours': 1})
    assert connected.events() == before


def test_a_lesson_wins_over_office_hours_and_two_courses_stay_in_conflict(connected):
    settings = connected.store.workspace.configuration_store().load()
    settings['courses'].append({**settings['courses'][0], 'code': 'PHYS', 'name': 'Physics', 'aliases': []})
    connected.store.workspace.configuration_store().save(settings)
    office = component(uid='office', title='Office hours', end='20261012T130000Z')
    connected(feed(office, component(uid='math', title='Math', start='20261012T103000Z', end='20261012T113000Z')))
    assert chosen(connected.events()) == {'office': 'OTHER_LESSON', 'math': 'SCHEDULED'}
    connected(feed(office, component(uid='math', title='Math'), component(uid='phys', title='Physics')))
    assert chosen(connected.events()) == {'office': 'OTHER_LESSON', 'math': 'SCHEDULE_CONFLICT', 'phys': 'SCHEDULE_CONFLICT'}


def test_two_overlapping_parts_of_one_course_are_one_recording(connected):
    connected(feed(component(uid='a', title='Math'), component(uid='b', title='Math', start='20261012T103000Z', end='20261012T120000Z'),
                   component(uid='c', title='Seminar', start='20261012T123000Z', end='20261012T133000Z')))
    assert chosen(connected.events()) == {'a': 'SCHEDULED', 'b': 'OTHER_LESSON', 'c': 'SCHEDULED'}
    first = connected.events()[0]
    assert (first['startsAt'], first['endsAt'], first['stopAt']) == ('2026-10-12T10:00:00Z', '2026-10-12T12:00:00Z', '2026-10-12T12:02:00Z')


def test_the_number_in_the_title_wins_unless_the_student_or_a_recording_has_another(connected):
    titled = lambda *numbers: feed(*(component(uid=uid, title=f'Math Lesson {number}' if number else 'Math', start=f'202610{day}T100000Z', end=f'202610{day}T110000Z')  # noqa: E731
                                     for uid, day, number in zip('abcde', (12, 13, 14, 15, 16), numbers) if number is not None))
    now = datetime(2026, 10, 13, 12, tzinfo=UTC)
    numbers = lambda: {e['id'].split(':')[1]: e['lessonNumber'] for e in connected.events() if e['eligibility'] == 'SCHEDULED'}  # noqa: E731
    connected(titled(1, 2, 3, 4, 5))
    choose(connected.store, 'Math Lesson 5', course='MATH', number=9)
    connected(titled(7, 2, None, 3, 4), now=now)
    assert numbers() == {'a': 1, 'b': 2, 'd': 3, 'e': 9}
    rows = {row['date'][5:10]: row['number'] for row in lesson_registry.snapshot(connected.store.workspace)['lessons'].values()}
    assert (rows['10-12'], rows['10-15'], rows['10-16']) == (1, 3, 9)


def math(uid, day, title, hour=10):
    return component(uid=uid, title=title, start=f'202610{day}T{hour}0000Z', end=f'202610{day}T{hour + 1}0000Z')


def test_a_lesson_already_begun_keeps_its_number_whatever_another_calendar_brings(connected):
    numbers = lambda: {e['id'].split(':')[1]: e['lessonNumber'] for e in connected.events()}  # noqa: E731
    connected(feed(math('a', 14, 'Math Lesson 3')))
    connected(feed(math('b', 12, 'Math tutorial Lesson 3'), math('c', 13, 'Math tutorial Lesson 4')), name='other')
    assert numbers() == {'a': 3, 'b': None, 'c': 4}
    connected(feed(math('a', 14, 'Math Lesson 3'), math('d', 20, 'Math Lesson 4')))
    assert numbers() == {'a': 3, 'b': None, 'c': 4, 'd': None}, 'the calendar connected first has a new lesson, but this number is taken'


def test_after_0_5_0_a_number_is_of_the_lesson_that_was_recorded(connected):
    """It left the same number to both, in conflict: the audio says whose it is, not which calendar came first."""
    store = connected.store
    connected(feed(math('a', 14, 'Math tutorial Lesson 3')))
    connected(feed(math('b', 12, 'Math Lesson 3')), name='other')
    schedule = store.schedule()
    for event in schedule['events']:
        event.update(lessonNumber=3, eligibility='CONFLICT', reasonCode='SCHEDULE_CONFLICT')
    store.save(store.schedule_path, schedule)
    recorded = next(event for event in schedule['events'] if event['sourceID'] == 'other')
    capture.atomic_json_write(store.runtime_path, {'sessions': [{'event': recorded, 'outputPath': '/recordings/MATH_L03.m4a'}, {'event': schedule['events'][0], 'outputPath': None}]})
    connected(feed(math('b', 12, 'Math Lesson 3')), name='other')
    assert {event['sourceID']: event['lessonNumber'] for event in connected.events()} == {'teaching': None, 'other': 3}


def test_a_lesson_being_recorded_before_its_hour_has_begun(store, monkeypatch):  # noqa: F811
    start = datetime.now(UTC) + capture.timedelta(minutes=10)
    lesson = lambda source, when: capture.normalize_event({'courseCode': 'MATH', 'lessonNumber': 3, 'title': 'Math', 'recordingID': source * 32, 'startsAt': when,  # noqa: E731
                                                           'endsAt': when + capture.timedelta(hours=1)}, {'MATH'}, source)
    events = [lesson('a', start + capture.timedelta(days=3)), lesson('b', start)]
    numbers = {events[1]['id']: ('MATH', 3)}
    for margin, kept in ((0, 'a'), (900, 'b')):
        config = {'sources': [{'sourceID': 'a'}, {'sourceID': 'b'}], 'recordBeforeSeconds': margin, 'recordAfterSeconds': 0}
        assert [e['sourceID'] for e in capture.validate_windows(events, config, numbers) if e['lessonNumber']] == [kept]


@pytest.mark.parametrize('damaged', ['', '{}', '{oops', '{"schemaVersion": 1, "revision": 4, "events": null}'])
def test_a_damaged_schedule_is_made_again_at_the_next_refresh(connected, damaged):
    data = feed(math('a', 12, 'Math Lesson 1'), math('b', 14, 'Math Lesson 2'))
    connected(data)
    connected.store.schedule_path.write_text(damaged)
    assert connected(data)['status'] == 'SYNCED' and [e['lessonNumber'] for e in connected.events()] == [1, 2]


def test_a_lesson_already_begun_keeps_its_course_when_the_courses_change():
    first, later = {'code': 'ECON', 'name': 'Economia', 'aliases': []}, {'code': 'AZIE', 'name': 'Economia aziendale', 'aliases': []}
    data = feed(math('a', 12, 'Economia aziendale Lezione 3'))
    before = lessons(data, details=[first])
    after = lessons(data, old=before, details=[first, later])
    assert [(e['courseCode'], e['lessonNumber']) for e in before + after] == [('ECON', 3)] * 2
    assert [e['courseCode'] for e in lessons(data, details=[first, later])] == ['AZIE']


def test_a_number_given_by_hand_and_a_short_title_do_not_share_a_file_name(connected):
    connected(feed(math('a', 12, 'Math')))
    choose(connected.store, 'Math', course='MATH', number=3)
    connected(feed(math('a', 12, 'Math'), math('b', 14, 'MATH 3')))
    assert [(e['lessonNumber'], e.get('uniqueName')) for e in connected.events()] == [(3, None), (None, True)]


def test_a_removed_lesson_gives_its_number_back(connected):
    connected(feed(math('a', 12, 'Math'), math('b', 14, 'Math')))
    choose(connected.store, 'Math', course='MATH', number=3)
    numbered = next(e['id'].split(':')[1] for e in connected.events() if e['lessonNumber'] == 3)
    days = {'a': math('a', 12, 'Math'), 'b': math('b', 14, 'Math')}
    days[numbered] = days[numbered].replace('SUMMARY', 'STATUS:CANCELLED\r\nSUMMARY')
    connected(feed(*days.values(), math('c', 16, 'Math Lesson 3')))
    assert [e['lessonNumber'] for e in connected.events() if e['eligibility'] == 'SCHEDULED'] == [None, 3]


def test_a_lesson_gives_way_only_to_one_that_is_recorded(connected):
    settings = connected.store.workspace.configuration_store().load()
    settings['courses'].append({**settings['courses'][0], 'code': 'PHYS', 'name': 'Physics', 'aliases': []})
    connected.store.workspace.configuration_store().save(settings)
    connected(feed(component(uid='p', title='Physics', start='20261012T080000Z', end='20261012T100000Z'),
                   component(uid='m', title='Math', start='20261012T090000Z', end='20261012T110000Z'),
                   component(uid='n', title='Math', start='20261012T100000Z', end='20261012T120000Z')))
    assert set(chosen(connected.events()).values()) == {'SCHEDULE_CONFLICT'}


def test_a_course_added_later_reaches_the_lessons_after_an_edit(connected):
    data = feed(component(uid='a', title='Math'), component(uid='b', title='Physics Lesson 2', start='20261013T100000Z', end='20261013T110000Z'))
    connected(data)
    choose(connected.store, 'Math', course='MATH', number=1)
    settings = connected.store.workspace.configuration_store().load()
    settings['courses'].append({**settings['courses'][0], 'code': 'PHYS', 'name': 'Physics', 'aliases': []})
    connected.store.workspace.configuration_store().save(settings)
    connected(data)
    assert [(e['courseCode'], e['lessonNumber']) for e in connected.events()] == [('MATH', 1), ('PHYS', 2)]


def test_new_uids_at_every_download_do_not_make_new_lessons(connected):
    days = ('20261012', '20261013')
    download = lambda n: feed(*(component(uid=f'{day}-{n}', title='Math', start=f'{day}T100000Z', end=f'{day}T110000Z') for day in days))  # noqa: E731
    connected(download(0))
    capture_dashboard.edit_lesson(connected.store, connected.events()[1]['id'], {'recordingEnabled': False})
    first = connected.events()
    for n in (1, 2, 2):
        connected(download(n))
        assert [(e['id'], e['recordingID'], e['eligibility']) for e in connected.events()] == [(e['id'], e['recordingID'], e['eligibility']) for e in first]
    assert [e['eligibility'] for e in first] == ['SCHEDULED', 'CANCELLED']


@pytest.mark.parametrize('title, rules, course', [
    ('Economia aziendale - Lezione 4', [('Economia', 'ECON')], 'AZIE'), ('AZIE Economia', [('Economia', 'ECON')], 'ECON'),
    ('Economia, turno A', [('Economia', 'ECON')], 'ECON'), ('Economia aziendale', [], 'AZIE'),
    ('Economia aziendale', [('Economia aziendale', 'ECON')], 'ECON'), ('Economia aziendale', [('aziendale', 'ECON')], 'AZIE')])
def test_the_whole_name_of_a_course_wins_over_a_rule_on_a_part_of_it(title, rules, course):
    details = [{'code': 'ECON', 'name': 'Economia', 'aliases': []}, {'code': 'AZIE', 'name': 'Economia aziendale', 'aliases': []}]
    event, = lessons(feed(component(title=title.replace(',', '\\,'))), details=details, mappings=[{'match': match, 'courseCode': code} for match, code in rules])
    assert event['courseCode'] == course


def test_the_lessons_of_0_5_0_keep_their_identity_and_their_edits(connected):
    """The files as 0.5.0 left them: lessons in conflict, one of three with the same UID, a lesson left out and one with a course by hand."""
    day = lambda n, uid, title: component(uid=uid, title=title, start=f'202610{n}T100000Z', end=f'202610{n}T110000Z')  # noqa: E731
    data = feed(day(12, 'u', 'Math'), day(13, 'u', 'Math'), component(uid='w', title='Math 2', start='20261014T100000Z', end='20261014T110000Z', extra=WEEKLY),
                day(15, 's', 'Seminar'), day(16, 'x', 'Math Lesson 8'))
    connected(data)

    def saved(uid, occurrence, moment, title, number=None, **state):
        event = {'id': f'teaching:{uid}:{occurrence}', 'sourceID': 'teaching', 'courseCode': None if title == 'Seminar' else 'MATH', 'lessonNumber': number, 'title': title,
                 'startsAt': moment, 'endsAt': moment.replace('T10', 'T11'), 'timezone': 'UTC', 'eligibility': 'SCHEDULED', 'reason': '', 'recordAt': moment,
                 'stopAt': moment.replace('T10:00', 'T11:02'), 'calendarUID': uid, 'originalOccurrence': moment, 'associationState': 'resolved', 'candidateCourses': []}
        return {**event, 'recordingID': capture.hashlib.sha256(event['id'].encode()).hexdigest()[:32], **state}
    clash = {'eligibility': 'CONFLICT', 'reason': 'Overlapping lectures or duplicate course/lesson', 'reasonCode': 'SCHEDULE_CONFLICT'}
    old = [saved('u', 'single', '2026-10-12T10:00:00Z', 'Math'), saved('s', 'single', '2026-10-15T10:00:00Z', 'Seminar'), saved('x', 'single', '2026-10-16T10:00:00Z', 'Math Lesson 8', 8),
           *(saved('w', f'2026-10-{n}T10:00:00Z', f'2026-10-{n}T10:00:00Z', 'Math 2', 2, **clash) for n in (14, 21, 28))]
    state = connected.store.directory
    for name in ('schedule', 'source-events'):
        capture.atomic_json_write(state / f'{name}.json', {'schemaVersion': 1, 'revision': 1, 'events': old})
    capture.atomic_json_write(state / 'overrides.json', {'schemaVersion': 1, 'events': {old[2]['id']: {'recordingEnabled': False}}})
    capture.atomic_json_write(state / 'associations.json', {'schemaVersion': 1, 'recordings': {
        old[1]['recordingID']: {'courseCode': 'MATH', 'lessonNumber': 5, 'associationState': 'resolved', 'history': []}}})
    for _ in range(2):
        connected(data)
        shown = {e['id']: e for e in connected.events()}
        assert {e['id']: e['recordingID'] for e in old}.items() <= {key: e['recordingID'] for key, e in shown.items()}.items()
        assert set(shown) - {e['id'] for e in old} == {'teaching:u:2026-10-13T10:00:00Z'}
        assert {key.split(':', 1)[1]: (e['eligibility'], e['courseCode'], e['lessonNumber']) for key, e in shown.items() if ':w:' not in key} == {
            'u:single': ('SCHEDULED', 'MATH', None), 'u:2026-10-13T10:00:00Z': ('SCHEDULED', 'MATH', None),
            's:single': ('SCHEDULED', 'MATH', 5), 'x:single': ('CANCELLED', 'MATH', 8)}
        assert {(e['eligibility'], e['lessonNumber']) for key, e in shown.items() if ':w:' in key} == {('SCHEDULED', None)}


def test_a_lesson_put_where_another_one_was_is_a_new_lesson(connected):
    moved = lambda day: component(uid='a', title='Math', start=f'202610{day}T100000Z', end=f'202610{day}T110000Z')  # noqa: E731
    connected(feed(moved(12)))
    first, = connected.events()
    connected(feed(component(uid='b', title='Math'), moved(13)))
    assert [e['id'] == first['id'] for e in connected.events()] == [False, True]
