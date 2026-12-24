import json
import os
import shutil
import tempfile

import pytest

HOME, PASSED = pytest.StashKey[str](), pytest.StashKey[bool]()


def pytest_configure(config):
    """No test sees or touches the MyNotes, the LibreOffice, the agents' settings or the files of whoever runs it.

    A test that needs a home folder of its own still sets it.
    """
    for key in [key for key in os.environ if key.startswith('MYNOTES_') and not key.startswith(('MYNOTES_TEST_', 'MYNOTES_EVERY_CASE'))]:
        del os.environ[key]
    config.stash[HOME] = home = tempfile.mkdtemp(prefix='mynotes-tests-home-')
    os.environ.update(HOME=home, USERPROFILE=home)


def pytest_unconfigure(config):
    shutil.rmtree(config.stash.get(HOME, ''), ignore_errors=True)


@pytest.hookimpl(wrapper=True)
def pytest_runtest_makereport(item, call):
    """A test that passes leaves only the name of its folder: another test with the same path could meet what this one left in memory."""
    report = yield
    item.stash[PASSED] = item.stash.get(PASSED, True) and not report.failed
    if report.when == 'teardown' and item.stash[PASSED] and (folder := item.funcargs.get('tmp_path')):
        shutil.rmtree(folder, ignore_errors=True)
        folder.mkdir(exist_ok=True)
    return report


@pytest.fixture
def ready_argmax():
    def create(engine, model):
        path=engine.model_dir / ('openai_whisper-'+model)
        for name in ('AudioEncoder','TextDecoder','MelSpectrogram'):
            d=path/(name+'.mlmodelc');d.mkdir(parents=True,exist_ok=True);(d/'model.bin').write_bytes(b'fixture compiled model')
        for name in ('tokenizer.json','tokenizer_config.json','vocab.json'):
            (path/name).write_text(json.dumps({'fixture':True}))
        (path/'merges.txt').write_text('# fixture\na b\n')
        return path
    return create


@pytest.fixture(autouse=True)
def reference_transcription_defaults(request, monkeypatch):
    """Pipeline fixtures use the macOS reference engines on every host.

    Linux course defaults (whisper.cpp) are covered by tests marked
    ``linux_defaults``, which opt out of this pin.
    """
    if request.node.get_closest_marker("linux_defaults") is None:
        from mynotes import configuration
        monkeypatch.setattr(configuration, "is_linux", lambda: False)
