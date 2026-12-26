"""An imported recording is shown with its original name; only the copied file carries the added code."""
import json
from pathlib import Path

import pytest

from mynotes import audio_sources as sources, capture, capture_associations, lesson_registry as registry, transcription_queue as queue
from mynotes.capture_courses import add_course
from mynotes.utils import atomic_json_write
from test_recording_library import audio, setup, transcribe

NAME = 'TEST lezione 1'


def bring_in(ws, tmp_path, name=NAME, **options) -> str:
    return sources.import_audio(ws, [str(audio(tmp_path / 'outside', name + '.wav'))], **options)['imported'][0]['recording_id']


def stored(ws) -> list[dict]:
    return list(registry.load(ws)['lessons'].values())


def lesson(ws, identifier) -> dict:
    return next(row for row in registry.listing(ws) if identifier in row['recording_ids'])


def as_saved_before(ws, identifier) -> str:
    """Give the saved lesson the title earlier versions wrote: the name of the copied file."""
    value = registry.load(ws)
    row = next(row for row in value['lessons'].values() if identifier in row['recording_ids'])
    row['title'] = Path(next(item for item in queue.library(ws) if item['id'] == identifier)['path']).stem
    atomic_json_write(registry.path(ws), value)
    return row['title']


@pytest.mark.parametrize('name', [NAME, 'Perché l’economia è così', 'a' * 200, 'Nota--0123456789ab', 'Prezzi (3+1)?'])
def test_the_title_is_the_original_name_and_the_copy_keeps_its_code(setup, tmp_path, name):
    ws, folder, _ = setup
    identifier = bring_in(ws, tmp_path, name)
    assert [row['title'] for row in stored(ws)] == [name] == [row['title'] for row in registry.listing(ws)]
    view = queue.library_view(ws)
    assert [row['title'] for row in view['recordings']] == [name] and view['recordings'][0]['id'] == identifier
    copy = Path(view['recordings'][0]['path'])
    assert copy.is_file() and copy.parent == folder.resolve() and copy.stem != name and len(copy.stem.rsplit('--', 1)[1]) == 12


def test_the_original_name_is_shown_wherever_the_recording_appears(setup, tmp_path):
    ws, _, _ = setup
    identifier = bring_in(ws, tmp_path)
    pending = capture_associations.pending(capture.CaptureStore(ws))['items']
    assert [(item['title'], item['recording']['title']) for item in pending] == [(NAME, NAME)]
    transcribe(ws, identifier)
    assert [job['title'] for job in queue.status(ws)['jobs']] == [NAME]
    view = queue.library_view(ws)
    assert [row['title'] for row in view['recordings'] + view['transcripts'] + view['lessons']] == [NAME] * 3


def test_an_earlier_removal_from_the_queue_shows_the_original_name(setup, tmp_path):
    ws, _, _ = setup
    identifier = bring_in(ws, tmp_path)
    queue.enqueue(ws, recording_id=identifier)
    queue.change_job(ws, queue.status(ws)['jobs'][0]['id'], 'remove')
    queue.enqueue(ws, recording_id=identifier)
    assert [event['title'] for event in queue.status(ws)['history_events']] == [NAME + ' — rimozione precedente']


def test_a_numbered_lesson_without_a_calendar_gets_the_original_name(setup, tmp_path):
    ws, _, _ = setup
    code = add_course(ws, 'Mathematics')['course']['code']
    identifier = bring_in(ws, tmp_path, course=code, lesson=4)
    assert (lesson(ws, identifier)['title'], lesson(ws, identifier)['number']) == (NAME, 4)


def test_titles_saved_before_are_cleaned_on_screen_and_never_rewritten(setup, tmp_path):
    ws, _, _ = setup
    code = add_course(ws, 'Mathematics')['course']['code']
    identifier = bring_in(ws, tmp_path, course=code, lesson=4)
    old = as_saved_before(ws, identifier)
    assert old != NAME and lesson(ws, identifier)['title'] == NAME
    before = registry.path(ws).read_bytes()
    queue.library_view(ws), queue.status(ws)
    assert registry.path(ws).read_bytes() == before
    # A later save for another reason keeps what is stored.
    registry.renumber(ws, [{'id': lesson(ws, identifier)['id'], 'number': 5}])
    row = next(row for row in stored(ws) if identifier in row['recording_ids'])
    assert (row['title'], row['number']) == (old, 5) and lesson(ws, identifier)['title'] == NAME


def test_a_title_the_user_chose_is_left_alone(setup, tmp_path):
    ws, folder, _ = setup
    code = add_course(ws, 'Mathematics')['course']['code']
    identifier = bring_in(ws, tmp_path, course=code, lesson=4)
    chosen = NAME + '--0123456789ab'  # Looks like a copy, but the user wrote it.
    edit = {'action': 'update', 'id': lesson(ws, identifier)['id'], 'patch': {'title': chosen}}
    registry.update_lesson(ws, {**edit, 'token': registry.update_lesson(ws, {**edit, 'preview': True})['token']})
    atomic_json_write(queue.root(ws) / 'labels.json', {identifier: chosen})
    assert lesson(ws, identifier)['title'] == chosen
    assert queue.library_view(ws)['recordings'][0]['title'] == chosen


@pytest.mark.parametrize('name', [NAME + '--0123456789ab', NAME + '--0123456789AB', NAME + '--0123', NAME + ' 2--0123456789ab'])
def test_a_similar_name_that_no_import_generated_is_left_alone(setup, tmp_path, name):
    """The user's own file, in the folder next to a real import."""
    ws, folder, _ = setup
    bring_in(ws, tmp_path)
    own = audio(folder, name + '.wav')
    content = bytearray(own.read_bytes()); content[-2:] = b'\x01\x00'; own.write_bytes(content)
    assert sorted(row['title'] for row in queue.library_view(ws)['recordings']) == sorted([NAME, name])
    assert name in [row['title'] for row in registry.listing(ws)]
    imports = json.loads((ws.state_dir / 'recording-library/audio-sources.json').read_text())['imports']
    assert len(imports) == 1
