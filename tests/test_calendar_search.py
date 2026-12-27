"""The student looks for a word in the names of their calendar, and what has it is a lesson of the course they choose."""
import json
from pathlib import Path

import pytest

from mynotes.capture_calendar import starts_words
from mynotes.cli import main
from mynotes.configuration import course_template
from mynotes.serve_assistant import ANSWER_NOTE, PANEL_NOTE
from test_calendar_only_lessons import LAW, PERSONAL, calendar, one, recorded, weekly  # noqa: F401
from test_capture import store  # noqa: F401

CASES = json.loads((Path(__file__).parent / "fixtures" / "calendar-search.json").read_text(encoding="utf-8"))
ANALYSIS = "Matematica analitica 2560"


@pytest.mark.parametrize("case", CASES, ids=[f"{c['title']}/{c['text']}" for c in CASES])
def test_a_search_finds_the_start_of_words(case):
    assert starts_words(case["title"], case["text"]) is case["matches"]


def run(store, *words, code=0):  # noqa: F811
    assert main(["capture", *words, "--workspace", str(store.workspace.root), "--json"]) == code


def with_course(store, code, name):  # noqa: F811
    settings = store.workspace.configuration_store().load()
    course = course_template()
    course.update(code=code, name=name)
    settings["courses"].append(course)
    store.workspace.configuration_store().save(settings)


def test_a_word_records_every_event_that_has_it_also_those_that_arrive_later(calendar, capsys):  # noqa: F811
    events = (weekly("maths", "Analisi - modulo A", count=3), *PERSONAL)
    calendar(*events)
    with_course(calendar.store, "CALC", ANALYSIS)
    assert recorded(calendar.store) == []
    calendar.offline()
    run(calendar.store, "add-search", "--source", "mine", "--course", "CALC", "--text", "anal")
    assert json.loads(capsys.readouterr().out)["records"] == 3
    assert recorded(calendar.store) == ["Analisi - modulo A"] * 3
    calendar(*events, one("new", "Analisi - esercitazione", 3))
    assert recorded(calendar.store).count("Analisi - esercitazione") == 1
    calendar.offline()
    run(calendar.store, "remove-search", "--source", "mine", "--text", "ANAL")
    assert recorded(calendar.store) == []
    assert calendar.store.config()["sources"][0]["mappings"] == []


def courses_of(store, title):  # noqa: F811
    return {event["courseCode"] for event in store.schedule()["events"] if event["title"] == title and event["eligibility"] == "SCHEDULED"}


def test_a_second_search_corrects_the_first(calendar, capsys):  # noqa: F811
    calendar(weekly("maths", ANALYSIS))
    with_course(calendar.store, "CALC", "Calcolo")
    run(calendar.store, "add-search", "--source", "mine", "--course", "LAW", "--text", "matem")
    run(calendar.store, "add-search", "--source", "mine", "--course", "CALC", "--text", "matematica")
    assert courses_of(calendar.store, ANALYSIS) == {"CALC"}
    run(calendar.store, "remove-search", "--source", "mine", "--text", "matematica")
    assert courses_of(calendar.store, ANALYSIS) == {"LAW"}


@pytest.mark.parametrize("words", ["matemat", "matematica"])
def test_the_longer_name_of_a_course_keeps_its_events(calendar, words, capsys):  # noqa: F811
    calendar(weekly("fin", "Matematica finanziaria"), weekly("maths", "Matematica", 1))
    with_course(calendar.store, "FIN", "Matematica finanziaria")
    with_course(calendar.store, "CALC", "Calcolo")
    run(calendar.store, "add-search", "--source", "mine", "--course", "CALC", "--text", words)
    assert courses_of(calendar.store, "Matematica finanziaria") == {"FIN"}
    assert courses_of(calendar.store, "Matematica") == {"CALC"}


def test_what_the_student_left_out_stays_out_whatever_is_searched(calendar, capsys):  # noqa: F811
    calendar(weekly("law", LAW), weekly("office", "Ricevimento diritto", 0, 14))
    run(calendar.store, "add-search", "--source", "mine", "--course", "LAW", "--text", "diritto")
    assert "Ricevimento diritto" in recorded(calendar.store)
    run(calendar.store, "exclude-title", "--source", "mine", "--title", "Ricevimento diritto")
    run(calendar.store, "add-search", "--source", "mine", "--course", "LAW", "--text", "diritto")
    assert recorded(calendar.store) == [LAW] * 3
    assert sum(m.get("search", False) for m in calendar.store.config()["sources"][0]["mappings"]) == 1


@pytest.mark.parametrize("words, course, source", [("an", "LAW", "mine"), ("x" * 81, "LAW", "mine"), ("diritto", "NONE", "mine"),
                                                   ("diritto", "LAW", "gone")])
def test_a_search_that_cannot_be_kept_changes_nothing(calendar, words, course, source):  # noqa: F811
    calendar(weekly("law", LAW))
    before = calendar.store.config()
    run(calendar.store, "add-search", "--source", source, "--course", course, "--text", words, code=2)
    assert calendar.store.config() == before


def test_the_assistant_of_the_app_only_proposes(calendar, monkeypatch):  # noqa: F811
    calendar(weekly("law", LAW))
    monkeypatch.setenv("MYNOTES_ASSISTANT_PANEL", "1")
    before = calendar.store.config()
    run(calendar.store, "add-search", "--source", "mine", "--course", "LAW", "--text", "diritto", code=2)
    assert calendar.store.config() == before
    for note in (PANEL_NOTE, ANSWER_NOTE):
        assert "state/chat-calendar.json" in note and "mynotes:/calendar/record?" in note


def test_the_assistant_reads_the_names_of_the_calendar_and_never_its_link(calendar):  # noqa: F811
    from mynotes.capture_dashboard import calendar_names
    calendar(weekly("law", LAW), *PERSONAL)
    text = calendar_names(calendar.store).read_text(encoding="utf-8")
    data = json.loads(text)
    assert "calendar.example.invalid/feed" not in text
    source, = data["calendars"]
    assert source["source"] == "mine" and source["takesProposals"]
    assert {row["title"]: (row["course"], row["recorded"]) for row in source["names"]}[LAW] == ("LAW", 3)
    assert "Palestra" in {row["title"] for row in source["names"]} and {"code": "LAW", "name": LAW} in data["courses"]
