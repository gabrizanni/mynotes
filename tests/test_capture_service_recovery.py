"""Service recovery uses synthetic launchctl and preserves recorder preferences on failure."""
from pathlib import Path
import subprocess
import sys

import pytest

from mynotes import capture
from test_capture import store


@pytest.mark.parametrize('enabled', [False, True])
def test_failed_bootstrap_preserves_previous_preferences(store, tmp_path, monkeypatch, enabled):
    config = store.config()
    config.update(enabled=enabled, paused=True)
    store.save_config(config)
    before = store.config()
    monkeypatch.setattr(Path, 'home', classmethod(lambda cls: tmp_path / 'home'))
    monkeypatch.setattr(sys, 'platform', 'darwin')
    monkeypatch.setattr(capture, 'app_path', lambda: tmp_path / 'Capture.app')
    calls = []

    def run(args, **kwargs):
        calls.append(args)
        return subprocess.CompletedProcess(args, 5 if args[1] == 'bootstrap' else 0, '', 'Synthetic launch failure')

    monkeypatch.setattr(subprocess, 'run', run)
    with pytest.raises(capture.CaptureError, match='non ha avviato il registratore'):
        capture.set_enabled(store, True)
    after = store.config()
    assert {k: v for k, v in after.items() if k != 'revision'} == {k: v for k, v in before.items() if k != 'revision'}
    assert [a[1] for a in calls] == ['bootout', 'bootstrap']
