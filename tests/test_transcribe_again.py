"""A finished recording is heard again when the student asks: the text of before stays, and the lesson uses the new one."""
import json
from dataclasses import replace
from pathlib import Path

import pytest

from mynotes import asr, cli, lesson_registry, transcription_queue as queue
from mynotes.capture_courses import add_course
from mynotes.transcript_library import import_transcript, scan
from mynotes.transcription import run_transcription
from test_recording_library import audio, setup  # noqa: F401


@pytest.fixture
def lesson(setup):  # noqa: F811
    ws, folder, engine = setup
    add_course(ws, 'Demo studies')
    audio(folder, 'DEMOSTUDIES 3.wav')
    lecture = queue.library(ws)[0]['lecture_id']
    assert lecture == 'DEMOSTUDIES-L03'
    run_transcription(ws, lecture)
    first = engine.transcribe

    def second(*args, **options):
        result = first(*args, **options)
        return replace(result, segments=[{**row, 'text': 'Other words, in the right language.'} for row in result.segments])
    return ws, engine, lecture, lambda: setattr(engine, 'transcribe', second)


def row_of(ws):
    row, = [row for row in lesson_registry.listing(ws) if row['number'] == 3]
    return row


def used(ws):
    row, texts = row_of(ws), {text['id']: text for text in scan(ws)}
    chosen = lesson_registry.lesson_texts(row, [texts[key] for key in row['transcript_ids']], {'excluded': [], 'preferred': {}})
    return [Path(text['path']).read_text() for text in chosen]


def test_without_asking_the_text_is_the_one_of_before(lesson):
    ws, engine, lecture, _ = lesson
    assert run_transcription(ws, lecture)['cache_reused'] and engine.calls == 1


def test_the_new_text_is_used_and_the_corrections_of_before_are_kept(lesson):
    ws, engine, lecture, other_words = lesson
    mine = Path(queue.library(ws)[0]['export_text'])
    mine.write_text('My own corrections')
    other_words()
    result = run_transcription(ws, lecture, again=True)
    assert engine.calls == 2 and not result['cache_reused'] and result['status'] == 'COMPLETED'
    assert mine.read_text() == 'My own corrections'
    row = row_of(ws)
    assert len(row['transcript_ids']) == 2 and not row['revision_required']  # Nothing to choose: the student has just asked for it.
    assert [('Other words' in text, 'My own' in text) for text in used(ws)] == [(True, False)]
    # And once more, over a choice already made.
    run_transcription(ws, lecture, again=True)
    assert engine.calls == 3 and not row_of(ws)['revision_required'] and len(used(ws)) == 1


@pytest.mark.parametrize('stop', [KeyboardInterrupt(), RuntimeError('boom')])
def test_a_second_hearing_that_stops_takes_nothing_away(lesson, stop):
    ws, engine, lecture, _ = lesson
    before = used(ws)

    def stopped(*args, **options):
        raise stop
    engine.transcribe = stopped
    with pytest.raises(type(stop)):
        run_transcription(ws, lecture, again=True)
    assert queue.library(ws)[0]['transcription_status'] == 'COMPLETED'  # So the student can ask again.
    assert used(ws) == before and len(row_of(ws)['transcript_ids']) == 1


@pytest.mark.parametrize('chosen', ['theirs', 'its own'])
def test_beside_a_text_of_another_source_the_choice_of_the_student_decides(lesson, tmp_path, chosen):
    ws, engine, lecture, other_words = lesson
    row, own = row_of(ws), row_of(ws)['transcript_ids'][0]
    (tmp_path / 'From a friend.txt').write_text('What a friend wrote down of the same lecture, in another way and with other words.')
    import_transcript(ws, tmp_path / 'From a friend.txt', course='DEMOSTUDIES', lesson=3, replace=True)
    theirs, = set(row_of(ws)['transcript_ids']) - {own}
    lesson_registry.action(ws, {'id': row['id'], 'action': 'prefer-transcript', 'transcript': theirs if chosen == 'theirs' else own})
    other_words()
    run_transcription(ws, lecture, again=True)
    assert ['Other words' in text for text in used(ws)] == [chosen == 'its own'] and len(row_of(ws)['transcript_ids']) == 3


def test_a_second_attempt_that_fails_leaves_everything_as_it_was(lesson):
    ws, engine, lecture, _ = lesson
    before, text = row_of(ws), used(ws)

    def broken(*args, **options):
        raise asr.ASRError('the engine stopped')
    engine.transcribe = broken
    with pytest.raises(asr.ASRError):
        run_transcription(ws, lecture, again=True)
    assert used(ws) == text and row_of(ws)['transcript_ids'] == before['transcript_ids']
    engine.transcribe = None  # Not even asked: the text of before is good.
    assert run_transcription(ws, lecture)['cache_reused']


def test_the_command_has_it_too(lesson, capsys):
    ws, engine, lecture, _ = lesson
    assert cli.main(['transcribe', lecture, '--workspace', str(ws.root), '--json', '--again']) == 0
    assert engine.calls == 2 and json.loads(capsys.readouterr().out.strip().splitlines()[-1])['cache_reused'] is False
