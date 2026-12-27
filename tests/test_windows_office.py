"""LibreOffice of a Windows computer: the one that is there, or the official package in the folder of MyNotes."""
import os
import subprocess
from pathlib import Path

import pytest

from mynotes import downloads, extraction, file_lock, office, onboarding, publication, windows_office, windows_speech
from mynotes.refusals import Refusal

FILES = [["soffice_com", "program", "soffice.com"], ["soffice_bin", "program", "SOFFIC~1.BIN|soffice.bin"], ["merged", "program", "mergedlo.dll"],
         ["italian", "menus", "it.mo"], ["symbols", "fonts", "opens___.ttf"], ["dictionary", "words", "it.dic"], ["guide", "guides", "guide.txt"], ["license", "root", "LICENSE.txt"],
         ["msvcp140.dll_amd64.1", "system", "msvcp140.dll"], ["shortcut", "desktop", "LibreOffice.lnk"]]
DIRECTORIES = {"TARGETDIR": ["", "SourceDir"], "root": ["TARGETDIR", "LIBREO~1|LibreOffice"], "program": ["root", "program"],
               "menus": ["resource", "it"], "fonts": ["resource", "common"], "resource": ["program", "resource"], "share": ["root", "share"], "words": ["extensions", "dict-it"],
               "extensions": ["share", "EXTENS~1|extensions"], "guides": ["root", "help:source"], "system": ["TARGETDIR", "System64"], "desktop": ["TARGETDIR", "Desktop"]}


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("MYNOTES_HOME", str(tmp_path / "home"))
    monkeypatch.setattr(windows_office, "tell", lambda *a, **k: None)
    return tmp_path / "home"


def test_each_file_of_the_package_has_its_place():
    components = {folder: folder for _, folder, _ in FILES}
    assert windows_office.places(FILES, components, DIRECTORIES) == {
        "soffice_com": "program/soffice.com", "soffice_bin": "program/soffice.bin", "merged": "program/mergedlo.dll",
        "license": "LICENSE.txt",
        "symbols": "program/resource/common/opens___.ttf",  # Bullets and formulas are drawn with it.
        "msvcp140.dll_amd64.1": "program/msvcp140.dll",  # Beside the program: Windows may not have it.
    }


def test_the_package_is_the_same_at_both_addresses():
    first, second = windows_office.PACKAGE.urls
    assert first.startswith("https://download.documentfoundation.org/") and second.startswith("https://downloadarchive.documentfoundation.org/")
    assert "26.8.3" in first and "26.8.3.1" in second and len(windows_office.PACKAGE.sha256) == 64


@pytest.fixture
def unpacked(home, monkeypatch):
    """The package becomes a folder whose LibreOffice works if `unpacked['works']` says so."""
    state = {"works": True, "fetched": 0, "unpacked": 0}

    def fetch(item, target, *, room, say):
        assert room > 1_600_000_000
        state["fetched"] += 1
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"package")
        return target

    def unpack(package, folder, say):
        state["unpacked"] += 1
        if state.get("error"):
            raise state["error"]
        (folder / "program").mkdir(parents=True, exist_ok=True)
        (folder / windows_office.RENDERER).write_bytes(b"soffice")

    here = lambda *_: windows_office.downloaded_renderer() if Path(windows_office.downloaded_renderer()).is_file() else state.get("installed")
    monkeypatch.setattr(windows_office, "fetch", fetch)
    monkeypatch.setattr(windows_office, "unpack", unpack)
    monkeypatch.setattr(office, "find_soffice", here)
    monkeypatch.setattr(windows_office, "_works", lambda: bool(here()) and (state["works"] if here() != state.get("installed") else state["installed_works"]))
    return state


def test_a_libreoffice_that_works_is_never_downloaded(unpacked):
    unpacked.update(installed="C:/Program Files/LibreOffice/program/soffice.com", installed_works=True)
    left = windows_office._downloads() / "LibreOffice_26.8.3_Win_x86-64.download"
    left.parent.mkdir(parents=True)
    left.touch()  # Of a download that stopped before the student installed one.
    assert windows_office.install_office() == {"status": "INSTALLED", "downloaded": False, "executable": unpacked["installed"]}
    assert not unpacked["fetched"] and not left.exists()


def test_one_that_does_not_work_is_replaced_by_the_downloaded_one(unpacked, home):
    unpacked.update(installed="C:/Program Files/LibreOffice/program/soffice.com", installed_works=False)
    assert windows_office.install_office() == {"status": "INSTALLED", "downloaded": True, "executable": str(home / "office/program/soffice.com")}
    assert [path.name for path in (home / "downloads").iterdir()] == ["office.lock"]  # The package goes away once it works.


@pytest.mark.parametrize("problem,code", [({"error": OSError("expand.exe ended with 1")}, "OFFICE_NOT_UNPACKED"), ({"works": False}, "OFFICE_NOT_STARTING")])
def test_a_failure_keeps_the_package_for_the_next_time(problem, code, unpacked, home):
    unpacked.update(problem)
    with pytest.raises(Refusal) as refused:
        windows_office.install_office()
    assert refused.value.code == code and (home / "downloads" / windows_office.PACKAGE.urls[0].rsplit("/", 1)[1]).is_file()


def test_a_full_disk_is_said_as_a_full_disk(unpacked):
    unpacked["error"] = OSError(28, "No space left on device")
    with pytest.raises(OSError) as full:
        windows_office.install_office()
    assert full.value.errno == 28


def test_slides_wait_only_for_a_libreoffice_on_its_way(home, monkeypatch, tmp_path):
    told, naps = [], []
    monkeypatch.setattr(windows_office, "tell", lambda stage, **_: told.append(stage))
    monkeypatch.setattr(office, "find_soffice", lambda *_: None)
    monkeypatch.setattr(extraction, "find_soffice", lambda *_: "soffice" if naps else None)
    monkeypatch.setattr(extraction, "convert_to_pdf", lambda executable, *a, **k: executable)
    assert extraction._render_pptx_as_pdf(tmp_path / "a.ppt", tmp_path) is None and not told  # Nobody is downloading it.
    lock = windows_office._lock()
    lock.parent.mkdir(parents=True)
    with lock.open("a+b") as lease:
        file_lock.flock(lease, file_lock.LOCK_EX | file_lock.LOCK_NB)

        def nap(_):
            naps.append(1)
            if len(naps) == 3:
                file_lock.flock(lease, file_lock.LOCK_UN)
        monkeypatch.setattr(windows_office.time, "sleep", nap)
        assert extraction._render_pptx_as_pdf(tmp_path / "a.ppt", tmp_path) == "soffice"
    assert len(naps) == 3 and told == ["WAITING_FOR_OFFICE", "PREPARING"]


def test_the_wait_ends(home, monkeypatch):
    lock = windows_office._lock()
    lock.parent.mkdir(parents=True)
    monkeypatch.setattr(office, "find_soffice", lambda *_: None)
    monkeypatch.setattr(windows_office, "WAIT_SECONDS", 0)
    with downloads.only_one(lock, "LibreOffice"):
        windows_office.wait_if_coming()


def test_the_check_of_the_word_never_waits(home, monkeypatch):
    monkeypatch.setattr(windows_office, "wait_if_coming", lambda: pytest.fail("the Word comes out at once"))
    monkeypatch.setattr(publication, "find_soffice", lambda *_: None, raising=False)
    publication._soffice()


def test_the_installer_knows_what_the_engine_downloads():
    """It moves the LibreOffice of the earlier versions, and takes away what MyNotes downloaded when it is uninstalled."""
    script = (Path(__file__).parents[1] / "windows/setup/MyNotes.iss").read_text(encoding="utf-8-sig").replace("\\", "/")
    for folder in windows_office.LEFT_OUT:
        assert f"DelTree(Office + '/{folder.rstrip('/')}'" in script
    home = "{localappdata}/MyNotes"
    removed = script[script.index("[UninstallDelete]"):script.index("[Code]")]
    for name in ("office", "downloads", f"speech-models/whisper.cpp/ggml-{windows_speech.DEFAULT_MODEL}.bin", "checks/word-renderer.json"):
        assert f'Name: "{home}/{name}"' in removed
    assert f'Name: "{home}"' not in removed and "workspace" not in removed and "Capture" not in removed


@pytest.mark.skipif(os.name != "nt", reason="where Windows keeps its programs")
def test_the_downloaded_one_comes_first_and_the_one_of_an_old_installer_still_works(home, tmp_path, monkeypatch):
    app = tmp_path / "app"
    (app / "runtime").mkdir(parents=True)
    old, new, own = app / "office/program/soffice.com", home / "office/program/soffice.com", tmp_path / "files/LibreOffice/program/soffice.com"
    monkeypatch.setattr(office.sys, "executable", str(app / "runtime/python.exe"))
    for name in ("ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"):
        monkeypatch.setenv(name, str(tmp_path / "files"))
    monkeypatch.setenv("PATH", "")
    for path in (own, old, new):
        path.parent.mkdir(parents=True)
        path.touch()
        assert office.find_soffice() == str(path)
    assert onboarding.find_soffice() == str(new)


def test_slides_that_waited_are_read_by_the_libreoffice_that_arrived(home, monkeypatch, tmp_path):
    from mynotes import extraction_cache
    deck = tmp_path / "lesson.ppt"
    deck.write_bytes(b"slides")
    arrived = []
    monkeypatch.setattr(windows_office, "wait_if_coming", lambda: arrived.append("soffice"))
    monkeypatch.setattr(extraction_cache, "extractor_identity", lambda *_, **__: {"renderer": bool(arrived)})
    monkeypatch.setattr(extraction, "extract_material", lambda *_, **__: ([{"content": "text", "page": 1}], []))
    assert extraction_cache.extract_cached(deck, tmp_path / "cache")[0][0]["content"] == "text"


def test_a_libreoffice_that_did_not_answer_once_is_tried_again(monkeypatch):
    from mynotes import onboarding
    calls = []

    def verify(*, again):
        calls.append(1)
        if len(calls) == 1:
            raise office.OfficeUnavailable("slow") from subprocess.TimeoutExpired("soffice", 1)
        return {"word": True}

    monkeypatch.setattr(onboarding, "verify_word_renderer", verify)
    assert windows_office._works() and len(calls) == 2


def test_a_full_disk_while_trying_downloads_nothing(monkeypatch):
    from mynotes import onboarding

    def verify(*, again):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(onboarding, "verify_word_renderer", verify)
    with pytest.raises(OSError) as full:
        windows_office._works()
    assert full.value.errno == 28


def test_a_failed_unpack_leaves_the_libreoffice_that_was_there(home, monkeypatch):
    old = home / "office" / windows_office.RENDERER
    old.parent.mkdir(parents=True)
    old.write_bytes(b"old")

    def broken(package, work, say):
        (work / "files").mkdir(parents=True)
        raise OSError("expand.exe ended with 1")

    monkeypatch.setattr(windows_office, "_unpack", broken)
    with pytest.raises(OSError):
        windows_office.unpack(home / "downloads" / "package.msi", home / "office")
    assert old.read_bytes() == b"old" and not (home / "downloads" / "unpacking").exists()


def test_a_whole_new_libreoffice_takes_the_place_of_the_old_one(home, monkeypatch):
    old = home / "office" / windows_office.RENDERER
    old.parent.mkdir(parents=True)
    old.write_bytes(b"old")

    def made(package, work, say):
        target = work / "office" / windows_office.RENDERER
        target.parent.mkdir(parents=True)
        target.write_bytes(b"new")

    monkeypatch.setattr(windows_office, "_unpack", made)
    windows_office.unpack(home / "downloads" / "package.msi", home / "office")
    assert old.read_bytes() == b"new" and not (home / "downloads" / "unpacking").exists()


def test_a_folder_of_somebody_else_is_never_replaced(home):
    mine = home / "office" / "thesis.docx"
    mine.parent.mkdir(parents=True)
    mine.write_bytes(b"thesis")
    with pytest.raises(Refusal) as refused:
        windows_office.unpack(home / "downloads" / "package.msi", home / "office")
    assert refused.value.code == "DOWNLOAD_PLACE_TAKEN" and mine.read_bytes() == b"thesis"
