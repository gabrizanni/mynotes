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
def test_every_tracked_file_is_read_and_no_app_source_misses_the_installer(monkeypatch) -> None:
    checker = _public_checker()
    assert checker.validate_tracked(ROOT) == []
    source = "setup/Sources/MyNotesSetup/App.swift"
    monkeypatch.setattr(checker, "PUBLIC_FILES", tuple(name for name in checker.PUBLIC_FILES if name != source))
    assert checker.validate_tracked(ROOT) == [f"source missing from PUBLIC_FILES: {source}"]


def test_installer_is_versioned_and_never_downloads_models() -> None:
    installer = (ROOT / "scripts" / "install-mynotes.sh").read_text(encoding="utf-8")
    assert "uv export" in installer and "--locked" in installer
    assert "MyNotes managed launcher" in installer
    assert "AI/speech model downloads: none" in installer
