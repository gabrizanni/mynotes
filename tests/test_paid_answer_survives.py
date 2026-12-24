"""What happens around a paid answer must not waste it, and what can be known before is checked before."""
from dataclasses import asdict, replace
import json
from pathlib import Path
from uuid import uuid4

from docx import Document
import pytest

from mynotes import batch_documents, course_update, notes_run, publication
from mynotes.utils import file_sha256
from test_autonomous_organization import IntegratedWriter, prepared
from test_publication import fake_render


class Writer(IntegratedWriter):
    """Keeps its answer on disk as the real adapters do."""
    def generate(self, request):
        response = super().generate(request)
        path = request.run_dir / 'provider-attempts' / f'writing-{uuid4().hex[:12]}.json'
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({'attempt_id': uuid4().hex, 'requested': asdict(request.requested), 'phase': 'writing', 'returncode': 0,
            'stdout': json.dumps({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': json.dumps(response.notes)}})}))
        return replace(response, attempt_path=str(path))


@pytest.fixture
def lessons(tmp_path, monkeypatch):
    monkeypatch.setattr(publication, '_render_and_validate', fake_render)
    monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
    ws = prepared(tmp_path)
    def run(writer=None, **options):
        run.writer = writer or Writer()
        return notes_run.run_notes(ws, 'OPS', provider_adapter=run.writer, **options)
    run.workspace = ws
    return run


def give_slides(ws):
    """The second lesson goes on with the slides of the first."""
    first, second = (ws.runs_dir / f'OPS-L0{n}/source_pack.json' for n in (1, 2))
    pack, other = json.loads(first.read_text()), json.loads(second.read_text())
    second.write_text(json.dumps({**other, 'sources': pack['sources'], 'visuals': pack['visuals'],
        'evidence': [row for row in pack['evidence'] if row['id'].startswith('S')] + other['evidence']}))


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


def test_a_missing_course_word_still_gives_the_lesson_its_own(lessons):
    first = done(lessons(lesson_numbers=[1], provider='codex'))
    target = Path(first['publication']['output']); saved = target.read_bytes()
    target.unlink()
    second = lessons(Writer(rewrite), lesson_numbers=[1], provider='codex', regenerate=True)
    assert second['status'] == 'COURSE_WORD_MISSING' and not target.exists()
    assert 'course_word_missing' in {row['code'] for row in second['warnings']}
    assert all(Path(row['path']).is_file() for row in second['delivery']['files'])
    target.write_bytes(saved)
    third = done(lessons(resume=second['batch_id']))
    assert not lessons.writer.calls and target.read_bytes() != saved
    assert 'course_word_missing' not in {row['code'] for row in third['warnings']}


def stopped(lessons, monkeypatch, **options):
    """A job that stopped right after the answer arrived, before accepting it."""
    from mynotes import batch
    def crash(*_args, **_kwargs): raise RuntimeError('stopped')
    with monkeypatch.context() as patch:
        patch.setattr(batch, '_validate_group', crash)
        result = lessons(provider='codex', **options)
    assert len(lessons.writer.calls) == 1 and result['status'] not in {'COMPLETED', 'COMPLETED_WITH_WARNINGS'}
    return result['batch_id']


def reword(ws, lecture, prefix):
    """The sources of a lesson with other text under the ids that start with `prefix`."""
    path = ws.runs_dir / lecture / 'source_pack.json'
    pack = json.loads(path.read_text())
    for row in pack['evidence']:
        if row['id'].startswith(prefix):
            row['content' if 'content' in row else 'text'] = 'Different words, said on another day.'
    path.write_text(json.dumps(pack))


def test_a_paid_answer_is_used_when_only_the_earlier_lessons_changed(lessons, monkeypatch):
    give_slides(lessons.workspace)
    batch_id = stopped(lessons, monkeypatch, lesson_numbers=[2])
    done(lessons(lesson_numbers=[1], provider='codex'))  # Now there is an earlier lesson to continue from.
    result = done(lessons(resume=batch_id))
    assert not lessons.writer.calls
    assert 'source_changed' not in {row['code'] for row in result['warnings']}


def test_a_paid_answer_is_read_with_the_sources_it_was_written_from(lessons, monkeypatch):
    batch_id = stopped(lessons, monkeypatch, lesson_numbers=[1])
    reword(lessons.workspace, 'OPS-L01', 'T')
    result = done(lessons(resume=batch_id))
    assert not lessons.writer.calls
    assert 'source_changed' in {row['code'] for row in result['warnings']}


def test_a_deck_with_the_students_marks_is_still_the_same_deck(lessons, monkeypatch):
    batch_id = stopped(lessons, monkeypatch, lesson_numbers=[1])
    path = lessons.workspace.runs_dir / 'OPS-L01/source_pack.json'
    pack = json.loads(path.read_text()); deck = Path(pack['sources'][0]['path'])
    deck.write_bytes(deck.read_bytes() + b'\n% circled by the student\n')
    pack['sources'][0]['sha256'] = file_sha256(deck)
    path.write_text(json.dumps(pack))
    result = done(lessons(resume=batch_id))
    assert not lessons.writer.calls and 'source_changed' not in {row['code'] for row in result['warnings']}
    cited = {i for block in json.loads((lessons.workspace.runs_dir / 'OPS-L01/lecture_notes.candidate.json').read_text())['notes']['blocks']
             for i in block.get('evidence_ids', [])}
    assert any(i.startswith('S') for i in cited)


@pytest.mark.parametrize('case,used,changed', [('notes added', True, False), ('another deck', True, True), ('another recording', False, True)])
def test_an_answer_saved_before_marks_existed_is_judged_by_its_files(lessons, monkeypatch, tmp_path, case, used, changed):
    ws = lessons.workspace; path = ws.runs_dir / 'OPS-L01/source_pack.json'
    def source(name, role, text):
        file = tmp_path / name; file.write_text(text)
        return {'path': str(file), 'sha256': file_sha256(file), 'role': role}
    pack = json.loads(path.read_text())
    pack['sources'].append(source('lesson.txt', 'imported_transcript', 'What the professor said.'))
    path.write_text(json.dumps(pack))
    batch_id = stopped(lessons, monkeypatch, lesson_numbers=[1])
    for marks in (ws.runs_dir / '_batches' / batch_id).glob('generation-checkpoints/*/evidence-marks.json'): marks.unlink()
    if case == 'notes added':
        pack['sources'].append(source('mine.txt', 'personal_notes', 'My notes.'))
    if case != 'notes added':
        deck = Path(pack['sources'][0]['path']); deck.write_bytes(deck.read_bytes() + b'\n% another version\n')
        pack['sources'][0]['sha256'] = file_sha256(deck)
    if case == 'another recording':
        pack['sources'][-1] = source('other.txt', 'imported_transcript', 'Another day.')
    path.write_text(json.dumps(pack))
    result = lessons(resume=batch_id)
    assert not lessons.writer.calls
    if not used:
        assert '--regenerate' in result['problem']['next_action']
    else:
        assert ('source_changed' in {row['code'] for row in done(result)['warnings']}) == changed


def test_an_answer_that_no_longer_matches_any_source_is_not_paid_for_twice(lessons, monkeypatch):
    batch_id = stopped(lessons, monkeypatch, lesson_numbers=[1])
    reword(lessons.workspace, 'OPS-L01', '')
    result = lessons(resume=batch_id)
    assert not lessons.writer.calls and '--regenerate' in result['problem']['next_action']


def test_recordings_moved_between_lessons_are_noticed_before_paying(lessons, monkeypatch):
    from mynotes import lesson_registry, sourcepack
    from mynotes.notes_sources import prepare
    monkeypatch.setattr(lesson_registry, 'source_revision', lambda *_: 'moved')
    prepared_again = []
    monkeypatch.setattr(sourcepack, 'build_source_pack', lambda _ws, lecture, **_: prepared_again.append(lecture))
    pending, _ = prepare(lessons.workspace, ['OPS-L01'])
    assert prepared_again == ['OPS-L01'] or [row['reason'] for row in pending] == ['MISSING_TRANSCRIPT']


def test_a_job_killed_while_the_model_was_writing_is_not_paid_twice_by_itself(lessons, monkeypatch):
    class Killed(BaseException): pass
    def killed(*_args, **_kwargs): raise Killed
    from mynotes import batch
    with monkeypatch.context() as patch:
        patch.setattr(batch, 'invoke_provider', killed)
        with pytest.raises(Killed): lessons(lesson_numbers=[1], provider='codex')
    batch_id = next((lessons.workspace.runs_dir / '_batches').glob('*/notes-run.json')).parent.name
    result = lessons(resume=batch_id)
    assert not lessons.writer.calls and '--regenerate' in result['problem']['next_action']
    done(lessons(lesson_numbers=[1], provider='codex', regenerate=True))


def test_slides_that_were_moved_do_not_stop_a_new_lesson(lessons):
    from mynotes.notes_sources import prepare
    ws = lessons.workspace
    pack = json.loads((ws.runs_dir / 'OPS-L01/source_pack.json').read_text())
    moved = [Path(row['path']) for row in pack['sources'] if row.get('role') != 'recording']
    assert moved
    for path in moved: path.unlink(missing_ok=True)
    assert prepare(ws, ['OPS-L01'])[0] == []
    result = done(lessons(lesson_numbers=[1], provider='codex'))
    assert 'source_missing' in {row['code'] for row in result['warnings']}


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
    assert text(result['delivery']['files'][0]['path']).count(repeat.text.replace('slide S001', 'slide 1')) == 1

