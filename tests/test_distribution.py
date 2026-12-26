from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest


ROOT = Path(__file__).resolve().parents[1]


def _public_checker():
    spec = importlib.util.spec_from_file_location("check_public_tree", ROOT / "scripts" / "check_public_tree.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_public_release_allowlist_is_present_and_free_of_private_references() -> None:
    checker = _public_checker()
    assert checker.validate(ROOT) == []
    assert all(path.is_file() for path in checker.public_paths(ROOT))


@pytest.mark.skipif(not (ROOT / ".git").exists(), reason="needs the Git checkout")
def test_every_tracked_file_is_read_and_no_recorder_source_misses_the_installer(monkeypatch) -> None:
    checker = _public_checker()
    assert checker.validate_tracked(ROOT) == []
    source = "capture/Sources/MyNotesCapture/App.swift"
    paths = checker.public_paths(ROOT)
    monkeypatch.setattr(checker, "public_paths", lambda root: [path for path in paths if path != root / source])
    assert checker.validate_tracked(ROOT) == [f"source missing from PUBLIC_FILES: {source}"]


def test_installer_is_versioned_and_never_downloads_models() -> None:
    installer = (ROOT / "scripts" / "install-mynotes.sh").read_text(encoding="utf-8")
    assert "uv export" in installer and "--locked" in installer
    assert "MyNotes managed launcher" in installer
    assert "AI/speech model downloads: none" in installer


def test_the_app_and_the_engine_are_one_version_with_one_name() -> None:
    """The app offers an update by comparing versions, and the student reads one name and one number."""
    import json
    import tomllib
    from mynotes import __version__
    app = ROOT / "desktop"
    config = json.loads((app / "src-tauri/tauri.conf.json").read_text())
    assert config["productName"] == "MyNotes"
    from mynotes.onboarding import APP_IDENTIFIER
    assert config["identifier"] == APP_IDENTIFIER == "io.github.gabrizanni.mynotes.desktop"  # Settings and permissions belong to it.
    assert config["version"] == "../package.json"
    lock = json.loads((app / "package-lock.json").read_text())
    crates = tomllib.loads((app / "src-tauri/Cargo.lock").read_text())["package"]
    assert {
        "pyproject.toml": tomllib.loads((ROOT / "pyproject.toml").read_text())["project"]["version"],
        "desktop/package.json": json.loads((app / "package.json").read_text())["version"],
        "desktop/package-lock.json": lock["version"],
        "desktop/package-lock.json, packages": lock["packages"][""]["version"],
        "desktop/src-tauri/Cargo.toml": tomllib.loads((app / "src-tauri/Cargo.toml").read_text())["package"]["version"],
        "desktop/src-tauri/Cargo.lock": next(crate["version"] for crate in crates if crate["name"] == "mynotes-desktop"),
    } == dict.fromkeys(["pyproject.toml", "desktop/package.json", "desktop/package-lock.json", "desktop/package-lock.json, packages",
                        "desktop/src-tauri/Cargo.toml", "desktop/src-tauri/Cargo.lock"], __version__)


def test_on_windows_the_app_is_not_installed_among_the_students_work() -> None:
    """Tauri's own installers would use %LOCALAPPDATA%\\<product name>, the folder of settings, recordings and lessons:
    Windows has only the one of windows/setup, which removes the folders it installs."""
    import json
    config = json.loads((ROOT / "desktop/src-tauri/tauri.conf.json").read_text())
    assert not {"all", "msi", "nsis"} & set(config["bundle"]["targets"])
    installer = (ROOT / "windows/setup/MyNotes.iss").read_text(encoding="utf-8")
    assert "DefaultDirName={localappdata}\\Programs\\MyNotes\n" in installer and "DisableDirPage=yes" in installer


def test_the_text_of_the_main_window_can_be_enlarged() -> None:
    """On the Mac and on Linux the keys do nothing without the permission; on Windows the setting is enough."""
    import json
    tauri = ROOT / "desktop/src-tauri"
    main = next(w for w in json.loads((tauri / "tauri.conf.json").read_text())["app"]["windows"] if w["label"] == "main")
    allowed = json.loads((tauri / "capabilities/default.json").read_text())
    assert main["zoomHotkeysEnabled"] is True
    assert "main" in allowed["windows"] and "core:webview:allow-set-webview-zoom" in allowed["permissions"]
