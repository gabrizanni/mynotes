"""Two clients edit one course: the second save must not silently undo the first."""
import json

import pytest

from mynotes.cli import main
from mynotes.configuration import ConfigurationStore, course_template
from mynotes.memory import config_view
from mynotes.workspace import Workspace
from serve_helpers import COURSE, Client, build_workspace, environment


@pytest.fixture
def clients(tmp_path, monkeypatch):
    """Two `mynotes serve` processes on one workspace, like the desktop app and another window."""
    workspace = build_workspace(tmp_path, monkeypatch)
    env = environment(tmp_path)
    opened = [Client(workspace.root, env), Client(workspace.root, env)]
    yield workspace, *opened
    assert [client.close() for client in opened] == [0, 0]


def read(client) -> tuple[dict, str]:
    data = client.call("config.get")["data"]
    course = next(row for row in data["courses"] if row["code"] == COURSE)
    return course, data["courseRevisions"][COURSE]


def test_a_stale_course_save_is_refused_and_the_first_edit_survives(clients):
    workspace, first, second = clients
    course_a, revision_a = read(first)
    course_b, revision_b = read(second)
    assert revision_a == revision_b
    course_a["name"], course_b["assessment"] = "Renamed by the first client", "Oral exam"
    saved = first.call("course.edit", {"code": COURSE, "course": course_a, "expectedRevision": revision_a})
    assert saved["exitCode"] == 0 and saved["data"]["status"] == "SAVED" and saved["data"]["code"] == COURSE

    refused = second.request("course.edit", {"code": COURSE, "course": course_b, "expectedRevision": revision_b})["error"]
    assert refused["code"] == -32001 and refused["data"]["code"] == "COURSE_CONFLICT"
    stored, current = read(second)
    assert stored["name"] == "Renamed by the first client" and stored["assessment"] != "Oral exam"
    assert current == saved["data"]["revision"] != revision_b

    # Reread, apply the change again, save: both edits are kept.
    stored["assessment"] = "Oral exam"
    again = second.call("course.edit", {"code": COURSE, "course": stored, "expectedRevision": current})
    final, revision = read(first)
    assert (final["name"], final["assessment"]) == ("Renamed by the first client", "Oral exam")
    assert revision == again["data"]["revision"]


def test_the_config_topic_carries_the_same_revisions(clients):
    workspace, first, second = clients
    snapshot = first.call("watch.subscribe", {"topics": ["config"]})["snapshots"]["config"]
    assert snapshot["data"] == first.call("config.get")["data"]
    second.call("course.edit", {"code": COURSE, "course": {"name": "Other"}})
    changed = first.notification("config.changed")
    assert changed["data"]["courseRevisions"][COURSE] == read(second)[1] != snapshot["data"]["courseRevisions"][COURSE]


def test_clients_without_a_revision_keep_working(clients):
    workspace, first, _ = clients
    answer = first.call("course.edit", {"code": COURSE, "course": {"assessment": "Written exam"}})
    assert answer == {"exitCode": 0, "data": None, "text": "Course configuration saved: edit.\n"}
    assert read(first)[0]["assessment"] == "Written exam"


@pytest.fixture
def workspace(tmp_path):
    result = Workspace.from_value(tmp_path / "private")
    result.initialize()
    configuration = result.configuration_store().load()
    configuration["courses"] = [{**course_template(), "code": code, "name": code} for code in ("QNT9", "OPS7")]
    result.configuration_store().save(configuration)
    return result


def edit(workspace, tmp_path, capsys, code: str, patch: dict, *options: str) -> tuple[int, str]:
    file = tmp_path / "patch.json"
    file.write_text(json.dumps(patch), encoding="utf-8")
    exit_code = main(["course", "edit", code, "--workspace", str(workspace.root), "--file", str(file), *options])
    return exit_code, capsys.readouterr().out


def revisions(workspace, capsys) -> dict:
    assert main(["config", "show", "--workspace", str(workspace.root), "--json"]) == 0
    return json.loads(capsys.readouterr().out)["courseRevisions"]


def test_only_changes_to_the_same_course_conflict(workspace, tmp_path, capsys):
    before = revisions(workspace, capsys)
    assert set(before) == {"QNT9", "OPS7"}
    assert edit(workspace, tmp_path, capsys, "OPS7", {"assessment": "Project"})[0] == 0
    assert revisions(workspace, capsys)["QNT9"] == before["QNT9"]
    exit_code, output = edit(workspace, tmp_path, capsys, "qnt9", {"name": "Methods"}, "--expected-revision", before["QNT9"])
    assert exit_code == 0
    assert json.loads(output) == {"status": "SAVED", "code": "QNT9", "revision": revisions(workspace, capsys)["QNT9"]}


@pytest.mark.parametrize("stale", ["", "0" * 64])
def test_a_wrong_or_empty_revision_saves_nothing(workspace, tmp_path, capsys, stale):
    before = workspace.configuration_path.read_bytes()
    exit_code, output = edit(workspace, tmp_path, capsys, "QNT9", {"name": "Lost"}, "--expected-revision", stale)
    assert exit_code != 0 and "altra finestra" in output
    assert workspace.configuration_path.read_bytes() == before


def test_the_revisions_are_never_stored(workspace, tmp_path, capsys):
    revision = revisions(workspace, capsys)["QNT9"]
    exit_code, output = edit(workspace, tmp_path, capsys, "QNT9", {"code": "QNT10"}, "--expected-revision", revision)
    assert exit_code == 0 and json.loads(output)["code"] == "QNT10"
    assert "courseRevisions" not in json.loads(workspace.configuration_path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("other,revised,refused", [
    ("QNT9", True, "altra finestra"), ("OPS7", True, None), ("OPS7", False, "altra finestra")],
    ids=["same course", "another course", "no revision"])
def test_a_save_that_lands_after_the_settings_were_read(workspace, tmp_path, capsys, monkeypatch, other, revised, refused):
    """The other client saves between this command's read and its own save, so only a check under the lock sees it."""
    revision = revisions(workspace, capsys)["QNT9"]
    update, meanwhile = ConfigurationStore.update, []

    def late(store, transform, **options):
        if not meanwhile:
            meanwhile.append(other)
            update(store, lambda current: {**current, "courses": [
                {**course, "assessment": "Saved meanwhile"} if course["code"] == other else course for course in current["courses"]]})
        return update(store, transform, **options)

    monkeypatch.setattr(ConfigurationStore, "update", late)
    options = ("--expected-revision", revision) if revised else ()
    exit_code, output = edit(workspace, tmp_path, capsys, "QNT9", {"name": "Methods"}, *options)
    assert meanwhile == [other]
    saved = {course["code"]: course for course in workspace.configuration_store().load()["courses"]}
    assert saved[other]["assessment"] == "Saved meanwhile"
    assert saved["QNT9"]["name"] == ("QNT9" if refused else "Methods")
    assert (exit_code != 0 and refused in output) if refused else exit_code == 0


def test_creating_folders_leaves_the_answer_readable(workspace, tmp_path, capsys):
    folder = tmp_path / "course folder"
    file = tmp_path / "patch.json"
    file.write_text(json.dumps({"folders": {"materials": str(folder)}}), encoding="utf-8")
    revision = revisions(workspace, capsys)["QNT9"]
    assert main(["course", "edit", "QNT9", "--workspace", str(workspace.root), "--file", str(file),
                 "--expected-revision", revision, "--create-missing-dirs"]) == 0
    printed = capsys.readouterr()
    assert json.loads(printed.out) == {"status": "SAVED", "code": "QNT9", "revision": revisions(workspace, capsys)["QNT9"]}
    assert folder.is_dir() and str(folder) in printed.err


def test_a_linked_word_is_only_a_name_until_it_is_written(tmp_path):
    word = tmp_path / "Università" / "STATS_COURSE_NOTES.docx"
    linked = {**course_template(), "code": "STATS", "files": {"handout": str(word), "personal_notes": ""}}
    saved = {"courses": [linked, {**course_template(), "code": "NONE"}]}
    assert config_view(saved)["courseWordExists"] == {"STATS": False, "NONE": False}
    word.parent.mkdir()
    word.write_bytes(b"docx")
    assert config_view(saved)["courseWordExists"] == {"STATS": True, "NONE": False}


def test_the_folder_of_a_course_is_said_to_be_there_only_when_it_is(tmp_path):
    folder = tmp_path / "Università" / "Statistics"
    linked = {**course_template(), "code": "STATS", "folders": {**course_template()["folders"], "materials": str(folder)}}
    saved = {"courses": [linked, {**course_template(), "code": "NONE"}]}
    assert config_view(saved)["courseFolderExists"] == {"STATS": False, "NONE": False}
    folder.mkdir(parents=True)
    assert config_view(saved)["courseFolderExists"] == {"STATS": True, "NONE": False}
