"""One recorder per macOS user: the installed plist says whose it is, and no recording is ever interrupted.

launchctl, the home folder and the recorder are synthetic: nothing under the real ~/Library is read
or written. A recording is simulated as the real app does it: by holding `update.lock`.
"""
import os
import plistlib
import shlex
import shutil
import subprocess
import sys
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path

import pytest

from mynotes import capture, file_lock
from mynotes.cli import main
from mynotes.utils import atomic_json_write
from mynotes.workspace import Workspace
from test_capture import event, store

REAL_HOME = Path.home()
DEFAULT_HOME = "Library/Application Support/MyNotes/Capture"


class Mac:
    """A synthetic macOS user. `loaded` is the workspace launchd's recorder works for, None when stopped."""

    def __init__(self, home: Path):
        self.home, self.loaded, self.actions, self.recording = home, None, [], False
        self.plist = home / "Library/LaunchAgents" / f"{capture.LABEL}.plist"
        self.lease = home / DEFAULT_HOME / "update.lock"
        self.meanwhile = {}  # launchctl action -> something that happens during it, once

    def launchctl(self, command, **options):
        assert command[0] == "launchctl", command
        assert not any(str(REAL_HOME / "Library") in str(part) for part in command), command
        action = command[1]
        self.actions.append(action)
        self.meanwhile.pop(action, lambda: None)()
        if action == "bootout":
            assert not self.recording, "a recording was interrupted"
            self.loaded = None
        else:
            with self.lease.open("a+") as free:  # A lesson may be on now: the new recorder needs its lease at once.
                file_lock.flock(free.fileno(), file_lock.LOCK_EX | file_lock.LOCK_NB)
            self.loaded = capture.installed_workspace(self.plist)
        return subprocess.CompletedProcess(command, 0, "", "")

    def install(self, workspace, *, loaded=True) -> bytes:
        install(self.plist, workspace)
        self.loaded = str(workspace) if loaded else None
        return self.plist.read_bytes()

    @contextmanager
    def records(self):
        self.lease.parent.mkdir(parents=True, exist_ok=True)
        with self.lease.open("a+") as lease:
            file_lock.flock(lease.fileno(), file_lock.LOCK_EX | file_lock.LOCK_NB)
            self.recording = True
            yield
            self.recording = False


def install(plist: Path, workspace) -> bytes:
    plist.parent.mkdir(parents=True, exist_ok=True)
    plist.write_bytes(plistlib.dumps({"Label": capture.LABEL, "RunAtLoad": True, "ProgramArguments": [
        "/Applications/Synthetic.app/Contents/MacOS/MyNotesCapture", "--workspace", str(workspace)]}))
    return plist.read_bytes()


@pytest.fixture
def mac(store, tmp_path, monkeypatch):
    result = Mac(tmp_path / "home")
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: result.home))
    monkeypatch.delenv("MYNOTES_CAPTURE_HOME", raising=False)
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(capture, "app_path", lambda: tmp_path / "Capture.app")
    monkeypatch.setattr(subprocess, "run", result.launchctl)
    result.plist.parent.mkdir(parents=True)
    capture.import_schedule(store, [event()])
    return result


def another(tmp_path, name="other 'workspace'") -> capture.CaptureStore:
    """A second configured workspace; its path needs quoting in a shell."""
    workspace = Workspace.from_value(tmp_path / name)
    workspace.initialize()
    configuration = workspace.configuration_store().load()
    configuration["courses"] = [{"code": "MATH", "name": "Mathematics"}]
    workspace.configuration_store().save(configuration)
    result = capture.CaptureStore(workspace)
    capture.configure(result, {})
    capture.import_schedule(result, [event()])
    return result


def hint() -> Path:
    return capture.runtime_home() / "active.json"


def point_hint_to(workspace) -> None:
    atomic_json_write(hint(), {"workspace": str(workspace)})


def running(store, **state) -> None:
    atomic_json_write(store.runtime_path, {"pid": os.getpid(), "updatedAt": capture.iso(datetime.now(UTC)), **state})


def enabled_for(mac, store) -> None:
    assert capture.set_enabled(store, True)["status"] == "ENABLED"
    root = str(store.workspace.root)
    assert mac.loaded == capture.installed_workspace(mac.plist) == capture.read_json(hint())["workspace"] == root
    assert store.config()["enabled"] is True


def disabled_for(mac, store) -> None:
    assert capture.set_enabled(store, False) == {"status": "DISABLED"}
    assert mac.loaded is None and not mac.plist.exists() and not hint().exists()
    assert store.config()["enabled"] is False


@pytest.mark.parametrize("wanted", [True, False], ids=["enable", "disable"])
@pytest.mark.parametrize("hinted", ["this", "other", "neither", None])
def test_another_workspaces_recorder_is_refused_and_the_advice_works(store, mac, tmp_path, capsys, wanted, hinted):
    """Whatever active.json says. With "this" both workspaces used to be refused, each sending to the other."""
    other = another(tmp_path)
    before = mac.install(other.workspace.root)
    if hinted:
        point_hint_to({"this": store.workspace.root, "other": other.workspace.root, "neither": tmp_path}[hinted])
    config = store.config_path.read_bytes()
    with pytest.raises(capture.CaptureError, match="belongs to another workspace.*Nothing was changed") as refused:
        capture.set_enabled(store, wanted)
    assert mac.actions == [] and mac.plist.read_bytes() == before and store.config_path.read_bytes() == config

    command = shlex.split(str(refused.value).split("first: ", 1)[1])
    assert command == ["mynotes", "capture", "disable", "--workspace", str(other.workspace.root)]
    assert main(command[1:]) == 0, capsys.readouterr().out
    assert mac.loaded is None and not mac.plist.exists()
    (enabled_for if wanted else disabled_for)(mac, store)


@pytest.mark.parametrize("wanted", [True, False], ids=["enable", "disable"])
@pytest.mark.parametrize("fate", ["moved", "deleted", "leftovers"])
def test_a_workspace_that_is_gone_gives_way(store, mac, tmp_path, wanted, fate):
    enabled_for(mac, store)
    root = store.workspace.root
    if fate == "moved":
        shutil.move(root, tmp_path / "renamed")
        current = capture.CaptureStore(Workspace.from_value(tmp_path / "renamed"))
        running(current)  # Its last report travelled with the folder; the recorder still works for the old path.
    else:
        current = another(tmp_path)
        shutil.rmtree(root)
        if fate == "leftovers":  # The old recorder writes its state again, in a folder that is no workspace.
            (root / "state/capture").mkdir(parents=True)
    mac.actions.clear()
    with mac.records():
        with pytest.raises(capture.CaptureError, match="recording, saving audio or being updated"):
            capture.set_enabled(current, wanted)
        assert mac.actions == [] and capture.installed_workspace(mac.plist) == str(root)
    (enabled_for if wanted else disabled_for)(mac, current)
    assert "bootout" in mac.actions


@pytest.mark.parametrize("spelling", ["link", "case"])
def test_another_spelling_of_the_same_folder_is_the_same_workspace(store, mac, tmp_path, spelling):
    root = store.workspace.root
    other = tmp_path / "link" if spelling == "link" else root.with_name(root.name.upper())
    if spelling == "link":
        other.symlink_to(root, target_is_directory=True)
    elif not other.exists():
        pytest.skip("case-sensitive volume")
    assert str(other) != str(root)
    mac.install(other)
    point_hint_to(other)
    enabled_for(mac, store)
    mac.install(other)
    point_hint_to(other)
    disabled_for(mac, store)


@pytest.mark.parametrize("wanted", [True, False], ids=["enable", "disable"])
def test_a_hint_without_an_installed_recorder_blocks_nothing(store, mac, tmp_path, wanted):
    point_hint_to(another(tmp_path).workspace.root)
    (enabled_for if wanted else disabled_for)(mac, store)


def test_enabling_a_running_recorder_changes_nothing_and_repairs_the_hint(store, mac):
    enabled_for(mac, store)
    hint().unlink()
    running(store, recording=True)
    mac.actions.clear()
    config = store.config_path.read_bytes()
    with mac.records():
        assert capture.set_enabled(store, True) == {"status": "ENABLED", "alreadyRunning": True}
    assert mac.actions == [] and store.config_path.read_bytes() == config
    assert capture.read_json(hint()) == {"workspace": str(store.workspace.root)}


@pytest.mark.parametrize("wanted", [True, False], ids=["enable", "disable"])
@pytest.mark.parametrize("evidence", ["lease", "recording", "exporting"])
def test_this_workspaces_own_recording_is_never_interrupted(store, mac, tmp_path, monkeypatch, wanted, evidence):
    # Also from a separate home: launchd starts the recorder without this variable, so its lease is elsewhere.
    monkeypatch.setenv("MYNOTES_CAPTURE_HOME", str(tmp_path / "separate home"))
    enabled_for(mac, store)
    config = store.config()
    config["enabled"] = False  # Not "already enabled": enabling would restart the recorder.
    store.save_config(config)
    mac.actions.clear()
    before = mac.plist.read_bytes()
    if evidence == "lease":
        with mac.records(), pytest.raises(capture.CaptureError, match="Retry when it has finished"):
            capture.set_enabled(store, wanted)
    else:
        running(store, **{evidence: True})
        with pytest.raises(capture.CaptureError, match="Retry when it has finished"):
            capture.set_enabled(store, wanted)
        running(store)
    assert mac.actions == [] and mac.plist.read_bytes() == before
    (enabled_for if wanted else disabled_for)(mac, store)


@pytest.mark.parametrize("moment", ["after the check", "bootout", "bootstrap"])
def test_two_workspaces_enabled_together_from_different_homes_leave_one_recorder(store, mac, tmp_path, monkeypatch, moment):
    other = another(tmp_path)
    refused = []

    def second():
        with monkeypatch.context() as patch:
            patch.setenv("MYNOTES_CAPTURE_HOME", str(tmp_path / "separate home"))
            with pytest.raises(capture.CaptureError) as error:
                capture.set_enabled(other, True)
            refused.append(str(error.value))

    mac.meanwhile[moment] = second
    app = capture.app_path()
    # Asked once the owner is checked and before the plist is written.
    monkeypatch.setattr(capture, "app_path", lambda: mac.meanwhile.pop("after the check", lambda: None)() or app)
    enabled_for(mac, store)
    assert len(refused) == 1 and mac.actions == ["bootout", "bootstrap"]
    assert other.config()["enabled"] is False


UNKNOWN_OWNER = {
    "absent": None, "empty": b"", "truncated": b"<plist><dict>", "text": b"not a plist", "binary": b"bplist00\x00",
    "list": plistlib.dumps([]), "no-arguments": plistlib.dumps({"Label": "x"}),
    "no-value": plistlib.dumps({"ProgramArguments": ["app", "--workspace"]}),
    "number": plistlib.dumps({"ProgramArguments": 3}),
    "number-value": plistlib.dumps({"ProgramArguments": ["app", "--workspace", 7]})}
unknown_owner = pytest.mark.parametrize("content", UNKNOWN_OWNER.values(), ids=UNKNOWN_OWNER)


@unknown_owner
def test_an_absent_or_unreadable_plist_does_not_block_enabling(store, mac, content):
    if content is not None:
        mac.plist.write_bytes(content)
    assert capture.installed_workspace(mac.plist) is None
    enabled_for(mac, store)
    assert mac.actions == ["bootout", "bootstrap"]


@unknown_owner
def test_disabling_what_was_never_enabled_leaves_an_unknown_recorder_alone(store, mac, content):
    if content is not None:
        mac.plist.write_bytes(content)
    assert capture.set_enabled(store, False) == {"status": "DISABLED"}
    assert mac.actions == [] and mac.plist.exists() is (content is not None)
    # Once this workspace enabled it, an unreadable plist does not prevent turning it off.
    enabled_for(mac, store)
    mac.plist.write_bytes(b"damaged")
    mac.actions.clear()
    disabled_for(mac, store)
    assert mac.actions == ["bootout"]
