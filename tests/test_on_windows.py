"""What Windows does otherwise: short paths, files that are open, names it refuses, updates over the old version, sleep."""
import ast
import errno
import importlib.util
import json
import os
import re
from pathlib import Path

import pytest

from mynotes import batch_documents, execution, notes_run, onboarding, publication, refusals, rpc_job, utils
from mynotes.utils import checkpoint_folder
from test_autonomous_organization import prepared
from test_publication import fake_render
from test_simple_notes import install

WORKSPACE = "C:\\Users\\" + "x" * 20 + "\\AppData\\Local\\MyNotes\\workspace\\"  # The longest user name Windows gives.
TEMPORARY = len(".") + len(".") + 8  # `atomic_json_write` adds these to a name until the file is whole.
LONGER_CODE = 12  # A course code may be this much longer than the one of the tests; some names hold it twice.


def test_a_notes_job_fits_in_a_windows_path(tmp_path, monkeypatch):
    ws = prepared(tmp_path)
    configuration = ws.configuration_store().load()
    configuration["providers"]["configured"]["agy"] = {"model": "gemini-test", "effort": "medium"}
    ws.configuration_store().save(configuration)
    install(monkeypatch, [])
    monkeypatch.setattr(publication, "_render_and_validate", fake_render)
    monkeypatch.setattr(batch_documents, "_render_and_validate", fake_render)
    result = notes_run.run_notes(ws, "OPS", [1, 2], provider="agy")
    assert result["status"] in {"COMPLETED", "COMPLETED_WITH_WARNINGS"}, result.get("problem")

    written = [path for path in (ws.runs_dir / "_batches").rglob("*")]
    assert any("generation-checkpoints" in path.parts for path in written)
    for path in written:
        relative = path.relative_to(ws.root)
        length = len(WORKSPACE) + len(str(relative)) + LONGER_CODE * str(relative).count("OPS")
        assert length + (0 if path.is_dir() else TEMPORARY) < (248 if path.is_dir() else 260), relative


def test_work_of_an_earlier_version_keeps_its_folder(tmp_path):
    fingerprint = "ab" * 32
    new = checkpoint_folder(tmp_path, fingerprint)
    assert new == tmp_path / "generation-checkpoints" / fingerprint[:16]
    earlier = tmp_path / "generation-checkpoints" / fingerprint
    earlier.mkdir(parents=True)
    assert checkpoint_folder(tmp_path, fingerprint) == earlier
    assert Path(earlier).is_dir() and not new.exists()


@pytest.mark.parametrize("write", [
    lambda path: utils.atomic_json_write(path, {"new": True}),
    lambda path: utils.atomic_bytes_write(path, b"new"),
    lambda path: rpc_job._write_atomically(path, "new"),
])
def test_a_file_read_in_that_instant_is_replaced_a_moment_later(tmp_path, monkeypatch, write):
    """Windows refuses to replace a file that something reads: the app asks for the state of a transcription every second."""
    path, tries = tmp_path / "status.json", []
    path.write_text("old")

    def replace(source, target, real=os.replace):
        tries.append(target)
        if len(tries) < 4:
            raise PermissionError(13, "Access is denied", str(source), 5, str(target))
        real(source, target)

    monkeypatch.setattr(utils, "WINDOWS", True)
    monkeypatch.setattr(os, "replace", replace)
    write(path)
    assert len(tries) == 4 and "new" in path.read_text()
    assert [item.name for item in tmp_path.iterdir()] == ["status.json"]


@pytest.mark.parametrize("windows", [True, False])
def test_a_word_that_stays_open_is_refused_and_unchanged(tmp_path, monkeypatch, windows):
    path, tries = tmp_path / "Corso.docx", []
    path.write_text("old")

    def replace(source, target):
        tries.append(target)
        raise PermissionError(13, "Access is denied", str(source), 5, str(target))

    monkeypatch.setattr(utils, "WINDOWS", windows)
    monkeypatch.setattr(utils, "BUSY_SECONDS", 0.1)
    monkeypatch.setattr(os, "replace", replace)
    with pytest.raises(PermissionError):
        utils.atomic_bytes_write(path, b"new")
    assert path.read_text() == "old" and [item.name for item in tmp_path.iterdir()] == ["Corso.docx"]
    assert len(tries) > 1 if windows else len(tries) == 1


def test_a_course_never_has_the_name_of_a_windows_device():
    """The folders of a course have its code, and `Documents\\MyNotes\\COM1` cannot be made."""
    from mynotes.capture_courses import new_code
    assert new_code({"courses": []}, "Com 1") == "COM12" and new_code({"courses": []}, "Aux") == "AUX2"
    assert new_code({"courses": []}, "Comunicazione 1") == "COMUNICAZION" and new_code({"courses": []}, "Console") == "CONSOLE"


def test_sentences_for_every_system_do_not_name_the_mac():
    """Only what runs on a Mac alone may: its recorder and the Finder aliases."""
    source = Path(utils.__file__).parent
    for path in sorted(source.glob("*.py")):
        if path.name in {"capture.py", "path_links.py", "cli.py"}:
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and " " in node.value and "\n" not in node.value:
                assert not re.search(r"\b(sul|del|il|dal) (Mac|Finder)\b", node.value, re.IGNORECASE), f"{path.name}:{node.lineno}: {node.value}"


def test_a_windows_update_leaves_nothing_of_the_version_before():
    """The app reads the version from `mynotes-<version>.dist-info`: with the old one still there it would ask for an update for ever."""
    script = (Path(__file__).parents[1] / "windows/setup/MyNotes.iss").read_text(encoding="utf-8")
    removed = re.findall(r'^Type: filesandordirs; Name: "\{app\}\\(.+)"$', script.partition("[InstallDelete]")[2].partition("[Files]")[0], re.MULTILINE)
    assert removed == ["desktop", "runtime", "licenses"]
    prepare = script.partition("function PrepareToInstall")[2].partition("\nend;")[0]
    assert prepare.index("MaintainCapture('quiesce'") < prepare.index("EngineIsRunning")


def test_the_windows_installer_says_everything_in_the_two_languages_of_the_app():
    script = (Path(__file__).parents[1] / "windows/setup/MyNotes.iss").read_text(encoding="utf-8-sig")
    said = {lang: set(re.findall(rf"^{lang}\.(\w+)=\S", script, re.MULTILINE)) for lang in ("en", "it")}
    assert said["en"] == said["it"] >= set(re.findall(r"CustomMessage\('(\w+)'\)", script)) | {"SetupAppRunningError", "UninstallAppRunningError"}
    assert re.findall(r"RaiseException\('|MsgBox\('|Result := '[A-Z]", script) == []


@pytest.mark.parametrize("number", [39, 112, 1295])
def test_every_full_disk_of_windows_is_a_full_disk(number):
    """Python gives an errno of its own only to the second."""
    error = OSError(errno.EINVAL, "disk")
    error.winerror = number
    assert refusals.disk_full(error) and refusals.told(error)[0] == "DISK_FULL"


def test_the_windows_installer_carries_one_app_and_knows_when_it_is_open(tmp_path, monkeypatch):
    """The app is the one of the Mac; the names the installer uses for it are the ones it really has."""
    root = Path(__file__).parents[1]
    config = json.loads((root / "desktop/src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    script = (root / "windows/setup/MyNotes.iss").read_text(encoding="utf-8")
    code = "\n".join(line for line in script.splitlines() if not line.startswith(";"))
    assert "MyNotes.Desktop.exe" not in code
    start, desktop = re.findall(r"^Name: .+$", code.partition("[Icons]")[2].partition("[Run]")[0], re.MULTILINE)
    assert start.startswith(r'Name: "{group}\MyNotes"') and desktop.startswith(r'Name: "{userdesktop}\MyNotes"') and "Check: WantsDesktopIcon" in desktop
    for icon in (start, desktop):
        assert r'Filename: "{app}\desktop\mynotes-desktop.exe"' in icon
        # Notifications need the identifier on the link; the update waits for the mutex the app holds.
        assert f'AppUserModelID: "{config["identifier"]}"' in icon
    # The window by which the installer finds the open app is the one of tauri-plugin-single-instance.
    assert f"FindWindowByClassName('{config['identifier']}-sic')" in code
    mutexes = re.search(r"^AppMutex=(.+)$", code, re.MULTILINE)[1].split(",")
    assert mutexes == ["MyNotes.Windows.Desktop.Running", f'{config["identifier"]}-sim']

    spec = importlib.util.spec_from_file_location("build_candidate", root / "windows/setup/build_candidate.py")
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    commands = []
    monkeypatch.setattr(builder, "run", lambda *args, **_options: commands.append(args[1:]))
    monkeypatch.setattr(builder.shutil, "which", lambda name: name)
    monkeypatch.setenv("CARGO_TARGET_DIR", str(tmp_path))
    (tmp_path / "release").mkdir()
    (tmp_path / "release/mynotes-desktop.exe").write_bytes(b"MZ")
    stage = tmp_path / "stage"
    stage.mkdir()
    builder.stage_app(stage)
    assert commands == [("ci",), ("run", "tauri", "build", "--", "--no-bundle")]
    assert {path.relative_to(stage / "desktop").as_posix() for path in (stage / "desktop").rglob("*") if path.is_file()} == {
        "mynotes-desktop.exe", *config["bundle"]["resources"].values()}


def test_windows_stays_awake_while_an_agent_writes(monkeypatch):
    """As on a Mac: asleep, the computer would cut a request that is already paid."""
    states = []
    monkeypatch.setattr(execution, "WINDOWS", True)
    monkeypatch.setattr(execution, "_windows_awake", states.append)
    monkeypatch.setattr(execution.subprocess, "Popen", lambda *a, **k: pytest.fail("no program to start on Windows"))
    with pytest.raises(KeyboardInterrupt), execution.prevent_idle_sleep():
        assert states == [0x80000001]
        raise KeyboardInterrupt
    assert states == [0x80000001, 0x80000000]


def test_the_folders_of_a_course_are_in_the_documents_that_explorer_shows(tmp_path, monkeypatch):
    """OneDrive moves Documents: a course made in the old one is nowhere the student looks."""
    monkeypatch.delenv("MYNOTES_USER_HOME", raising=False)
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(onboarding, "documents_home", lambda: tmp_path / "OneDrive - Università" / "Documenti")
    assert onboarding.documents_root() == tmp_path / "OneDrive - Università" / "Documenti" / "MyNotes"
    (tmp_path / "Documents" / "MyNotes").mkdir(parents=True)
    assert onboarding.documents_root() == tmp_path / "Documents" / "MyNotes"  # The courses of before stay together.
    monkeypatch.setenv("MYNOTES_USER_HOME", str(tmp_path / "other"))
    assert onboarding.documents_root() == tmp_path / "other" / "Documents" / "MyNotes"
