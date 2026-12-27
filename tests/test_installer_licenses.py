"""The Windows installer has no GPL library, and says which others it has and where their source is."""
import importlib.util
import json
import re
import tarfile
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[1]
PINS = json.loads((ROOT / "windows/setup/pyav.json").read_text(encoding="utf-8"))
NOTICES = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")


def script(path):
    spec = importlib.util.spec_from_file_location(Path(path).stem, ROOT / path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize("name", [
    "runtime/Lib/site-packages/av.libs/libx264-165-11f58e196647ac55063ea2b47126f2a6.dll",
    "runtime/Lib/site-packages/av.libs/libx265-e5556c00d79789a6a7fababf3f4bc6c0.dll", "speech/x265.txt", "office/program/libx264.dll"])
def test_a_gpl_library_stops_the_installer(tmp_path, monkeypatch, name):
    builder = script("windows/setup/build_candidate.py")
    asked = []
    monkeypatch.setattr(builder, "run", lambda *args, **_options: asked.append(args))
    for allowed in ("runtime/Lib/site-packages/av.libs/avcodec-62.dll", "office/program/xpdfimport.exe", "office/share/xpdfimport/poppler_data/x"):
        (tmp_path / allowed).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / allowed).touch()
    builder.refuse_gpl(tmp_path)
    assert len(asked) == 1  # FFmpeg is asked how it was built.
    (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / name).touch()
    with pytest.raises(RuntimeError, match=re.escape(name)):
        builder.refuse_gpl(tmp_path)


def test_the_installer_has_the_pyav_of_the_lock_and_the_notices_name_it():
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    locked, = (row["version"] for row in lock["package"] if row["name"] == "av")
    assert PINS["pyav"]["version"] == locked
    assert f"PyAV {locked} and FFmpeg {PINS['ffmpeg']['version']}, both unmodified" in NOTICES
    assert not [option for option in PINS["ffmpeg"]["configure"] if re.match("--enable-(gpl|nonfree|version3|lib)", option)]


@pytest.mark.parametrize("old", [False, True])
def test_the_source_archive_is_the_one_that_the_notices_promise(tmp_path, monkeypatch, old):
    sources = script("scripts/third_party_sources.py")
    monkeypatch.setattr(sources, "fetch", lambda address, digest, target: address.encode())
    result = sources.build(tmp_path, tmp_path / "cache", old=old)
    assert f"`{result.name}`" in NOTICES
    with tarfile.open(result) as archive:
        names = {name.partition("/")[2] for name in archive.getnames()}
    assert any("x264" in name for name in names) is old and ("licenses/GPL-2.0.txt" in names) is old
    if not old:
        assert {"build/build_pyav.py", "build/pyav.json", "licenses/LGPL-2.1.txt", "ffmpeg-8.0.4.tar.xz"} <= names
        assert f"lxml {sources.LXML} as published on PyPI" in NOTICES and f"lxml-{sources.LXML}.tar.gz" in names
        assert any(name.startswith("winlibs-libiconv-") for name in names)
