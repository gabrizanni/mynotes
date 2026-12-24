"""What happens around a paid answer must not waste it, and what can be known before is checked before."""
import json
import os
from pathlib import Path

from docx import Document
import pytest

from mynotes import batch_documents, course_update, notes_run, publication
from test_autonomous_organization import IntegratedWriter, prepared
from test_publication import fake_render


@pytest.fixture
def lessons(tmp_path, monkeypatch):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    ws = prepared(tmp_path)
    def run(writer=None, **options):
        run.writer = writer or IntegratedWriter()
        return notes_run.run_notes(ws, 'OPS', provider_adapter=run.writer, **options)
    run.workspace = ws
    return run


def done(result):
    assert result['status'] in {'COMPLETED', 'COMPLETED_WITH_WARNINGS'}, result.get('problem')
    return result


def text(path):
    return '\n'.join(p.text for p in Document(path).paragraphs)


def rewrite(value, _request):
    for lesson in value['lessons']:
        for block in lesson['notes']['blocks']:
            if block['kind'] == 'paragraph':
                block['text'] = 'A second draft. ' + block['text']


def test_a_missing_course_word_is_found_before_paying(lessons):
    first = done(lessons(lesson_numbers=[1], provider='codex'))
    Path(first['publication']['output']).unlink()
    result = lessons(lesson_numbers=[2], provider='codex')
    assert not lessons.writer.calls and 'missing' in result['problem']['message']


def test_an_interrupted_update_is_put_right_by_the_next_run(lessons, monkeypatch):
    first = done(lessons(lesson_numbers=[1, 2], provider='codex'))
    target = Path(first['publication']['output'])
    class Killed(BaseException): pass
    real = publication._journal; steps = []
    def journal(workspace, transaction):
        real(workspace, transaction); steps.append(1)
        if target.read_bytes() != before: raise Killed
    before = target.read_bytes()
    with monkeypatch.context() as patch:
        patch.setattr(publication, '_journal', journal)
        with pytest.raises(Killed):
            lessons(IntegratedWriter(rewrite), lesson_numbers=[1, 2], provider='codex', regenerate=True)
    batch_id = max((lessons.workspace.runs_dir / '_batches').glob('*/notes-run.json'), key=lambda p: p.stat().st_mtime).parent.name
    again = done(lessons(resume=batch_id))
    assert not lessons.writer.calls
    assert 'personal_edits_kept' not in {row['code'] for row in again['warnings']}
    assert text(target).count('A second draft.') >= 2


def test_the_notice_about_personal_edits_goes_away_once_the_lesson_is_updated(lessons):
    first = done(lessons(lesson_numbers=[1], provider='codex'))
    target = Path(first['publication']['output'])
    document = Document(target); clean = target.read_bytes()
    paragraph = next(p for p in document.paragraphs if 'source slide' in p.text)
    paragraph.add_run(' My own words.'); document.save(target)
    second = lessons(IntegratedWriter(rewrite), lesson_numbers=[1], provider='codex', regenerate=True)
    if 'personal_edits_kept' not in {row['code'] for row in second['warnings']}:
        pytest.skip('merged without a conflict')
    target.write_bytes(clean)
    third = done(lessons(resume=second['batch_id']))
    assert 'personal_edits_kept' not in {row['code'] for row in third['warnings']}


def test_asking_again_after_a_new_version_does_not_fail(lessons):
    done(lessons(lesson_numbers=[1, 2], provider='codex'))
    done(lessons(IntegratedWriter(rewrite), lesson_numbers=[1, 2], provider='codex', regenerate=True))
    again = done(lessons(lesson_numbers=[1, 2], provider='codex'))
    assert not lessons.writer.calls
    assert 'A second draft.' in text(again['publication']['output'])


def test_the_same_paragraph_written_many_times_appears_once(lessons):
    def repeat(value, _request):
        blocks = value['lessons'][0]['notes']['blocks']
        index = next(i for i, block in enumerate(blocks) if block['kind'] == 'paragraph')
        blocks[index:index] = [dict(blocks[index]) for _ in range(3)]
        repeat.text = blocks[index]['text']
    result = done(lessons(IntegratedWriter(repeat), lesson_numbers=[1], provider='codex'))
    assert text(result['delivery']['files'][0]['path']).count(repeat.text) == 1

