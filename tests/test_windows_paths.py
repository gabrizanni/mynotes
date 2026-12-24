"""Windows refuses a path of 260 characters or more, and a folder of 248: what a notes job writes must stay below."""
from pathlib import Path

from mynotes import batch_documents, notes_run, publication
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
