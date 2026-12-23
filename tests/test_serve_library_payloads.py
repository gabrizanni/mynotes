"""The payloads docs/SERVE.md gives for lesson edits and audio import, against the real engine."""
import os

import pytest

from serve_helpers import COURSE, Client, build_workspace, environment


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    monkeypatch = pytest.MonkeyPatch()
    tmp_path = tmp_path_factory.mktemp("payloads")
    workspace = build_workspace(tmp_path, monkeypatch)
    result = Client(workspace.root, environment(tmp_path))
    result.folder = tmp_path
    yield result
    result.close()
    monkeypatch.undo()


def lesson(client, number: int) -> dict:
    rows = client.call("library.lessons")["data"]["lessons"]
    return next(row for row in rows if row["course"] == COURSE and row["number"] == number and not row["hidden"])


def edit(client, **payload) -> dict:
    return client.request("library.editLesson", {"edit": payload})


def test_lesson_update_is_preview_token_confirm(client):
    row = lesson(client, 1)
    patch = {"title": "Synthetic introduction", "date": "2030-03-01T09:00:00+01:00",
             "end": "2030-03-01T10:30:00+01:00", "timezone": "Europe/Rome"}
    preview = edit(client, action="update", id=row["id"], patch=patch, preview=True)["result"]["data"]
    assert {"status", "token", "new_id", "before", "after", "affected", "renames"} == set(preview)
    assert preview["after"]["title"] == patch["title"] and lesson(client, 1)["title"] != patch["title"]
    saved = edit(client, action="update", id=row["id"], patch=patch, token=preview["token"])["result"]["data"]
    assert saved["status"] == "OK" and saved["id"] == row["id"]
    assert (lesson(client, 1)["title"], lesson(client, 1)["date"]) == (patch["title"], patch["date"])
    # The token belongs to one state: it does not confirm a second save.
    assert edit(client, action="update", id=row["id"], patch=patch, token=preview["token"])["error"]["code"] == -32001


def test_lesson_update_without_the_documented_shape_changes_nothing(client):
    row = lesson(client, 2)
    for payload in ({"title": "Outside patch"}, {"patch": {"title": "No token"}},
                    {"patch": {"date": "2030-03-02"}, "preview": True},
                    {"patch": {"date": "2030-03-02T09:00:00"}, "preview": True}):
        assert edit(client, action="update", id=row["id"], **payload)["error"]["code"] == -32001, payload
    assert lesson(client, 2) == row


def test_a_taken_number_answers_conflict_and_a_new_lesson_keeps_the_preview_id(client):
    row = lesson(client, 3)
    taken = edit(client, action="update", id=row["id"], patch={"number": 2}, preview=True)["result"]
    assert taken["exitCode"] == 0 and taken["data"]["status"] == "CONFLICT" and taken["data"]["conflicts"]
    patch = {"course": COURSE, "number": 9, "title": "Extra lesson"}
    preview = edit(client, action="create", patch=patch, preview=True)["result"]["data"]
    saved = edit(client, action="create", patch=patch, new_id=preview["new_id"], token=preview["token"])["result"]["data"]
    assert saved["id"] == preview["new_id"] == lesson(client, 9)["id"]


def test_audio_is_inspected_then_imported_with_a_date_that_has_an_offset(client):
    outside = client.folder / "outside"
    outside.mkdir()
    source = outside / "dictaphone.wav"
    data = bytearray((client.folder / "recordings" / f"{COURSE}-L01.wav").read_bytes())
    data[-2:] = b"\x01\x00"
    source.write_bytes(data)
    os.utime(source, (1_700_000_000, 1_700_000_000))
    row = client.call("library.inspectAudio", {"paths": [str(source)]})["data"]["files"][0]
    assert {"path", "name", "duration", "recorded_at", "size", "duplicate", "name_collision"} <= set(row)
    assert row["duplicate"] is False
    missing = client.request("library.inspectAudio", {"paths": [str(outside / "gone.wav")]})["error"]
    assert missing["code"] == -32001 and "non trovato" in missing["message"]

    target = lesson(client, 2)["id"]
    item = {"path": str(source), "target": target, "recorded_at": "2030-03-02T09:00:00"}
    assert client.request("library.importAudio", {"items": [item]})["error"]["code"] == -32001
    item["recorded_at"] += "+01:00"
    imported = client.call("library.importAudio", {"items": [item]}, timeout=120)["data"]
    assert imported["status"] == "OK" and imported["imported"][0]["duplicate"] is False
    assert imported["imported"][0]["recording_id"] in lesson(client, 2)["recording_ids"]
    assert source.exists()
    again = client.call("library.importAudio", {"paths": [str(source)]}, timeout=120)["data"]
    assert again["imported"][0]["duplicate"] is True
