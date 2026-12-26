"""A renamed course keeps the lessons of the calendar, whose events go on with the old title."""
import json
from datetime import UTC, datetime

import pytest

from mynotes import capture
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
    ([('A1', 'Diritto'), ('B2', 'Law', 'diritto')], 'Tort', []),
    ([('A1', 'Diritto', 'DIRITTO')], 'Tort', ['DIRITTO']),
    ([('A1', 'diritto  privato')], 'Diritto Privato', []),
], ids=['its own code', 'the code of another', 'an alias of another', 'an alias already', 'only capitals and spaces'])
def test_the_old_name_is_not_added_twice_nor_taken_from_another_course(store, tmp_path, capsys, rows, new, aliases):  # noqa: F811
    courses(store, *rows)
    saved = edit(store, tmp_path, capsys, rows[0][0], name=new)
    assert (saved['name'], saved['aliases']) == (new, aliases)
