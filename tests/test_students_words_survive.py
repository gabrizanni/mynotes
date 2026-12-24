"""What the student added to the Word is still there, whatever happened to MyNotes meanwhile and whatever is written next.

MyNotes treats as its own only the text it can prove it wrote.
"""
import io
import os
import shutil

from docx import Document
from docx.text.paragraph import Paragraph
from PIL import Image
import pytest

from mynotes import publication
from mynotes.course_restore import restore_course_word
from mynotes.lesson_registry import listing
from mynotes.notes_run import run_notes
from mynotes.workspace import Workspace
from test_restore_course_word import word
from test_stops_and_resumes import DONE, desk, pytestmark  # noqa: F401  (a fixture)


def section(document, lecture='OPS-L01'):
    first, last = publication._boundaries(document, lecture)
    nodes = list(document._body._element)[first:last + 1]
    return [Paragraph(node, document._body) for node in nodes if node.tag.endswith('}p')]


def generated(document):
    return next(paragraph for paragraph in section(document) if 'settles its orders' in paragraph.text)


def a_line(document): generated(document).insert_paragraph_before('MY REMARK')
def between_lessons(document): section(document, 'OPS-L02')[0].insert_paragraph_before('MY REMARK')


def corrected_text(document):
    paragraph = generated(document)
    paragraph.runs[0].text = paragraph.text.replace('step by step', 'step by MY REMARK step')
    for run in paragraph.runs[1:]:
        run.text = ''


def a_table(document):
    grid = document.add_table(1, 1)
    grid.cell(0, 0).text = 'MY REMARK'
    generated(document)._p.addprevious(grid._tbl)


def a_picture(document):
    picture = io.BytesIO(); Image.new('RGB', (9, 9), 'red').save(picture, 'PNG'); picture.seek(0)
    generated(document).insert_paragraph_before().add_run().add_picture(picture)


EDITS = [a_line, between_lessons, corrected_text, a_table, a_picture]


def there(desk, edit):
    document = Document(word(desk))
    if edit is a_picture:
        return any('image' in rel.reltype and rel.rId in document._body._element.xml and Image.open(io.BytesIO(rel.target_part.blob)).size == (9, 9)
                   for rel in document.part.rels.values())
    return 'MY REMARK' in ''.join(document._body._element.itertext())


def nothing(desk): pass


def new_computer(desk):
    """The workspace is made again; the materials are prepared again and the old Word is where it was."""
    for folder in ('state', 'archives', 'runs/_batches', 'runs/_course_updates'):
        shutil.rmtree(desk.ws.root / folder)
    for path in desk.ws.runs_dir.glob('OPS-L*/lecture_notes.candidate.json'):
        path.unlink()
    desk.ws.initialize()


def index_lost(desk): shutil.rmtree(desk.ws.state_dir / 'published-baselines')
def journals_lost(desk): index_lost(desk); shutil.rmtree(desk.ws.state_dir / 'publication-transactions')


def word_restored(desk):
    desk.notes([2], regenerate=True)  # The remark is in the copy that MyNotes keeps.
    word(desk).unlink()
    assert restore_course_word(desk.ws, 'OPS')['status'] == 'RESTORED'


def undone(desk): desk.notes([2], regenerate=True); publication.undo_last_update(desk.ws, 'OPS')


def older_version_restored(desk):
    desk.notes([2], regenerate=True); desk.notes([1], regenerate=True)
    copy = publication.publication_history(desk.ws, 'OPS')
    publication.restore_backup(desk.ws, sorted(copy, key=lambda row: row['created_at'])[-1]['backup_id'])


def workspace_moved(desk):
    desk.ws = Workspace(shutil.move(desk.ws.root, desk.ws.root.with_name('moved')))


# Every combination takes minutes: `MYNOTES_EVERY_CASE=1` runs them all, the ordinary suite one of each kind.
ALL = bool(os.environ.get('MYNOTES_EVERY_CASE'))
BEFORE = [nothing, new_computer, workspace_moved, index_lost, journals_lost, word_restored, undone, older_version_restored]
ORDERS = [[[1]], [[2], [1]], [[1], [2], [1]], [[1, 2]], [[2], [1, 2]]] if ALL else [[[2], [1]]]
CASES = [(edit, happened, first) for happened in BEFORE for edit in EDITS for first in ([1, 2], [1])
         if (edit is not between_lessons or first == [1, 2])
         and (ALL or (edit, first) in ([(a_line, [1])] if happened in (undone, older_version_restored) else [(a_line, [1]), (corrected_text, [1, 2])])
              or happened is new_computer and first == [1, 2])]


@pytest.mark.parametrize('edit,happened,first', CASES, ids=lambda v: getattr(v, '__name__', None) or f'{len(v)} there')
def test_what_the_student_added_is_still_there(desk, tmp_path, edit, happened, first):
    settings = desk.ws.configuration_store().load()
    settings['courses'][0]['files'] = {'handout': str(tmp_path / 'course' / 'Notes.docx')}
    desk.ws.configuration_store().save(settings)
    desk.notes(first)
    document = Document(word(desk)); edit(document); document.save(word(desk))
    happened(desk)
    assert there(desk, edit)
    kept = tmp_path / 'kept'; shutil.copytree(desk.ws.root, kept / 'desk'); shutil.copytree(word(desk).parent, kept / 'course')
    lost = []
    for order in ORDERS:
        shutil.rmtree(desk.ws.root); shutil.copytree(kept / 'desk', desk.ws.root)
        shutil.rmtree(word(desk).parent); shutil.copytree(kept / 'course', word(desk).parent)
        for turn, lessons in enumerate(order):
            desk.notes(lessons, regenerate=True, instructions=f'Version {turn}.')
            if not there(desk, edit):
                lost.append((order, turn)); break
    assert not lost


def written(document, lecture='OPS-L01'):
    return ' '.join(paragraph.text for paragraph in section(document, lecture))


def test_a_lesson_found_in_an_old_word_is_said_before_and_after(desk):
    """A new computer, the old Word with a remark, lesson 2, then lesson 1."""
    desk.notes([1])
    document = Document(word(desk)); a_line(document); document.save(word(desk))
    new_computer(desk)
    row, = [row for row in listing(desk.ws) if row['course'] == 'OPS' and row['number'] == 1]
    assert row['in_course_word'] and row['course_word'] == str(word(desk)) and row['notes_updated_at'] is None
    assert desk.notes([2])['status'] in DONE and desk.calls() == 2
    before = word(desk).read_bytes()
    for how in ({}, {'regenerate': True}):
        plan = run_notes(desk.ws, 'OPS', [1], provider='agy', plan_only=True, **how)
        assert [(row['lecture_id'], row['code']) for row in plan['rewritten']] == [('OPS-L01', 'sources_unknown')]
        assert 'resta com’è' in plan['rewritten'][0]['reason']
    done = desk.notes([1])
    assert done['status'] == 'PERSONAL_CONTENT_CONFLICT' and word(desk).read_bytes() == before and desk.calls() == 3
    assert any(row['code'] == 'personal_edits_kept' and 'non può distinguere' in row['reason'] for row in done['warnings'])
    assert desk.notes([1])['status'] == 'PERSONAL_CONTENT_CONFLICT' and desk.calls() == 3  # Asked again: nothing to pay.
    # The way out: the student deletes the old lesson from the Word, and the new one goes there for free.
    document = Document(word(desk)); first, last = publication._boundaries(document, 'OPS-L01')
    for node in list(document._body._element)[first:last + 1]: node.getparent().remove(node)
    document.save(word(desk))
    assert desk.notes([1])['status'] in DONE and desk.calls() == 3
    assert 'settles its orders' in written(Document(word(desk)))


def test_two_lessons_together_when_only_one_can_be_replaced(desk):
    desk.notes([1])
    document = Document(word(desk)); a_line(document); document.save(word(desk))
    new_computer(desk)
    done = desk.notes([1, 2])
    assert done['status'] == 'PARTIALLY_PUBLISHED' and there(desk, a_line) and 'OPS-L02' in ''.join(Document(word(desk))._body._element.itertext())
    assert [row['lecture_id'] for row in done['warnings'] if row['code'] == 'personal_edits_kept'] == ['OPS-L01']
    paid = desk.calls()
    assert {row['code'] for row in desk.notes([1, 2])['warnings']} >= {'personal_edits_kept'} and desk.calls() == paid
    document = Document(word(desk)); first, last = publication._boundaries(document, 'OPS-L01')
    for node in list(document._body._element)[first:last + 1]: node.getparent().remove(node)
    document.save(word(desk))
    assert desk.notes([1])['status'] in DONE and desk.calls() == paid and 'settles its orders' in written(Document(word(desk)))


def test_the_command_that_replaces_a_whole_lesson_refuses_one_with_edits(desk):
    desk.notes([1])
    built = publication.build_word_candidate(desk.ws, 'OPS-L01')
    assert publication.publish_word_candidate(desk.ws, 'OPS-L01', publication.Path(built['candidate']))['status'] == 'PUBLISHED'
    document = Document(word(desk)); a_line(document); document.save(word(desk))
    before = word(desk).read_bytes()
    built = publication.build_word_candidate(desk.ws, 'OPS-L01')
    with pytest.raises(publication.PublicationError, match='modifiche tue'):
        publication.publish_word_candidate(desk.ws, 'OPS-L01', publication.Path(built['candidate']))
    assert word(desk).read_bytes() == before
