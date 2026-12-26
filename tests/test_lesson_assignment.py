"""`capture assign` on lessons that the saved registry already knows: ASSIGNED only when the library shows it."""
import pytest

from mynotes import audio_sources as sources, capture, capture_associations as links, lesson_registry as lessons, transcription_queue as queue
from mynotes.capture_courses import add_course
from test_capture import event
from test_recording_library import audio, setup, transcribe

ESTIMATE = {'associationState': 'estimated', 'reason': 'Similar title'}


@pytest.fixture
def library(setup, tmp_path):
    """A course, a calendar with lesson 1 and an occurrence without a course, and a saved registry."""
    ws, folder, _ = setup
    code = add_course(ws, 'Example course')['course']['code']
    store = capture.CaptureStore(ws)
    capture.configure(store, {})
    capture.import_schedule(store, [event(courseCode=code)])
    unknown = capture.normalize_event({'recordingID': 'e' * 32, 'title': 'Unknown subject', 'startsAt': '2026-10-13T10:00:00Z',
                                       'endsAt': '2026-10-13T11:00:00Z', 'id': 'teaching:unknown'}, {code}, 'teaching')
    store.save_schedule([*store.source_events(), unknown], store.config())
    lessons.save(ws, lessons.snapshot(ws))
    return ws, code, store


def bring_in(ws, tmp_path, name) -> str:
    path = audio(tmp_path / 'outside', name + '.wav')
    path.write_bytes(path.read_bytes()[:-2] + name.encode()[:2])
    return sources.import_audio(ws, [str(path)])['imported'][0]['recording_id']


def assign(store, recording, course, number, **more) -> dict:
    return links.assign(store, {'assignments': [{'recordingID': recording, 'courseCode': course, 'lessonNumber': number, **more}]})


def place(ws, recording) -> tuple:
    row, = [row for row in lessons.listing(ws) if recording in row['recording_ids'] and not row['hidden']]
    return row['course'], row['number']


def test_a_calendar_occurrence_gets_its_course_before_it_is_recorded(library):
    ws, code, store = library
    assert assign(store, 'e' * 32, code, 5)['status'] == 'ASSIGNED'
    occurrence = next(e for e in store.schedule()['events'] if e['id'] == 'teaching:unknown')
    assert (occurrence['courseCode'], occurrence['lessonNumber']) == (code, 5)
    row = next(row for row in lessons.listing(ws) if 'teaching:unknown' in row['event_ids'])
    assert (row['course'], row['number']) == (code, 5)
    with pytest.raises(capture.CaptureError, match='esiste già'):
        assign(store, 'e' * 32, code, 1)


def test_queued_audio_joins_the_calendar_lesson_and_stays_queued(library, tmp_path):
    ws, code, store = library
    recording = bring_in(ws, tmp_path, 'memo')
    queue.enqueue(ws, recording_id=recording)
    assert assign(store, recording, code, 1)['status'] == 'ASSIGNED'
    assert place(ws, recording) == (code, 1)
    job, = queue.status(ws)['jobs']
    assert job['status'] == 'QUEUED' and queue.refresh_queued_association(ws, job['id'])


def test_audio_leaves_a_calendar_lesson_without_renumbering_it(library, tmp_path):
    ws, code, store = library
    recording = bring_in(ws, tmp_path, 'memo')
    assign(store, recording, code, 1)
    assert assign(store, recording, code, 7)['status'] == 'ASSIGNED'
    assert place(ws, recording) == (code, 7)
    calendar = next(row for row in lessons.listing(ws) if 'static:' + code + '-L01' in row['event_ids'])
    assert calendar['number'] == 1 and calendar['recording_ids'] == [] and not calendar['hidden']


def test_a_lesson_that_took_the_number_of_another_is_never_overwritten(library, tmp_path):
    ws, code, store = library
    first, second = bring_in(ws, tmp_path, 'first'), bring_in(ws, tmp_path, 'second')
    sources.associate(ws, first, course=code, lesson=7)
    row = next(row for row in lessons.listing(ws) if first in row['recording_ids'])
    lessons.renumber(ws, [{'id': row['id'], 'number': 8}])
    assert assign(store, second, code, 7)['status'] == 'ASSIGNED'
    assert (place(ws, first), place(ws, second)) == ((code, 8), (code, 7))


def test_an_estimate_keeps_the_choice_made_in_the_lesson_page(library, tmp_path):
    ws, code, store = library
    recording = bring_in(ws, tmp_path, 'memo')
    assert assign(store, recording, code, 6, **ESTIMATE)['status'] == 'ASSIGNED'
    row = next(row for row in lessons.listing(ws) if recording in row['recording_ids'])
    lessons.renumber(ws, [{'id': row['id'], 'number': 9}])
    answer = assign(store, recording, code, 5, **ESTIMATE)
    assert answer['status'] == 'CONFLICT' and answer['recordingIDs'] == [] and 'resta' in answer['message']
    assert place(ws, recording) == (code, 9)


def test_an_estimate_on_a_taken_number_says_so_and_keeps_the_proposal(library, tmp_path):
    ws, code, store = library
    first, second = bring_in(ws, tmp_path, 'first'), bring_in(ws, tmp_path, 'second')
    assign(store, first, code, 1)
    answer = assign(store, second, code, 1, **ESTIMATE)
    assert answer['status'] == 'CONFLICT' and 'Scegli un altro numero' in answer['message']
    assert place(ws, first) == (code, 1) and place(ws, second) == (code, None)
    item = next(item for item in queue.library(ws) if item['id'] == second)
    assert item['association_state'] == 'estimated' and item['association_conflict']


def test_a_removed_lesson_is_restored_before_it_changes_course(library, tmp_path):
    ws, code, store = library
    recording = bring_in(ws, tmp_path, 'memo')
    row = next(row for row in lessons.listing(ws) if recording in row['recording_ids'])
    lessons.action(ws, {'action': 'hide', 'id': row['id']})
    with pytest.raises(capture.CaptureError, match='Ripristinala'):
        assign(store, recording, code, 5)


def test_the_transcript_of_a_recording_moves_with_it(library, tmp_path):
    ws, code, store = library
    recording = bring_in(ws, tmp_path, 'memo')
    transcribe(ws, recording)
    row = next(row for row in lessons.listing(ws) if recording in row['recording_ids'])
    text, = row['transcript_ids']
    answer = links.assign(store, {'assignments': [{'transcriptID': text, 'courseCode': code, 'lessonNumber': 1}]})
    assert answer == {'status': 'ASSIGNED', 'transcriptIDs': [text]}
    joined = next(row for row in lessons.listing(ws) if row['number'] == 1)
    assert joined['recording_ids'] == [recording] and joined['transcript_ids'] == [text]
    other = bring_in(ws, tmp_path, 'other')
    transcribe(ws, other)
    text = next(row for row in lessons.listing(ws) if other in row['recording_ids'])['transcript_ids'][0]
    with pytest.raises(ValueError, match='Scegli un altro numero'):
        links.assign(store, {'assignments': [{'transcriptID': text, 'courseCode': code, 'lessonNumber': 1}]})
    assert place(ws, other) == (None, None)


def test_an_association_without_effect_is_never_reported_as_assigned(library, tmp_path, monkeypatch):
    ws, code, store = library
    recording = bring_in(ws, tmp_path, 'memo')
    monkeypatch.setattr(lessons, 'rebind', lambda *_, **__: None)
    with pytest.raises(capture.CaptureError, match='non è stata applicata'):
        assign(store, recording, code, 5)
