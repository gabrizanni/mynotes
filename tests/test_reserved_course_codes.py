"""A course code becomes a folder name: Windows refuses some of them."""
import json

import pytest

from mynotes.capture_courses import add_course
from mynotes.cli import main
from mynotes.configuration import RESERVED_CODES
from test_providers_quality import configured_workspace


def codes(workspace):
    return [course["code"] for course in workspace.configuration_store().load()["courses"]]


@pytest.mark.parametrize("name", ["Con", "AUX", "Com 1", "LPT9"])
def test_a_name_that_windows_reserves_gives_another_code(tmp_path, name):
    workspace = configured_workspace(tmp_path)
    code = add_course(workspace, name)["course"]["code"]
    assert code not in RESERVED_CODES and code in codes(workspace)


def test_a_reserved_code_is_refused_for_a_new_course_and_kept_for_an_old_one(tmp_path, capsys):
    workspace = configured_workspace(tmp_path)
    before = codes(workspace)
    request = tmp_path / "course.json"
    request.write_text(json.dumps({"code": "con", "name": "Contabilità"}), encoding="utf-8")
    assert main(["course", "add", "--workspace", str(workspace.root), "--file", str(request)]) != 0
    printed = capsys.readouterr()
    assert "scegli un’altra sigla" in printed.out + printed.err and codes(workspace) == before
    store = workspace.configuration_store()
    settings = store.load()
    settings["courses"][0]["code"] = "CON"
    store.save(settings)
    assert codes(workspace)[0] == "CON", "a course from before still opens"
