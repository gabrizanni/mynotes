"""The Word of one lesson, once the user has changed it, is the user's file."""
from pathlib import Path

from docx import Document
import pytest

from mynotes import batch_documents, notes_run, publication
from test_autonomous_organization import IntegratedWriter, prepared
from test_publication import fake_render


@pytest.fixture
def lessons(tmp_path, monkeypatch):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    ws = prepared(tmp_path); writer = IntegratedWriter(lambda value, _: value)
    def run(**options):
        result = notes_run.run_notes(ws, 'OPS', provider_adapter=writer, **options)
        assert result['status'] in {'COMPLETED', 'COMPLETED_WITH_WARNINGS'}, result.get('problem')
        return result
    first = run(lesson_numbers=[1, 2], provider='codex')
    return run, first, writer


def words(result):
    return {row['lecture_id']: Path(row['path']) for row in result['delivery']['files'] if row['kind'] == 'standalone'}


def edit(path, text='My own remark'):
    document = Document(path); document.add_paragraph(text); document.save(path)
    return path.read_bytes()


def test_a_changed_lesson_word_stays_the_delivered_one_at_every_resume(lessons):
    run, first, writer = lessons
    mine = words(first)['OPS-L01']
    for text in ('First remark', 'Second remark'):
        saved = edit(mine, text)
        again = run(resume=first['batch_id'])
        assert words(again) == words(first)
        assert mine.read_bytes() == saved
    assert len(writer.calls) == 1


def test_only_a_missing_or_broken_lesson_word_is_built_again(lessons):
    run, first, writer = lessons
    mine, other = words(first)['OPS-L01'], words(first)['OPS-L02']
    saved = edit(mine)
    for damage in (Path.unlink, lambda path: path.write_bytes(b'')):
        damage(other)
        again = run(resume=first['batch_id'])
        assert words(again)['OPS-L01'] == mine and mine.read_bytes() == saved
        other = words(again)['OPS-L02']
        assert 'OPS-L02' in '\n'.join(p.text for p in Document(other).paragraphs)
    assert len(writer.calls) == 1


@pytest.mark.parametrize('cause', ['new look', 'new notes'])
def test_a_new_lesson_word_says_where_the_changed_one_is(lessons, monkeypatch, cause):
    run, first, _ = lessons
    mine = words(first)['OPS-L01']; saved = edit(mine)
    if cause == 'new look':
        current = publication.word_renderer_hash() + '-update'
        monkeypatch.setattr(publication, 'word_renderer_hash', lambda: current)
        monkeypatch.setattr(batch_documents, 'word_renderer_hash', lambda: current)
        again = run(resume=first['batch_id'])
    else:
        again = run(lesson_numbers=[1, 2], provider='codex', regenerate=True)
    assert words(again)['OPS-L01'] != mine and mine.read_bytes() == saved
    notices = [row for row in again['warnings'] if row['code'] == 'edited_word_kept']
    assert [row['lecture_id'] for row in notices] == ['OPS-L01'] and str(mine) in notices[0]['reason']
