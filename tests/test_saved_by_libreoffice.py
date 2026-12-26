"""The course Word opened and saved by the real LibreOffice, then written again. Set MYNOTES_TEST_SOFFICE to its executable."""
import os
from pathlib import Path
import shutil
import subprocess

import pytest
from docx import Document

from mynotes import course_update
from test_a_semester_in_the_word import bold_word, dressed, own, remark, semester, spaced, standing, the_one, wider, with_a_table, yellow_word  # noqa: F401

OFFICE = os.environ.get('MYNOTES_TEST_SOFFICE')
pytestmark = pytest.mark.skipif(not OFFICE, reason='Set MYNOTES_TEST_SOFFICE to the LibreOffice executable')


@pytest.fixture(params=['docx', 'odt'])
def save(request, tmp_path):
    def convert(source, kind):
        folder = tmp_path / f'saved-{kind}'
        subprocess.run([OFFICE, f'-env:UserInstallation={(tmp_path / "profile").as_uri()}', '--headless', '--norestore', '--convert-to', kind,
                        '--outdir', str(folder), str(source)], capture_output=True, timeout=180, check=True)
        return folder / f'{Path(source).stem}.{kind}'
    def save(semester):
        source = convert(semester.word, 'odt') if request.param == 'odt' else semester.word
        shutil.copyfile(convert(source, 'docx'), semester.word)
    return save


def test_only_saved_it_is_no_edit_and_receives_the_new_version(semester, save):
    with_a_table(semester); save(semester)
    for number in (1, 2, 3):
        assert not course_update.holds_edits(semester.workspace, semester.code, semester.id(number), semester.word)
    for number in (1, 3):
        done = semester.again(number)
        assert done.code == 0 and not {'look_lost', 'personal_edits_kept'} & done.points, done.message
        assert any('versione 2' in line for line in semester.lines(number))


@pytest.mark.parametrize('change', [spaced, yellow_word, bold_word])
def test_a_look_given_there_stays(semester, save, change):
    semester.edit(lambda document: change(the_one(document, 1, 'La versione'))); save(semester)
    seen = lambda item: (standing(item)[:2], [row[2:4] for row in dressed(item)])
    before = seen(the_one(Document(semester.word), 1, 'La versione'))
    done = semester.again(1)
    item = the_one(Document(semester.word), 1, 'La versione 2')
    assert done.code == 0 and seen(item) == before


def test_a_note_and_wider_columns_stay(semester, save):
    with_a_table(semester)
    semester.edit(remark()); semester.edit(lambda document: wider(own(document, 3)[1][0])); save(semester)
    widths = lambda: [column.width for column in own(Document(semester.word), 3)[1][0].columns]
    before = widths()
    for number in (1, 3): assert semester.again(number).code == 0
    assert 'MIA NOTA' in '\n'.join(semester.lines(1)) and any('versione 2' in line for line in semester.lines(1))
    assert widths() == before and own(Document(semester.word), 3)[1][0].cell(2, 1).text == '264'
