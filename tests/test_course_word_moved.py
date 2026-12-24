"""The student moves, renames or copies the course folder and connects it again: the course finds its Word there."""
import shutil
from pathlib import Path

from docx import Document
import pytest

from mynotes import publication
from mynotes.configuration import ConfigurationError
from mynotes.course_links import link_course_folder
from mynotes.course_restore import restore_course_word
from mynotes.lesson_registry import listing
from test_broken_machine import inside
from test_restore_course_word import word
from test_stops_and_resumes import DONE, desk, pytestmark  # noqa: F401  (a fixture)


@pytest.fixture
def uni(desk, tmp_path):
    """OPS in its folder, with a notebook, a folder for the Word, lesson 1 written and a remark of the student."""
    root = tmp_path / 'Corsi' / 'Operations'
    (root / 'Handouts').mkdir(parents=True); (root / 'Appunti').mkdir()
    Document().save(root / 'Appunti' / 'Miei appunti.docx')
    settings = desk.ws.configuration_store().load()
    settings['courses'][0]['folders']['handout'] = str(root / 'Handouts')
    settings['courses'][0]['files'] = {}
    desk.ws.configuration_store().save(settings)
    link_course_folder(desk.ws, 'OPS', root)
    desk.notes([1])
    document = Document(word(desk)); document.paragraphs[0].insert_paragraph_before('My own remark.'); document.save(word(desk))
    desk.root = root
    return desk


def rename(root): return root.rename(root.with_name('Operations 2026'))
def other_disk(root): return Path(shutil.move(root, root.parents[1] / 'Disco'))


def renamed_word(root):
    moved = rename(root)
    path, = (moved / 'Handouts').glob('*.docx')
    path.rename(moved / 'Dispensa.docx')
    return moved


# how the folder changes, whether the student had written in the Word meanwhile
MOVES = [(rename, True), (other_disk, True), (renamed_word, False)]


@pytest.mark.parametrize('move,edited', MOVES, ids=[row[0].__name__ for row in MOVES])
def test_the_word_is_found_in_the_folder_chosen_again(uni, move, edited):
    if not edited:
        uni.notes([1], regenerate=True)
    paid = uni.calls()
    new = move(uni.root)
    stopped = uni.notes([2])
    assert stopped['stop']['code'] == 'course_word_missing'
    said = link_course_folder(uni.ws, 'OPS', new, dry_run=True)
    done = link_course_folder(uni.ws, 'OPS', new)
    assert (said['status'], done['status']) == ('READY', 'LINKED')
    assert said['course_word'] == done['course_word'] and said['note_files'] == done['note_files']
    found = done['course_word']
    assert (found['status'], found['edited_since']) == ('RELINKED', edited) and found['path'] == str(word(uni)) and word(uni).is_relative_to(new)
    assert done['note_files']['personal_notes'] == str(new / 'Appunti/Miei appunti.docx') and not done['notebook_created']
    assert uni.notes(resume=stopped['batch_id'])['status'] in DONE and uni.calls() == paid + 1
    assert set(inside(uni)) == {'OPS-L01', 'OPS-L02', 'My own remark'}
    assert publication.undo_last_update(uni.ws, 'OPS')['output'] == str(word(uni)) and 'OPS-L02' not in inside(uni)
    uni.notes([1], regenerate=True)
    assert 'My own remark' in inside(uni) and not uni.root.exists()


def test_undo_works_at_once_in_the_new_place(uni):
    uni.notes([2])
    link_course_folder(uni.ws, 'OPS', rename(uni.root))
    assert publication.undo_last_update(uni.ws, 'OPS')['status'] == 'UNDONE' and set(inside(uni)) == {'OPS-L01', 'My own remark'}
    assert not uni.root.exists()


def test_an_earlier_version_goes_back_in_the_new_place(uni):
    uni.notes([2])
    link_course_folder(uni.ws, 'OPS', rename(uni.root))
    first = min(publication.publication_history(uni.ws, 'OPS'), key=lambda row: row['created_at'])
    assert publication.restore_backup(uni.ws, first['backup_id'])['output'] == str(word(uni))
    assert 'OPS-L02' not in inside(uni) and not uni.root.exists()


def test_a_copied_folder_never_takes_the_place_of_the_word_in_use(uni):
    first, copy = word(uni), uni.root.with_name('Copia')
    shutil.copytree(uni.root, copy)
    said = link_course_folder(uni.ws, 'OPS', copy, dry_run=True)['course_word']
    assert said['status'] == 'IN_USE' and said['path'] == str(first) and said['also_here'] == [str(copy / 'Handouts' / first.name)]
    link_course_folder(uni.ws, 'OPS', copy)
    assert word(uni) == first
    chosen = link_course_folder(uni.ws, 'OPS', copy, handout_file=copy / 'Handouts' / first.name)
    assert chosen['course_word']['status'] == 'RELINKED' and word(uni) != first
    assert uni.notes([2])['status'] in DONE and set(inside(uni)) == {'OPS-L01', 'OPS-L02', 'My own remark'}
    assert 'OPS-L02' not in '\n'.join(p.text for p in Document(first).paragraphs)


def test_two_copies_and_no_original_are_a_question(uni):
    uni.notes([1], regenerate=True)
    new = rename(uni.root); path = new / 'Handouts' / word(uni).name
    shutil.copy(path, new / path.name)
    asked = link_course_folder(uni.ws, 'OPS', new)
    assert asked['status'] == 'NEEDS_SELECTION' and sorted(asked['ambiguities']['handout_file']) == sorted([str(path), str(new / path.name)])
    assert link_course_folder(uni.ws, 'OPS', new, handout_file=path)['course_word']['path'] == str(path) == str(word(uni))


def test_the_folder_of_another_course_is_refused_by_name(uni):
    settings = uni.ws.configuration_store().load()
    law = uni.root.with_name('Law'); law.mkdir()
    settings['courses'].append({**settings['courses'][0], 'code': 'LAW', 'name': 'Diritto', 'files': {},
                                'folders': {**settings['courses'][0]['folders'], 'materials': str(law), 'handout': '', 'personal_notes': ''}})
    uni.ws.configuration_store().save(settings)
    with pytest.raises(ConfigurationError, match='«Diritto»'):
        link_course_folder(uni.ws, 'OPS', law)
    moved = rename(uni.root)  # Not the folder OPS had, but its Word is in it.
    with pytest.raises(ConfigurationError, match='«Operations»'):
        link_course_folder(uni.ws, 'LAW', moved)


def test_a_word_that_is_not_there_is_said_and_restored_in_the_new_folder(uni):
    word(uni).unlink()
    new = rename(uni.root)
    linked = link_course_folder(uni.ws, 'OPS', new)
    assert linked['course_word']['status'] == 'MISSING' and 'ripristinarlo' in linked['course_word']['message']
    assert any(row['can_restore_word'] for row in listing(uni.ws))
    restored = restore_course_word(uni.ws, 'OPS')
    assert restored['status'] == 'RESTORED' and Path(restored['output']).parent == new / 'Handouts' and not uni.root.exists()


def test_the_folder_of_the_word_is_never_the_notebook(uni):
    settings = uni.ws.configuration_store().load()
    shutil.rmtree(uni.root / 'Appunti')
    settings['courses'][0]['files'] = {**settings['courses'][0]['files'], 'personal_notes': ''}
    uni.ws.configuration_store().save(settings)
    shutil.copy(word(uni), uni.root / 'Handouts' / 'OPS-L01 da stampare.docx')
    linked = link_course_folder(uni.ws, 'OPS', uni.root)
    assert linked['note_files']['personal_notes'] == str(uni.root / 'Appunti personali.docx')
