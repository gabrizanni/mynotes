"""One LaunchAgent label per user: a workspace never stops or replaces another workspace's recorder.

launchctl and the home folder are synthetic: no test reads or writes ~/Library/LaunchAgents.
"""
import plistlib
import subprocess
import sys
from pathlib import Path

import pytest

from mynotes import capture
from mynotes.utils import atomic_json_write
from test_capture import event, store

REAL_HOME = Path.home()


@pytest.fixture
def mac(store, tmp_path, monkeypatch):
    """A synthetic macOS user; returns (installed plist path, launchctl actions)."""
    home = tmp_path / "home"
    monkeypatch.setattr(Path, "home", classmethod(lambda cls: home))
    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr(capture, "app_path", lambda: tmp_path / "Capture.app")
    capture.import_schedule(store, [event()])
    actions = []

    def run(command, **options):
        assert command[0] == "launchctl", command
        assert not any(str(REAL_HOME / "Library") in str(part) for part in command), command
        actions.append(command[1])
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(subprocess, "run", run)
    plist = home / "Library/LaunchAgents" / f"{capture.LABEL}.plist"
    plist.parent.mkdir(parents=True)
    return plist, actions


def install(plist: Path, workspace) -> bytes:
    plist.write_bytes(plistlib.dumps({"Label": capture.LABEL, "RunAtLoad": True, "ProgramArguments": [
        "/Applications/Synthetic.app/Contents/MacOS/MyNotesCapture", "--workspace", str(workspace)]}))
    return plist.read_bytes()


@pytest.mark.parametrize("enabled", [True, False])
@pytest.mark.parametrize("claimed", [True, False], ids=["active-here", "separate-home"])
def test_another_workspaces_recorder_is_never_touched(store, mac, tmp_path, enabled, claimed):
    plist, actions = mac
    other = tmp_path / "other workspace"
    other.mkdir()
    before = install(plist, other)
    config = store.config_path.read_bytes()
    active = capture.runtime_home() / "active.json"
    if claimed:  # This runtime home once enabled its own recorder; the plist was replaced since.
        atomic_json_write(active, {"workspace": str(store.workspace.root)})
    with pytest.raises(capture.CaptureError) as refused:
        capture.set_enabled(store, enabled)
    assert str(other) in str(refused.value) and "Nothing was changed" in str(refused.value)
    assert f'mynotes capture disable --workspace "{other}"' in str(refused.value)
    assert actions == []
    assert plist.read_bytes() == before and list(plist.parent.iterdir()) == [plist]
    assert store.config_path.read_bytes() == config
    assert active.exists() is claimed


def test_a_missing_owner_folder_is_still_refused_with_a_way_out(store, mac, tmp_path):
    plist, actions = mac
    before = install(plist, tmp_path / "unmounted")
    with pytest.raises(capture.CaptureError, match="not available now") as refused:
        capture.set_enabled(store, True)
    assert str(plist) in str(refused.value)
    assert actions == [] and plist.read_bytes() == before


def test_the_same_workspace_can_be_enabled_again_and_disabled(store, mac, tmp_path):
    plist, actions = mac
    alias = tmp_path / "alias"
    alias.symlink_to(store.workspace.root, target_is_directory=True)
    install(plist, alias)
    assert capture.set_enabled(store, True)["status"] == "ENABLED"
    assert actions == ["bootout", "bootstrap"]
    assert capture.installed_workspace(plist) == str(store.workspace.root)
    actions.clear()
    assert capture.set_enabled(store, False) == {"status": "DISABLED"}
    assert actions == ["bootout"]
    assert not plist.exists() and store.config()["enabled"] is False


UNKNOWN_OWNER = {
    "absent": None, "empty": b"", "truncated": b"<plist><dict>", "text": b"not a plist", "binary": b"bplist00\x00",
    "list": plistlib.dumps([]), "no-arguments": plistlib.dumps({"Label": "x"}),
    "no-value": plistlib.dumps({"ProgramArguments": ["app", "--workspace"]}),
    "number": plistlib.dumps({"ProgramArguments": 3}),
    "number-value": plistlib.dumps({"ProgramArguments": ["app", "--workspace", 7]})}
unknown_owner = pytest.mark.parametrize("content", UNKNOWN_OWNER.values(), ids=UNKNOWN_OWNER)


@unknown_owner
def test_an_absent_or_unreadable_plist_does_not_block_enabling(store, mac, content):
    plist, actions = mac
    if content is not None:
        plist.write_bytes(content)
    assert capture.installed_workspace(plist) is None
    assert capture.set_enabled(store, True)["status"] == "ENABLED"
    assert actions == ["bootout", "bootstrap"]
    assert capture.installed_workspace(plist) == str(store.workspace.root)


@unknown_owner
def test_disabling_what_was_never_enabled_leaves_an_unknown_recorder_alone(store, mac, content):
    plist, actions = mac
    if content is not None:
        plist.write_bytes(content)
    assert capture.set_enabled(store, False) == {"status": "DISABLED"}
    assert actions == []
    assert plist.exists() is (content is not None)
    # Once this workspace enabled it, an unreadable plist does not prevent turning it off.
    assert capture.set_enabled(store, True)["status"] == "ENABLED"
    plist.write_bytes(b"damaged")
    actions.clear()
    assert capture.set_enabled(store, False) == {"status": "DISABLED"}
    assert actions == ["bootout"] and not plist.exists()
