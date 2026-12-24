"""What 0.4.1 left behind is found, said and finished by this version, without paying for it again.

The jobs are made by the engine of today and then put in the shape 0.4.1 saved: no `stop`, only a status and the name
of the error.
"""
import json
import os
import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from mynotes import batch, batch_documents, lesson_registry, transcription_queue as queue
from mynotes.batch_recovery import batch_status
from mynotes.notes_run import run_notes
from mynotes.publication import PublicationError
from mynotes.recording_library import folder, records
from mynotes.serve import Server
from student_helpers import Student
from test_notes_run import NoProvider, finished_batch
from test_scattered_pieces import deck
from test_stops_and_resumes import DONE, desk  # noqa: F401 - the fixture

pytestmark = pytest.mark.skipif(os.name == 'nt', reason='the stand-in agent is a POSIX script')


def as_saved_by_041(desk, batch_id, status, kind, phase):
    path = desk.ws.runs_dir / '_batches' / batch_id / 'notes-run.json'
    state = batch._read(path)
    state.pop('stop', None)
    state.update(status=status, problem={'kind': kind, 'message': 'words of a developer', 'failed_phase': phase, 'saved_content_preserved': True})
    batch._save(path, state)


# what the agent does, where the job stopped, status and error 0.4.1 saved, what is said now, what the app offers, requests in all
OLDER = [
    ('write', 'word', 'STOPPED', 'PublicationError', 'BUILDING_WORD', 'word_failed', 'resume', 'free', 1),
    ('write', 'word', 'FAILED', 'WorkflowError', 'GENERATING', 'stopped', 'resume', 'free', 1),
    ('quota', 'agent', 'PAUSED_QUOTA', 'ProviderQuotaError', 'GENERATING', 'quota_exhausted', 'resume', 'one_request', 2),
    ('nothing', 'agent', 'FAILED', 'ProviderError', 'GENERATING', 'agent_error', 'regenerate', 'one_request', 2),
]


@pytest.mark.parametrize('does,where,status,kind,phase,code,offer,cost,calls', OLDER, ids=[f'{row[2]} {row[3]}' for row in OLDER])
def test_a_job_stopped_by_041_says_why_and_what_going_on_costs(desk, monkeypatch, does, where, status, kind, phase, code, offer, cost, calls):  # noqa: F811
    desk.does(does, 'write')
    with monkeypatch.context() as broken:
        if where == 'word':
            broken.setattr(batch_documents, 'build_batch_documents', lambda *a, **k: (_ for _ in ()).throw(PublicationError('no renderer')))
        job = desk.notes([1])['batch_id']
    as_saved_by_041(desk, job, status, kind, phase)
    stop = batch_status(desk.ws, job)['stop']
    assert (stop['code'], stop['next'], stop['cost']) == (code, offer, cost) and 'developer' not in stop['message']
    final = desk.notes([1], regenerate=True) if offer == 'regenerate' else desk.notes(resume=job)
    assert final['status'] in DONE and desk.calls() == calls
    assert batch_status(desk.ws, final['batch_id'])['stop'] is None


@pytest.mark.parametrize('before,after,noted', [(4, 9, False), (None, 9, False), (4, 9, True), (4, 9, 'by another lesson')])
def test_a_lesson_renumbered_by_041_asks_for_a_review_only_when_it_has_notes(tmp_path, monkeypatch, before, after, noted):
    """0.4.1 marked every lesson with a text that got a number, and then no notes could be asked for it."""
    student = Student(tmp_path, monkeypatch)
    course = student.course()
    recording = student.import_audio(student.audio('Memo.wav', 30), course, 1)
    assert student.transcribe(recording).status == 'COMPLETED'
    lesson = student.lesson(course, 1)
    assert student.edit_lesson(lesson['id'], number=after).status == 'OK'
    path = lesson_registry.path(student.workspace)
    saved = json.loads(path.read_text())
    row = saved['lessons'][lesson['id']]
    row.update(revision_required=True, review_original=before, aliases=[key for key in row['aliases'] if not key.startswith('lesson:')] + ([f'lesson:{course}-L{before:02d}'] if before else []))
    path.write_text(json.dumps(saved))
    if noted:
        folder = student.workspace.runs_dir / f'{course}-L{before if noted is True else after:02d}'
        folder.mkdir(parents=True, exist_ok=True)
        (folder / 'lecture_notes.candidate.json').write_text('{}')
    plan = student.call('notes.plan', course=course, lessons=str(after))
    if noted:
        assert json.loads(path.read_text())['lessons'][lesson['id']]['review_course'] == course  # Looked at once.
        assert plan.detail['code'] == 'LESSON_NEEDS_REVIEW' and student.lesson(course, after)['revision_required']
        return
    assert not plan.error and plan.data['requests'] == 1, plan.error
    assert not student.lesson(course, after)['revision_required']
    done = student.notes(course, after)
    assert done.word and len(student.writer.requests) == 1, done.data.get('problem')


@pytest.mark.parametrize('audio', ['there', 'deleted'])
def test_a_lesson_transcribed_by_its_number_in_041_keeps_its_text_without_the_audio(tmp_path, monkeypatch, audio):
    """0.4.1 left that text only in the private folder: with the audio gone, the lesson was gone from the library too."""
    student = Student(tmp_path, monkeypatch)
    course = student.course()
    store = student.workspace.configuration_store()
    configuration = store.load()
    configuration['paths']['recording_dirs'] = [str(student.downloads)]
    store.save(configuration)
    source = student.audio(f'{course} L01.wav', 30)
    done = student.cli('transcribe', f'{course}-L01', '--json')
    assert done.exit_code == 0, done.stderr
    saved = student.workspace.runs_dir / f'{course}-L01/asr/transcript.json'
    os.utime(saved, (1_700_000_000, 1_700_000_000))
    # Written only by this version.
    for kept in (folder(student.workspace) / 'Trascrizioni', *(student.workspace.state_dir / name for name in ('recording-library', 'transcription-queue', 'last-good'))):
        shutil.rmtree(kept, ignore_errors=True)
    if audio == 'deleted':
        source.unlink()
    for _ in range(2):  # Once: never a second copy.
        lesson = student.lesson(course, 1)
        assert len(lesson['transcript_ids']) == 1
        texts = student.call('library.transcripts').data['transcripts']
        assert [Path(row['path']).name for row in texts] == [f'{course} L01.txt'] and 'VOICE30' in Path(texts[0]['path']).read_text()


def test_after_an_update_only_the_lessons_whose_files_changed_ask_for_something(tmp_path, monkeypatch):
    """The notes of 0.4.1 say little of the files that were there: the app compares them once, and nobody is asked to."""
    student = Student(tmp_path, monkeypatch)
    course = student.course()
    for number in (1, 2, 3):
        student.call('library.importTranscript', path=str(student.text(f'Testo {number}.txt', f'TEXT{number}')), course=course, lesson=number)
        deck('La scorta copre il ritardo', name=f'Lezione {number}.pptx')(student.folder(course, 'materials'))
        student.notes(course, number)
    store = student.workspace.configuration_store()
    configuration = store.load()
    configuration['courses'][0]['folders']['syllabus'] = str(student.text('Programma.txt', 'PROGRAMMA'))
    store.save(configuration)
    assert not any(student.lesson(course, number)['notes_to_check'] for number in (1, 2, 3))  # The programme changes no notes.
    deck('La scorta copre il ritardo', name='Lezione 1.pptx', marked=True)(student.folder(course, 'materials'))
    deck('Il lotto economico', name='Lezione 2.pptx')(student.folder(course, 'materials'))
    assert [student.lesson(course, number)['notes_to_check'] for number in (1, 2, 3)] == [True, True, False]
    Server._tidy(SimpleNamespace(workspace=str(student.workspace.root)))
    rows = [student.lesson(course, number) for number in (1, 2, 3)]
    assert not any(row['notes_to_check'] for row in rows) and [bool(row['notes_outdated']) for row in rows] == [False, True, False]
    assert len(student.writer.requests) == 3


def test_a_job_of_before_03_that_cannot_go_on_says_so_and_what_to_do(tmp_path, monkeypatch):
    """Its slide choices, or its files, are not those of today: resuming said to try again, for free, every time."""
    ws, job = finished_batch(tmp_path, monkeypatch)
    path = ws.runs_dir / '_batches' / job / 'manifest.json'
    manifest = batch._read(path)
    batch._save(path, {**manifest, 'status': 'FAILED', 'selection': {'slide-of-then': {'owner': 'OPS-L01'}}})
    for _ in range(2):
        stopped = run_notes(ws, 'OPS', resume=job, provider_adapter=NoProvider())
        stop = batch_status(ws, job)['stop']
        assert stopped['status'] == 'STOPPED' and not stopped['published_to_word'] and stopped['stop'] == stop
        assert (stop['code'], stop['next'], stop['requests'], stop['cost']) == ('older_version', 'regenerate', 2, 'several_requests')
        assert '2 richieste' in stop['message']


@pytest.mark.parametrize('noted', [True, False], ids=['with notes', 'without notes'])
def test_a_text_that_041_kept_to_itself_asks_nothing_about_finished_notes(tmp_path, monkeypatch, noted):
    """A short trial recording, heard and never shown: its text came out with the update, and the finished lesson asked which one to use."""
    student = Student(tmp_path, monkeypatch)
    workspace, course = student.workspace, student.course()
    student.call('library.importTranscript', path=str(student.text('Lezione.txt', 'TEXTONE')), course=course, lesson=1)
    if noted:
        student.notes(course, 1)
    used = student.lesson(course, 1)['transcript_ids']
    trial = student.import_audio(student.audio('Prova.wav', 25), course, 1)
    assert student.transcribe(trial).status == 'COMPLETED'
    index, lessons = workspace.state_dir / 'recording-library/transcripts.json', lesson_registry.path(workspace)
    texts, saved = json.loads(index.read_text()), json.loads(lessons.read_text())
    Path(next(row['path'] for row in texts.values() if row['recording_id'] == trial)).unlink()
    index.write_text(json.dumps({key: row for key, row in texts.items() if row['recording_id'] != trial}))
    next(row for row in saved['lessons'].values() if trial in row['recording_ids'])['transcript_ids'] = used
    lessons.write_text(json.dumps(saved))
    (index.parent / 'kept-texts.json').unlink(missing_ok=True)
    with queue.database(workspace) as connection:
        for identifier, row in records(workspace).items():
            old = {key: value for key, value in row.items() if not key.startswith(('export_', 'transcript_', 'archive_'))}
            connection.execute('UPDATE recordings SET metadata=? WHERE id=?', (json.dumps(old), identifier))
    os.utime(workspace.runs_dir / '_recordings' / trial / 'asr/transcript.json', (1_700_000_000, 1_700_000_000))
    row = student.lesson(course, 1)
    assert len(row['transcript_ids']) == 2 and row['revision_required'] is not noted  # Before paying, the student says which one.
    if noted:
        assert row['notes_outdated'] is None and student.call('notes.plan', course=course, lessons='1').data['requests'] == 0


def test_a_transcript_kept_beside_the_slides_is_never_a_slide_of_another_lesson(tmp_path, monkeypatch):
    """Lesson 2 became lesson 1: its slides keep «L02», and so does the transcript of the lesson 2 of today, that is another one."""
    student = Student(tmp_path, monkeypatch)
    course = student.course()
    materials = student.folder(course, 'materials')
    student.call('library.importTranscript', path=str(student.text('Prima.txt', 'TEXTONE')), course=course, lesson=2)
    deck('La scorta copre il ritardo', name='L02.pptx')(materials)
    assert not student.edit_lesson(student.lesson(course, 2)['id'], number=1).error
    student.notes(course, 1)
    student.call('library.importTranscript', path=str(student.text('Seconda.txt', 'TEXTTWO')), course=course, lesson=2)
    text = next(row for row in student.call('library.transcripts').data['transcripts'] if row['lecture_id'] == f'{course}-L02')
    shutil.copy2(text['path'], materials / f'{course}_L02.txt')
    student.text('L02 esercizi.txt', 'ESERCIZI', materials)
    Server._tidy(SimpleNamespace(workspace=str(student.workspace.root)))
    assert [row['name'] for row in student.lesson(course, 1)['notes_outdated']['files']] == ['L02 esercizi.txt']  # A text of the student is a file like the others.
    student.notes(course, 1, regenerate=True)
    student.notes(course, 2)
    read = {number: [(Path(row['path']).name, row['role']) for row in json.loads((student.workspace.runs_dir / f'{course}-L0{number}/source_pack.json').read_text())['sources']]
            for number in (1, 2)}
    assert ('L02.pptx', 'lecture_material') in read[1] and not any(name == f'{course}_L02.txt' and role == 'lecture_material' for rows in read.values() for name, role in rows)
