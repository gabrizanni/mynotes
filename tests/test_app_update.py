"""A newer MyNotes: what counts as newer, what is downloaded, and what may be opened."""
import hashlib
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from mynotes import app_update
from mynotes.refusals import Refusal

INSTALLER = b"a synthetic installer " * 1000


class GitHub(BaseHTTPRequestHandler):
    releases: object = []
    file = INSTALLER

    def do_GET(self):
        body = self.file if self.path.startswith("/download/") else json.dumps(self.releases).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_arguments):
        pass


@pytest.fixture
def github(monkeypatch, tmp_path):
    server = ThreadingHTTPServer(("127.0.0.1", 0), GitHub)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_port}"
    monkeypatch.setenv("MYNOTES_UPDATE_URL", f"{base}/releases")
    monkeypatch.setenv("MYNOTES_HOME", str(tmp_path / "home"))
    GitHub.releases, GitHub.file = [release(base, "1.2.0")], INSTALLER
    yield base
    server.shutdown()
    server.server_close()


def asset(base, name, *, digest=True):
    return {"name": name, "size": len(INSTALLER), "browser_download_url": f"{base}/download/{name}",
            "digest": f"sha256:{hashlib.sha256(INSTALLER).hexdigest()}" if digest else None}


def release(base, version, *endings, **more):
    endings = endings or ("Windows-x64-trial.exe", "macOS-arm64.dmg", "Linux-amd64-trial.deb")
    return {"tag_name": f"v{version}", "draft": False,
            "assets": [asset(base, f"MyNotes-{version}-{ending}") for ending in endings], **more}


def test_the_highest_version_with_a_file_for_the_system_is_offered(github):
    GitHub.releases = [
        release(github, "1.2.1", "macOS-arm64.dmg"),  # Nothing for Windows here.
        release(github, "1.1.0"),
        release(github, "1.2.0"),
        release(github, "9.0.0", draft=True),
        {"tag_name": "nightly", "assets": []}, "not a release",
    ]
    assert app_update.check("1.1.0", "win32")["version"] == "1.2.0"
    assert app_update.check("1.1.0", "darwin")["version"] == "1.2.1"
    assert app_update.check("1.2.0", "win32") == {"status": "CURRENT", "current": "1.2.0"}
    assert app_update.check("1.10.0", "darwin")["status"] == "CURRENT"  # Numbers, not text.


def test_on_linux_the_student_picks_the_package_on_the_page(github):
    found = app_update.check("1.0.0", "linux")
    assert found["canInstall"] is False
    assert found["url"] == found["notes"] == "https://github.com/gabrizanni/mynotes/releases/tag/v1.2.0"


def test_the_address_is_not_taken_from_the_answer(github):
    GitHub.releases[0]["assets"][0]["browser_download_url"] = "https://evil.example/MyNotes.exe"
    assert app_update.check("1.0.0", "win32")["url"] == (
        "https://github.com/gabrizanni/mynotes/releases/download/v1.2.0/MyNotes-1.2.0-Windows-x64-trial.exe")


@pytest.mark.parametrize("answer", [{"message": "rate limit"}, "nothing", None])
def test_an_answer_that_is_not_a_list_is_no_answer(github, answer):
    GitHub.releases = answer
    assert app_update.check("1.0.0", "win32") == {"status": "UNKNOWN", "current": "1.0.0"}


def test_offline_is_unknown_and_a_download_says_so(monkeypatch, tmp_path):
    monkeypatch.setenv("MYNOTES_HOME", str(tmp_path))
    monkeypatch.setenv("MYNOTES_UPDATE_URL", "http://127.0.0.1:1/releases")
    assert app_update.check("1.0.0", "win32")["status"] == "UNKNOWN"
    with pytest.raises(Refusal) as stopped:
        app_update.download("1.0.0", "win32", say=lambda *_a, **_k: None)
    assert stopped.value.code == "UPDATE_UNREACHABLE"


def test_another_list_of_releases_must_be_https(monkeypatch):
    monkeypatch.setenv("MYNOTES_UPDATE_URL", "http://example.org/releases")
    with pytest.raises(ValueError):
        app_update.releases_url()


def download(current="1.0.0", system="win32"):
    return app_update.download(current, system, say=lambda *_a, **_k: None)


def test_download_then_open_that_file_and_no_other(github, monkeypatch):
    folder = app_update._folder()
    folder.mkdir(parents=True)
    (folder / "MyNotes-0.9.0-Windows-x64-trial.exe").write_bytes(b"an installer of before")
    assert download() == {"status": "DOWNLOADED", "version": "1.2.0"}
    installer = folder / "MyNotes-1.2.0-Windows-x64-trial.exe"
    assert installer.read_bytes() == INSTALLER
    assert [path.name for path in folder.glob("MyNotes-*")] == [installer.name]
    opened = []
    monkeypatch.setattr(app_update, "_open", lambda path, system: opened.append((path, system)))
    assert app_update.launch("1.0.0", "win32") == {"status": "OPENED", "version": "1.2.0"}
    assert opened == [(installer, "win32")]


@pytest.mark.parametrize("spoil", ["changed", "gone", "another-name", "a-path-for-a-version", "already-installed"])
def test_nothing_is_opened_unless_it_is_what_was_checked(github, monkeypatch, spoil):
    download()
    folder = app_update._folder()
    installer = folder / "MyNotes-1.2.0-Windows-x64-trial.exe"
    current = "1.0.0"
    if spoil == "changed":
        installer.write_bytes(b"x" * len(INSTALLER))
    elif spoil == "gone":
        installer.unlink()
    elif spoil == "another-name":
        record = json.loads((folder / "ready.json").read_text())
        (folder / "ready.json").write_text(json.dumps({**record, "name": "../../evil.exe"}))
    elif spoil == "a-path-for-a-version":
        version = "9.0.0/../../evil"
        record = json.loads((folder / "ready.json").read_text())
        (folder / "ready.json").write_text(json.dumps({**record, "version": version, "name": f"MyNotes-{version}-Windows-x64.exe"}))
    else:
        current = "1.2.0"
    monkeypatch.setattr(app_update, "_open", lambda *_a: pytest.fail("opened"))
    with pytest.raises(Refusal) as stopped:
        app_update.launch(current, "win32")
    assert stopped.value.code == "UPDATE_NOT_READY"


def test_a_file_with_the_wrong_content_is_not_kept(github):
    GitHub.file = b"x" * len(INSTALLER)
    with pytest.raises(Refusal) as stopped:
        download()
    assert stopped.value.code == "DOWNLOAD_DAMAGED"
    assert not list(app_update._folder().glob("MyNotes-*.exe"))


def test_without_a_published_checksum_the_app_downloads_nothing(github):
    for one in GitHub.releases[0]["assets"]:
        one["digest"] = None
    assert app_update.check("1.0.0", "win32")["canInstall"] is False
    with pytest.raises(Refusal) as stopped:
        download()
    assert stopped.value.code == "UPDATE_NOT_THERE"


def test_after_the_update_the_installer_is_removed(github):
    download()
    assert app_update.check("1.2.0", "win32")["status"] == "CURRENT"
    assert not list(app_update._folder().glob("MyNotes-*"))


def test_a_newer_download_that_is_half_here_survives_the_search(github):
    download()
    half = app_update._folder() / "MyNotes-1.3.0-Windows-x64-trial.download"
    half.write_bytes(b"the first half")
    for _again in range(2):
        app_update.check("1.2.0", "win32")
    assert half.read_bytes() == b"the first half"


def test_on_windows_the_installer_starts_outside_the_job_of_the_app(monkeypatch, tmp_path):
    started = []
    monkeypatch.setattr("mynotes.provider_process.popen_breakaway",
                        lambda command, flags, **options: started.append(command))
    app_update._open(tmp_path / "setup.exe", "win32")
    assert started == [[str(tmp_path / "setup.exe")]]
