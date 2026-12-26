"""Reports to the maintainer: exactly what the student saw leaves, only when they ask, and never their name."""
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from types import SimpleNamespace

import pytest

import mynotes
from mynotes import feedback
from mynotes.serve import Server
from mynotes.serve_methods import RpcError
from serve_helpers import build_workspace

ROOT = Path(mynotes.__file__).parents[2]
MAC_HOME = "/" + "Users/Mario Rossi"
WINDOWS_HOME = "C:\\" + "Users\\Mario Rossi"
POST = feedback._post
ASKED = {"app": "0.5.3", "language": "it", "screen": "lesson"}


def technical(**changes):
    return {"app": "0.5.3", "engine": "0.5.3", "system": "macOS 15.5", "arch": "arm64", "language": "it", "screen": "settings/diagnostics",
            "checks": [{"name": "word", "status": "missing", "code": "PROGRAM_MISSING"}],
            "assistant": {"chat": {"provider": "claude", "model": "claude-sonnet"}, "notes": None},
            "failures": [{"what": "notes.run", "status": "FAILED", "code": "quota_exhausted", "at": "2026-12-20T10:00:00Z"}],
            "errors": [{"kind": "error", "name": "TypeError", "code": None, "message": "undefined is not an object (evaluating …)",
                        "where": "index-Bx1.js:3:4211", "at": "2026-12-20T10:01:00Z"}], **changes}


def written(identifier="0123456789abcdef", **changes):
    """The words that the window shows: not the ones `json.dumps` would write by itself."""
    return json.dumps({"schema": 1, "id": identifier, "createdAt": "2026-12-20T10:02:00Z", "kind": "problem", "text": "Il Word non si apre: perché?\nGrazie",
                       "email": None, "technical": technical(), **changes}, ensure_ascii=False, indent=2)


def message(text):
    return technical(errors=[{**technical()["errors"][0], "message": text}])


@pytest.fixture(autouse=True)
def private(tmp_path, monkeypatch):
    monkeypatch.setenv("MYNOTES_HOME", str(tmp_path / "runtime"))
    monkeypatch.setenv("MYNOTES_CAPTURE_HOME", str(tmp_path / "capture"))
    monkeypatch.setenv("MYNOTES_USER_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("MYNOTES_WORKSPACE", str(tmp_path / "workspace"))
    monkeypatch.setenv("MYNOTES_FEEDBACK_URL", "http://127.0.0.1:9/never")
    monkeypatch.setattr(feedback, "_post", lambda *_: pytest.fail("nothing may leave in this test"))


@pytest.fixture
def service(monkeypatch):
    """The service on this computer: `says` is its answer, `got` what reached it."""
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            server.got.append((self.path, dict(self.headers), self.rfile.read(int(self.headers["Content-Length"]))))
            status, headers, body = server.says(server.got[-1][2])
            self.send_response(status)
            for name, value in headers.items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            server.got.append((self.path, {}, b""))
            self.send_response(200)
            self.end_headers()

        def log_message(self, *_):
            pass

    monkeypatch.setattr(feedback, "_post", POST)
    server = HTTPServer(("127.0.0.1", 0), Handler)
    server.got, server.says = [], lambda body: (200, {}, json.dumps({"ok": True, "id": json.loads(body)["id"]}).encode())
    monkeypatch.setenv("MYNOTES_FEEDBACK_URL", f"http://127.0.0.1:{server.server_port}/api/report")
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()
    server.server_close()


@pytest.fixture
def runtime(tmp_path):
    return Server(str(tmp_path / "workspace"), None, None)


def call(server, method, **params):
    return server.dispatch(method, params)["data"]


def test_the_engine_and_the_service_have_the_same_closed_rules():
    copy = Path(mynotes.__file__).parent / "resources/feedback-schema.json"
    assert copy.read_bytes() == (ROOT / "feedback/lib/schema.json").read_bytes()

    def objects(rule):
        if "properties" in rule:
            yield rule
        for inner in (*rule.get("properties", {}).values(), *([rule["items"]] if "items" in rule else [])):
            yield from objects(inner)
    found = list(objects(feedback.SCHEMA))
    assert len(found) == 8
    # What the tests of the service (feedback/test) keep and mail is a report of this engine.
    assert feedback.read((ROOT / "feedback/test/report.json").read_text(encoding="utf-8"))["kind"] == "problem"
    assert all(rule["additionalProperties"] is False and rule["required"] == list(rule["properties"]) for rule in found)


def test_what_the_student_saw_is_what_arrives(runtime, service, tmp_path):
    text = written(email="chi@example.org")
    assert call(runtime, "feedback.send", report=text) == {"status": "SENT", "id": "0123456789abcdef"}
    [(path, headers, body)] = service.got
    assert body == text.encode("utf-8") and path == "/api/report"
    assert headers["Content-Type"] == "application/json" and headers["User-Agent"] == "MyNotes-Feedback/1"
    assert call(runtime, "feedback.pending") == {"items": []}
    assert not (tmp_path / "workspace").exists(), "a report must not make a workspace"


@pytest.mark.parametrize("says, why", [
    (lambda _: (500, {}, b""), "SERVICE"), (lambda _: (404, {}, b"no such page"), "SERVICE"), (lambda _: (200, {}, b"<html>Hotel Wi-Fi</html>"), "SERVICE"),
    (lambda _: (200, {}, b'{"ok": true, "id": "another"}'), "SERVICE"), (lambda _: (302, {"Location": "/sign-in"}, b""), "SERVICE"),
], ids=["fault", "not there", "a page instead", "another report", "sent elsewhere"])
def test_a_report_that_does_not_arrive_waits_here(runtime, service, says, why):
    good, service.says = service.says, says
    assert call(runtime, "feedback.send", report=written()) == {"status": "SAVED", "id": "0123456789abcdef", "reason": why}
    assert len(service.got) == 1, "nothing follows it to another address"
    [kept] = call(runtime, "feedback.pending")["items"]
    assert kept["report"] == written() and kept["kind"] == "problem" and kept["text"].startswith("Il Word")
    assert len(service.got) == 1, "looking at what waits sends nothing"
    service.says = good
    assert call(runtime, "feedback.retry") == {"status": "SENT", "sent": ["0123456789abcdef"]}
    assert service.got[1][2] == written().encode() and call(runtime, "feedback.pending") == {"items": []}


def test_without_a_connection_reports_wait_until_the_student_asks(runtime, service, monkeypatch, tmp_path):
    address = os.environ["MYNOTES_FEEDBACK_URL"]
    monkeypatch.setenv("MYNOTES_FEEDBACK_URL", "http://127.0.0.1:1/api/report")
    later = written("bbbbbbbbbbbbbbbb", createdAt="2026-12-21T10:00:00Z")
    for text in (later, written()):
        assert call(runtime, "feedback.send", report=text)["reason"] == "OFFLINE"
    assert call(runtime, "feedback.retry") == {"status": "SAVED", "reason": "OFFLINE", "sent": []}
    folder = tmp_path / "runtime/feedback"
    if os.name != "nt":
        assert folder.stat().st_mode & 0o077 == 0 and all(path.stat().st_mode & 0o077 == 0 for path in folder.iterdir())
    (folder / "cccccccccccccccc.json").write_text("{", encoding="utf-8")
    assert [item["id"] for item in call(runtime, "feedback.pending")["items"]] == ["0123456789abcdef", "bbbbbbbbbbbbbbbb"]
    assert call(runtime, "feedback.discard", id="0123456789abcdef") == {"status": "DISCARDED"}
    monkeypatch.setenv("MYNOTES_FEEDBACK_URL", address)
    assert call(runtime, "feedback.retry")["sent"] == ["bbbbbbbbbbbbbbbb"]
    assert [body for _, _, body in service.got] == [later.encode()]


@pytest.mark.parametrize("says, stops", [
    ((400, {}, b'{"ok": false, "error": "invalid"}'), False), ((413, {}, b""), False), ((200, {}, b"<html>"), False),
    ((429, {}, b""), True), ((503, {}, b""), True),
], ids=["not accepted", "too long", "a page instead", "too many", "fault"])
def test_a_report_that_is_refused_does_not_hold_the_ones_after_it(runtime, service, says, stops):
    first, second = written(), written("bbbbbbbbbbbbbbbb", createdAt="2026-12-21T10:00:00Z")
    good, service.says = service.says, lambda _: (500, {}, b"")
    for text in (first, second):
        call(runtime, "feedback.send", report=text)
    service.got.clear()
    service.says = lambda body: says if body == first.encode() else good(body)
    assert call(runtime, "feedback.retry") == {"status": "SAVED", "reason": "SERVICE", "sent": [] if stops else ["bbbbbbbbbbbbbbbb"]}
    assert len(service.got) == (1 if stops else 2)
    assert [item["id"] for item in call(runtime, "feedback.pending")["items"]] == ["0123456789abcdef", *(["bbbbbbbbbbbbbbbb"] if stops else [])]


def test_a_full_disk_does_not_stop_a_report_that_can_leave(runtime, service, monkeypatch):
    from mynotes import utils

    def full(*_):
        raise OSError(28, "No space left on device")
    monkeypatch.setattr(utils, "atomic_write", full)
    assert call(runtime, "feedback.send", report=written())["status"] == "SENT"
    service.says = lambda _: (500, {}, b"")
    with pytest.raises(OSError):  # The server says DISK_FULL: the text is still in the window.
        call(runtime, "feedback.send", report=written())


@pytest.mark.parametrize("text", [
    "", "[]", "null", written(text="  \n"), written(text="a" * 5001), written(email="not an address"), written(email="a@example.org\nBcc: b@example.org"),
    written(kind="spam"), written(schema=True), written("../../../etc/passwd"), written(notes="x"), written(technical=technical(path="x")),
    written(technical=technical(errors=technical()["errors"] * 11)), written(technical=technical(app="0.5.3\n")),
    written().replace('"kind": "problem"', '"kind": "problem", "kind": "idea"'), written().replace("Grazie", "\\ud83d"),
], ids=lambda text: text[:12] or "empty")
def test_a_report_with_anything_else_never_leaves(runtime, service, text):
    with pytest.raises(RpcError) as refused:
        call(runtime, "feedback.send", report=text)
    assert (refused.value.code, refused.value.data["code"]) == (-32001, "FEEDBACK_INVALID")
    assert not service.got and call(runtime, "feedback.pending") == {"items": []}


@pytest.mark.parametrize("home, user", [(MAC_HOME, "mario"), (WINDOWS_HOME, "Mario Rossi"), ("/home/m.rossi", "m.rossi")])
@pytest.mark.parametrize("said", [
    "cannot read {home}/Documents", "cannot read {home}", "{user} is not defined", "~ Rossi\\Documents is gone", "file of ROSSI", "open MARIOR~1",
    "D:\\" + "Users\\Luigi Verdi\\x", "see /" + "home/luigi/x",
])
def test_technical_data_with_a_name_or_a_folder_never_leave(runtime, service, monkeypatch, home, user, said):
    monkeypatch.setattr(Path, "home", lambda: Path(home))
    for key in ("USER", "USERNAME", "LOGNAME"):
        monkeypatch.setenv(key, user)
    bad = message(said.format(home=home, user=user))
    with pytest.raises(RpcError) as refused:
        call(runtime, "feedback.send", report=written(technical=bad))
    assert refused.value.data["code"] == "FEEDBACK_PRIVATE" and not service.got and call(runtime, "feedback.pending") == {"items": []}
    assert call(runtime, "feedback.technical", **ASKED, errors=bad["errors"]) == {"status": "REFUSED", "technical": None}
    # The words of the student are theirs: they may sign them.
    assert call(runtime, "feedback.send", report=written(technical=None, text=said.format(home=home, user=user)))["status"] == "SENT"
    assert call(runtime, "feedback.send", report=written())["status"] == "SENT", "names only, not words that contain them"


@pytest.mark.parametrize("account", ["Windows", "user", "claude"])
def test_an_account_that_names_nobody_can_send_the_technical_data(runtime, service, monkeypatch, account):
    monkeypatch.setattr(Path, "home", lambda: Path("C:\\" + f"Users\\{account}"))
    monkeypatch.setenv("USERNAME", account)
    monkeypatch.setattr(feedback, "_system", lambda: "Windows 10.0.26100")
    assert call(runtime, "feedback.send", report=written(technical=technical(system="Windows 10.0.26100")))["status"] == "SENT"


@pytest.mark.parametrize("account", ["max", "it", "notes", "Codex"])
def test_an_account_that_is_a_word_of_mynotes_can_send_the_technical_data(runtime, service, monkeypatch, account):
    """The codes, the versions and the model are never written by the student: only a message can have their name."""
    monkeypatch.setattr(Path, "home", lambda: Path("/" + f"Users/{account}"))
    for key in ("USER", "USERNAME", "LOGNAME"):
        monkeypatch.setenv(key, account)
    mine = technical(assistant={"chat": {"provider": "codex", "model": "gpt-5.1-codex-max"}, "notes": None})
    assert call(runtime, "feedback.send", report=written(technical=mine))["status"] == "SENT"
    for bad in (message(f"{account} is not defined"), {**mine, "assistant": {"chat": {"provider": "codex", "model": "x/" + f"home/{account}/model"}, "notes": None}},
                {**mine, "assistant": {"chat": {"provider": "codex", "model": "x/" + "Users/luigi"}, "notes": None}}):
        with pytest.raises(RpcError) as refused:
            call(runtime, "feedback.send", report=written(technical=bad))
        assert refused.value.data["code"] == "FEEDBACK_PRIVATE", "a name in a message, or a folder anywhere"


@pytest.mark.parametrize("release, said", [
    ({"NAME": "Debian GNU/Linux", "VERSION_ID": "12"}, "Linux Debian GNU Linux 12"), ({"NAME": "Pop!_OS", "VERSION_ID": "22.04"}, "Linux Pop_OS 22.04"),
    ({"NAME": "Fedora Linux", "VERSION_ID": "43"}, "Linux Fedora Linux 43"), ({"NAME": "Arch Linux"}, "Linux Arch Linux"),
    ({"NAME": "麒麟", "VERSION_ID": "V10"}, "Linux V10"), ({"NAME": "x" * 200}, "Linux " + "x" * 74),
])
def test_every_linux_can_be_named(monkeypatch, release, said):
    monkeypatch.setattr(feedback, "sys", SimpleNamespace(platform="linux", stderr=sys.stderr))
    monkeypatch.setattr(feedback, "os", SimpleNamespace(name="posix"))
    monkeypatch.setattr(feedback.platform, "freedesktop_os_release", lambda: release)
    assert feedback._system() == said and feedback.fits(said, feedback.TECHNICAL["system"])


def test_the_technical_data_say_what_does_not_work_and_not_whose_it_is(tmp_path, monkeypatch):
    workspace = build_workspace(tmp_path, monkeypatch)
    jobs = workspace.state_dir / "desktop-jobs"
    jobs.mkdir(exist_ok=True)
    course = "Synthetic Systems"
    secret = {"course": course, "path": str(tmp_path / "Lecture on ethics.m4a")}
    for index, (state, more) in enumerate([
        ("FAILED", {"error": {"code": -32001, "message": f"Non trovo «{course}»", "data": {"code": "COURSE_NOT_FOUND", "names": [course]}}}),
        ("FAILED", {"result": {"exitCode": 2, "data": {"status": "PARTIAL", "stop": {"code": "ignored"}}}, "stop": {"code": "quota_exhausted", "message": course}}),
        ("COMPLETED", {}), ("FAILED", {"startedAt": time.time() - 40 * 86400}),
    ]):
        record = {"id": f"job-{index}", "method": "notes.run", "params": secret, "argv": ["notes", course], "state": state, "startedAt": time.time() - 60 + index, **more}
        (jobs / f"job-{index}.json").write_text(json.dumps(record), encoding="utf-8")
    error = {"kind": "call", "name": "notes.plan", "code": "AGENT_NOT_CHOSEN", "message": None, "where": None, "at": "2026-12-20T10:01:00Z"}
    answer = feedback.technical(str(workspace.root), {**ASKED, "errors": [{**error, "file": "x"}, error]})
    assert answer["status"] == "READY"
    found = answer["technical"]
    assert feedback.fits(found, feedback.SCHEMA["properties"]["technical"]) and list(found) == list(feedback.TECHNICAL)
    assert [(row["what"], row["status"], row["code"]) for row in found["failures"]] == [
        ("notes.run", "FAILED", "quota_exhausted"), ("notes.run", "FAILED", "COURSE_NOT_FOUND")]
    checks = {row["name"]: (row["status"], row["code"]) for row in found["checks"]}
    assert checks["installation"] == ("ready", None) and checks["agent"] == ("missing", "NOT_CHOSEN") and checks["recorder"][0] == "off"
    assert found["errors"] == [error], "a row with anything else is left out"
    said = json.dumps(answer, ensure_ascii=False)
    for private in (course, "DEMO", "ethics", str(tmp_path), "«"):
        assert private not in said, private


def test_a_course_in_an_error_keeps_the_technical_data_here(tmp_path, monkeypatch):
    workspace = build_workspace(tmp_path, monkeypatch)
    errors = message("no lesson in synthetic systems")["errors"]
    assert feedback.technical(str(workspace.root), {**ASKED, "errors": errors})["status"] == "REFUSED"


def test_a_broken_mynotes_can_be_reported(tmp_path, monkeypatch):
    workspace = build_workspace(tmp_path, monkeypatch)
    workspace.configuration_path.write_text("{", encoding="utf-8")
    server = Server(str(workspace.root), None, None)
    found = call(server, "feedback.technical", **ASKED)["technical"]
    assert {"name": "installation", "status": "missing", "code": "SETTINGS_DAMAGED"} in found["checks"]
    gone = Server(str(tmp_path / "gone"), None, None)
    assert call(gone, "feedback.technical", **ASKED)["status"] == "READY"
    assert not (tmp_path / "gone").exists()


def test_the_address_is_https_and_written_once(monkeypatch):
    monkeypatch.delenv("MYNOTES_FEEDBACK_URL")
    assert feedback.endpoint() == feedback.ENDPOINT and feedback.ENDPOINT.startswith("https://")
    for address in ("http://example.org/api/report", "file:///etc/passwd", "ftp://127.0.0.1/x"):
        monkeypatch.setenv("MYNOTES_FEEDBACK_URL", address)
        with pytest.raises(ValueError):
            feedback.endpoint()
    host = feedback.ENDPOINT.split("/")[2]
    folders = [ROOT / name for name in ("src", "docs", "desktop/src", "desktop/src-tauri/src", "feedback/api", "feedback/lib")]
    files = [path for folder in folders for path in folder.rglob("*") if path.suffix in {".py", ".md", ".ts", ".tsx", ".rs", ".json", ".js", ".html"}]
    assert [path.name for path in [*files, *ROOT.glob("*.md")] if host in path.read_text(encoding="utf-8")] == ["feedback.py"]


def test_only_a_report_can_be_discarded(runtime, tmp_path):
    other = tmp_path / "runtime/other.json"
    other.parent.mkdir(parents=True, exist_ok=True)
    other.write_text("{}")
    with pytest.raises(RpcError):
        call(runtime, "feedback.discard", id="../other")
    assert other.exists()
