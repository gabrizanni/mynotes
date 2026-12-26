"""A renamed course keeps the lessons of the calendar, whose events go on with the old title."""
import json
from datetime import UTC, datetime

import pytest

from mynotes import capture
from mynotes.capture_courses import add_course
from mynotes.cli import main
from mynotes.configuration import course_template
from test_capture import component, feed, store, subscription  # noqa: F401
from test_capture_calendar_all import capable

BEFORE_THE_LESSONS = datetime(2026, 10, 1, tzinfo=UTC)


def courses(store, *rows):  # noqa: F811
    settings = store.workspace.configuration_store().load()
    settings['courses'] = [{**course_template(), 'code': code, 'name': name, 'aliases': list(aliases)} for code, name, *aliases in rows]
    store.workspace.configuration_store().save(settings)


def edit(store, tmp_path, capsys, code, **patch):  # noqa: F811
    file = tmp_path / 'edit.json'
    file.write_text(json.dumps(patch), encoding='utf-8')
    assert main(['course', 'edit', code, '--workspace', str(store.workspace.root), '--file', str(file)]) == 0
    capsys.readouterr()
    return next(c for c in store.workspace.configuration_store().load()['courses'] if c['code'] == code)


def test_the_lessons_to_come_stay_of_a_renamed_course(store, tmp_path, monkeypatch, capsys):  # noqa: F811
    capable(store, monkeypatch)
    courses(store, ('DIRINT', 'Diritto Internazionale'))
    data = feed(component(title='Diritto Internazionale', extra='RRULE:FREQ=WEEKLY;COUNT=3\r\n'))
    monkeypatch.setattr(capture, 'download', lambda *_: (data, {}))
    capture.subscribe(store, subscription(importMode='all_timed', mappings=[]))
    capture.sync(store, now=BEFORE_THE_LESSONS)
    assert [e['courseCode'] for e in store.schedule()['events']] == ['DIRINT'] * 3

    renamed = edit(store, tmp_path, capsys, 'DIRINT', name='Diritto UE')
    assert capture.sync(store, now=BEFORE_THE_LESSONS)['status'] == 'SYNCED'
    assert [e['courseCode'] for e in store.schedule()['events']] == ['DIRINT'] * 3
    assert renamed['aliases'] == ['Diritto Internazionale']


def test_the_old_name_goes_after_the_words_sent_with_the_new_one(store, tmp_path, capsys):  # noqa: F811
    courses(store, ('DIRINT', 'Diritto Internazionale'))
    assert edit(store, tmp_path, capsys, 'DIRINT', name='Diritto UE', aliases=['DUE'])['aliases'] == ['DUE', 'Diritto Internazionale']
    # An edit that keeps the name adds nothing: the student can take the old one away.
    assert edit(store, tmp_path, capsys, 'DIRINT', name='Diritto UE', aliases=['DUE'])['aliases'] == ['DUE']


@pytest.mark.parametrize('rows, new, aliases', [
    ([('MATH', 'Math')], 'Algebra', []),
    ([('A1', 'Stat'), ('STAT', 'Statistics')], 'Methods', []),
    ([('A1', 'Diritto'), ('B2', 'Law', 'diritto')], 'Tort', ['Diritto']),
    ([('A1', 'Diritto'), ('B2', 'DIRITTO')], 'Tort', []),
    ([('A1', 'Diritto', 'DIRITTO')], 'Tort', ['DIRITTO']),
    ([('A1', 'diritto  privato')], 'Diritto Privato', []),
], ids=['its own code', 'the code of another', 'an alias that another had lost', 'the name of another', 'an alias already', 'only capitals and spaces'])
def test_the_old_name_is_not_added_twice_nor_taken_from_another_course(store, tmp_path, capsys, rows, new, aliases):  # noqa: F811
    courses(store, *rows)
    saved = edit(store, tmp_path, capsys, rows[0][0], name=new)
    assert (saved['name'], saved['aliases']) == (new, aliases)


def timetable(store, monkeypatch, *titles):  # noqa: F811
    """Only the lessons of the courses are recorded, as a new calendar does: what no course has is left out, and nothing says so."""
    capable(store, monkeypatch)
    data = feed(*(component(uid=str(index), start=f'202610{12 + index}T100000Z', end=f'202610{12 + index}T110000Z', title=title)
                  for index, title in enumerate(titles)))
    monkeypatch.setattr(capture, 'download', lambda *_: (data, {}))
    capture.subscribe(store, subscription(importMode='courses', mappings=[]))

    def recorded():
        assert capture.sync(store, now=BEFORE_THE_LESSONS)['status'] == 'SYNCED'
        return {event['title']: event['courseCode'] for event in store.schedule()['events'] if event['eligibility'] == 'SCHEDULED'}
    return recorded


@pytest.mark.parametrize('before, name', [('DIRINT', 'Diritto Internazionale'), ('STORIA', 'Storia')], ids=['an alias', 'the code, made from the name'])
def test_a_new_course_with_the_old_name_of_another_gets_its_lessons(store, tmp_path, monkeypatch, capsys, before, name):  # noqa: F811
    monkeypatch.setenv('MYNOTES_USER_HOME', str(tmp_path / 'home'))
    courses(store, (before, name))
    recorded = timetable(store, monkeypatch, name, 'Diritto UE')
    edit(store, tmp_path, capsys, before, name='Diritto UE')
    assert recorded() == {name: before, 'Diritto UE': before}
    code = add_course(store.workspace, name.upper())['code']
    assert recorded() == {name: code, 'Diritto UE': before}
    assert all(name not in course['aliases'] for course in store.workspace.configuration_store().load()['courses'])


def test_two_courses_can_exchange_their_names(store, tmp_path, monkeypatch, capsys):  # noqa: F811
    courses(store, ('DIRINT', 'Diritto Internazionale'), ('ECOPOL', 'Economia Politica'))
    recorded = timetable(store, monkeypatch, 'Diritto Internazionale', 'Economia Politica')
    assert recorded() == {'Diritto Internazionale': 'DIRINT', 'Economia Politica': 'ECOPOL'}
    edit(store, tmp_path, capsys, 'DIRINT', name='Provvisorio')
    edit(store, tmp_path, capsys, 'ECOPOL', name='Diritto Internazionale')
    edit(store, tmp_path, capsys, 'DIRINT', name='Economia Politica')
    assert recorded() == {'Diritto Internazionale': 'ECOPOL', 'Economia Politica': 'DIRINT'}


def test_settings_saved_with_a_name_as_the_alias_of_another_course_are_read_right(store, monkeypatch):  # noqa: F811
    """The version before wrote them so: nobody has to rename anything again."""
    courses(store, ('DIRINT', 'Diritto UE'), ('DUE', 'Diritto Internazionale'))
    path = store.workspace.configuration_path
    saved = json.loads(path.read_text(encoding='utf-8'))
    saved['courses'][0]['aliases'] = ['Diritto  internazionale', 'DU']
    path.write_text(json.dumps(saved), encoding='utf-8')
    assert [course['aliases'] for course in store.workspace.configuration_store().load()['courses']] == [['DU'], []]
    assert timetable(store, monkeypatch, 'Diritto Internazionale')() == {'Diritto Internazionale': 'DUE'}
