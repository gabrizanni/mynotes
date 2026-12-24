"""docs/SERVE.md is what other apps are built against: its table says what the server does."""
import re
from pathlib import Path

import pytest

from mynotes.serve import Server, method_table
from mynotes.serve_methods import RpcError

DOCUMENT = Path(__file__).resolve().parents[1] / "docs/SERVE.md"
ROW = re.compile(r"\| `([a-z]+\.[A-Za-z]+)` \| (server|fast|slow|job)[^|]* \| (.*?) \| ")
PARAMETER = re.compile(r"`(\w+)`(\?)?: ([a-z<>\[\]]+)(?: \(([^)]*)\))?$")


def documented() -> dict:
    rows = {}
    for line in DOCUMENT.read_text(encoding="utf-8").splitlines():
        if not (row := ROW.match(line.replace("\\|", "/"))):
            continue
        parameters = {}
        for part in row[3].split("<br>"):
            if part != "—" and not re.match("exactly one of|at most one of", part):
                name, optional, kind, notes = PARAMETER.match(part).groups()
                parameters[name] = (kind, not optional, sorted(notes.split(" / ")) if notes and " / " in notes else [])
        rows[row[1]] = (row[2], parameters)
    return rows


def test_the_documented_methods_are_those_of_the_server():
    assert documented() == {row["name"]: (row["lane"], {p["name"]: (p["type"], p["required"], sorted(p.get("choices", [])))
                                                         for p in row["params"]}) for row in method_table()}


@pytest.mark.parametrize("method, params", [
    ("job.get", {}), ("job.get", {"jobId": 7}), ("job.cancel", {"jobId": "job-x", "force": "yes"}),
    ("job.list", {"limit": 0}), ("job.list", {"limit": True}), ("job.wait", {"jobId": "job-x", "timeoutSeconds": 301}),
    ("session.open", {"visible": "no"}), ("session.setVisible", {}), ("system.stats", {"verbose": True}),
    ("watch.subscribe", {"topics": "queue"}), ("watch.subscribe", {"topics": ["other"]}), ("watch.snapshot", {"topic": ["queue"]}),
])
def test_server_methods_refuse_what_they_do_not_document(tmp_path, method, params):
    server = Server(str(tmp_path / "workspace"), None, None)
    with pytest.raises(RpcError) as refused:
        server.dispatch(method, params)
    assert refused.value.code == -32602
