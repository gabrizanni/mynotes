"""A download goes on from where it stopped, tries the other address, and never leaves something unchecked."""
import hashlib
import io
import json
from types import SimpleNamespace
from urllib.error import URLError

import pytest

from mynotes import downloads
from mynotes.downloads import Published, fetch, only_one
from mynotes.refusals import Refusal

CONTENT = bytes(range(256)) * 20
ITEM = Published("LibreOffice", ("https://first.test/a", "https://second.test/a"), len(CONTENT), hashlib.sha256(CONTENT).hexdigest())


class Answer(io.BytesIO):
    def __init__(self, body, status=200, **headers):
        super().__init__(body)
        self.status, self.headers = status, {name.replace('_', '-'): value for name, value in headers.items()}


class Cut(Answer):
    """The connection goes away after these bytes."""
    def read(self, size=-1):
        if chunk := super().read(size):
            return chunk
        raise ConnectionResetError("gone")


@pytest.fixture
def web(monkeypatch):
    """Each request takes the next answer; `web.asked` says which address and from which byte."""
    asked, answers = [], []

    def urlopen(request, timeout):
        asked.append((request.full_url, request.headers.get("Range")))
        answer = answers.pop(0) if answers else URLError("offline")
        answer = answer(request) if callable(answer) else answer
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(downloads, "urlopen", urlopen)
    monkeypatch.setattr(downloads, "PAUSE_SECONDS", 0)
    return SimpleNamespace(asked=asked, answers=answers)


def rest(request):
    start = int(request.headers["Range"].removeprefix("bytes=").rstrip("-"))
    return Answer(CONTENT[start:], 206, Content_Range=f"bytes {start}-{len(CONTENT) - 1}/{len(CONTENT)}")


def test_a_whole_file_arrives_with_its_progress(tmp_path, web):
    told = []
    web.answers.append(Answer(CONTENT))
    target = fetch(ITEM, tmp_path / "new/a.msi", say=lambda stage, **detail: told.append((stage, detail)))
    assert target.read_bytes() == CONTENT and [path.name for path in target.parent.iterdir()] == ["a.msi"]
    assert told == [("DOWNLOADING", {"done": 0, "total": len(CONTENT)}), ("DOWNLOADING", {"done": len(CONTENT), "total": len(CONTENT)}), ("CHECKING", {})]
    assert fetch(ITEM, target, say=lambda *a, **k: pytest.fail("it is here already")) == target and len(web.asked) == 1


def test_a_lost_connection_goes_on_from_there_at_the_other_address(tmp_path, web):
    web.answers += [Cut(CONTENT[:1000]), rest]
    assert fetch(ITEM, tmp_path / "a.msi").read_bytes() == CONTENT
    assert web.asked == [("https://first.test/a", None), ("https://second.test/a", "bytes=1000-")]


def test_what_had_come_stays_for_the_next_time(tmp_path, web):
    web.answers.append(Cut(CONTENT[:1000]))
    with pytest.raises(Refusal, match="si è interrotto.*Riparte da dove") as stopped:
        fetch(ITEM, tmp_path / "a.msi")
    assert stopped.value.code == "DOWNLOAD_STOPPED" and len(web.asked) == 6
    assert (tmp_path / "a.download").read_bytes() == CONTENT[:1000] and not (tmp_path / "a.msi").exists()
    web.answers.append(rest)
    assert fetch(ITEM, tmp_path / "a.msi").read_bytes() == CONTENT and web.asked[-1][1] == "bytes=1000-"


def test_an_address_that_cannot_go_on_starts_again(tmp_path, web):
    (tmp_path / "a.download").write_bytes(b"x" * 1000)
    web.answers.append(Answer(CONTENT, Content_Length=str(len(CONTENT))))
    assert fetch(ITEM, tmp_path / "a.msi").read_bytes() == CONTENT


@pytest.mark.parametrize("answer", [
    lambda _: Answer(b"<html>Sign in to the Wi-Fi</html>", Content_Length="33"),
    lambda _: Answer(b"<html>Sign in to the Wi-Fi</html>"),  # The same page, without its length.
    lambda _: Answer(CONTENT[5:], 206, Content_Range=f"bytes 5-{len(CONTENT) - 1}/{len(CONTENT)}"),
    lambda _: URLError("offline"),
])
def test_something_else_never_takes_the_place_of_what_came(answer, tmp_path, web):
    (tmp_path / "a.download").write_bytes(CONTENT[:1000])
    web.answers += [answer] * 6
    with pytest.raises(Refusal):
        fetch(ITEM, tmp_path / "a.msi")
    assert (tmp_path / "a.download").read_bytes() == CONTENT[:1000]


def test_a_damaged_download_is_removed(tmp_path, web):
    web.answers.append(Answer(b"x" * len(CONTENT)))
    with pytest.raises(Refusal, match="rovinato") as damaged:
        fetch(ITEM, tmp_path / "a.msi")
    assert damaged.value.code == "DOWNLOAD_DAMAGED" and list(tmp_path.iterdir()) == []


def test_a_disk_without_room_is_said_before_starting(tmp_path, web, monkeypatch):
    monkeypatch.setattr(downloads.shutil, "disk_usage", lambda _: SimpleNamespace(free=len(CONTENT) + 10))
    with pytest.raises(Refusal, match="servono 0,1 GB liberi") as full:
        fetch(ITEM, tmp_path / "a.msi", room=11)
    assert full.value.code == "DOWNLOAD_NO_ROOM" and not web.asked


def test_two_windows_never_download_the_same_thing(tmp_path):
    with only_one(tmp_path / "x/a.lock", "LibreOffice"):
        with pytest.raises(Refusal, match="Sto già scaricando LibreOffice") as second, only_one(tmp_path / "x/a.lock", "LibreOffice"):
            pass
    assert second.value.code == "DOWNLOAD_RUNNING"
    with only_one(tmp_path / "x/a.lock", "LibreOffice"):
        pass


def test_progress_is_a_line_that_the_app_reads(capsys):
    downloads.tell("DOWNLOADING", done=1, total=2)
    assert json.loads(capsys.readouterr().err) == {"stage": "DOWNLOADING", "done": 1, "total": 2}
