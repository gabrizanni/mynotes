"""What a student does to the course Word between two lessons, and what must still be there after the next update.

The notes come from a synthetic writer that changes one sentence each time; the Word, the merge, the copies and the undo are real.
"""
from collections import Counter
from copy import deepcopy
import errno
import sqlite3
import json
import os
import random
import subprocess
import sys
from pathlib import Path

from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Cm, Pt, RGBColor
from docx.text.run import Run
import pytest

from mynotes import course_update, providers, publication, workflow
from mynotes.course_update import _merge_text
from mynotes.providers import ProviderResponse
from mynotes.published_lessons import lessons_in, published_lessons
from student_helpers import Student, Writer


class Author(Writer):
    """Two sentences that never change around one that says which version it is."""

    def __init__(self):
        super().__init__()
        self.versions, self.topics = {}, {}

    def blocks(self, lecture, version):
        topic = self.topics.get(lecture, f'argomento {int(lecture[-2:])}')
        return [{'kind': 'overview', 'items': [f'Scorte: {topic}', 'Servizio', f'Costo {version}']},
                {'kind': 'heading', 'text': f'Le scorte: {topic}', 'level': 3},
                {'kind': 'paragraph', 'text': f'La scorta protegge dalla domanda incerta: {topic}.', 'evidence_ids': []},
                {'kind': 'paragraph', 'text': f'La versione {version} spiega il [[term:livello di servizio]]: {topic}.', 'evidence_ids': []},
                {'kind': 'recap', 'text': f'In breve, {topic}.'}]

    def run(self, command, request, environment, timeout, prompt):
        self.requests.append(request); rows = []
        for lecture in request.batch_context['lessons']:
            version = self.versions[lecture] = self.versions.get(lecture, 0) + 1
            rows.append({'lecture_id': lecture, 'notes': {'title': self.topics.get(lecture, f'Titolo {lecture[-2:]}'), 'blocks': self.blocks(lecture, version)}})
        return subprocess.CompletedProcess(command, 0, json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False, 'model': 'claude-sonnet-5',
            'usage': {}, 'structured_output': {'lessons': rows, 'slides_not_explained': []}}), '')


class Semester:
    def __init__(self, root, monkeypatch):
        self.student = Student(root, monkeypatch)
        self.writer = self.student.writer = Author()
        monkeypatch.setattr(providers, '_run_structured_worker', self.writer.run)
        self.code, self.word, self.seconds = self.student.course(), None, 10
        self.workspace = self.student.workspace

    def id(self, number): return f'{self.code}-L{number:02d}'

    def add(self, number, name=None):
        self.seconds += 1
        self.student.import_audio(self.student.audio(f'{name or number}.wav', self.seconds), self.code, number)
        done = self.student.process(self.code, number)
        self.word = done.word or self.word
        return done

    def again(self, *numbers): return self.student.notes(self.code, *numbers, regenerate=True)

    def undo(self): return self.student.call('notes.undo', course=self.code)

    def edit(self, change):
        document = Document(self.word); change(document); document.save(self.word)

    def lines(self, number=None):
        document = Document(self.word)
        nodes = list(document._body._element)
        if number:
            first, last = publication._boundaries(document, self.id(number)); nodes = nodes[first:last + 1]
        return [''.join(part.text or '' for part in node.iter(qn('w:t'), qn('w:delText'))) for node in nodes]


@pytest.fixture
def semester(tmp_path, monkeypatch):
    course = Semester(tmp_path, monkeypatch)
    course.add(1); course.add(2)
    return course


def paragraph(document, text): return next(item for item in document.paragraphs if text in item.text)


def remark(text='MIA NOTA', before='argomento 1.'):
    return lambda document: paragraph(document, before).insert_paragraph_before(text)


class LocalTexts:
    calls = 0

    def generate(self, request):
        self.calls += 1
        return ProviderResponse(notes={'title': 'Rifatta', 'summary': f'Testo rifatto {self.calls}.', 'bullets': ['uno'], 'table': []},
                                provider='claude', model='claude-sonnet-5', effort='medium', usage={})


@pytest.mark.parametrize('database', ['kept', 'lost'])
@pytest.mark.parametrize('command', ['redo', 'process'])
def test_the_commands_for_local_texts_keep_what_the_student_wrote(semester, monkeypatch, command, database):
    semester.edit(remark()); semester.add(3)
    if database == 'lost':
        semester.workspace.database_path.unlink()
    before = Path(semester.word).read_bytes()
    monkeypatch.setattr(workflow, 'invoke_provider', lambda request, adapter: LocalTexts().generate(request))
    done = semester.student.cli(command, semester.id(1), '--transcript', semester.student.text('uno.txt', 'TEXT1'))
    assert done.exit_code == 0, done.stderr
    said = json.loads(done.stdout)
    assert said['status'] == 'PERSONAL_CONTENT_CONFLICT' and Path(semester.word).read_bytes() == before
    assert any('Testo rifatto' in item.text for item in Document(said['candidate']).paragraphs)


def test_a_lesson_from_local_texts_is_undone_and_comes_back_free(semester, tmp_path):
    before, writer = Path(semester.word).read_bytes(), LocalTexts()
    source = semester.student.text('uno.txt', 'TEXT1')
    def ask(**options): return workflow.process(semester.workspace, semester.id(1), source, provider_adapter=writer, **options)
    assert ask()['status'] == 'PUBLISHED' and ask()['status'] == 'SKIPPED'
    after = semester.lines()
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == before
    assert ask()['status'] == 'PUBLISHED' and semester.lines() == after and writer.calls == 1
    semester.edit(remark('MIA NOTA', 'Lecture 2'))
    kept = Path(semester.word).read_bytes()
    assert ask(redo=True, accept_current_word=True)['status'] == 'PUBLISHED' and writer.calls == 2
    assert 'MIA NOTA' in semester.lines() and 'Testo rifatto 2.' in semester.lines(1)
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == kept


def test_notes_from_local_texts_leave_no_doubt_on_the_next_lesson(semester):
    source = semester.student.text('uno.txt', 'TEXT1')
    assert workflow.process(semester.workspace, semester.id(1), source, provider_adapter=LocalTexts())['status'] == 'PUBLISHED'
    done = semester.again(2)
    assert done.code == 0 and not [row for row in done.data['warnings'] if row['code'] == 'earlier_lesson_unread']


def renumber(semester, number, new, conflict=None):
    row = semester.student.lesson(semester.code, number)
    edit = {'action': 'update', 'id': row['id'], 'patch': {'number': new}, **({'conflict': conflict} if conflict else {})}
    token = semester.student.call('library.editLesson', edit={**edit, 'preview': True}).data['token']
    assert semester.student.call('library.editLesson', edit={**edit, 'token': token}).status == 'OK'


def confirm(semester, number):
    row = semester.student.lesson(semester.code, number)
    assert semester.student.call('library.editLesson', edit={'action': 'review-sources', 'id': row['id'], 'recording': row['recording_ids'][0]}).status == 'OK'


@pytest.mark.parametrize('before', ['renumbered', 'renamed by the app', 'renamed in the folder', 'taken away'])
def test_a_new_lesson_under_an_old_number_is_written_from_its_own_audio(tmp_path, monkeypatch, before):
    """The audio of the lesson that had this number carries it in its name, and was heard under it."""
    semester = Semester(tmp_path, monkeypatch); student = semester.student
    semester.add(1); semester.add(2, name=f'{semester.code}-2')
    row = student.lesson(semester.code, 2)
    if before == 'taken away':
        assert student.call('library.editLesson', edit={'action': 'hide', 'id': row['id']}).status == 'OK'
    else:
        edit = {'action': 'update', 'id': row['id'], 'patch': {'number': 3}}
        seen = student.call('library.editLesson', edit={**edit, 'preview': True}).data
        if before == 'renamed by the app': edit['rename_paths'] = [item['path'] for item in seen['renames']]
        assert student.call('library.editLesson', edit={**edit, 'token': seen['token']}).status == 'OK'
    if before == 'renamed in the folder':
        audio = Path(next(item['path'] for item in student.library()['recordings'] if item['lecture_id'] == semester.id(3)))
        audio.rename(audio.with_name('altro nome.wav'))
    asked = len(semester.writer.requests)
    done = semester.add(2, name='nuova')
    assert done.code == 0 and len(semester.writer.requests) == asked + 1
    pack = json.loads((semester.workspace.runs_dir / semester.id(2) / 'source_pack.json').read_text())
    assert [Path(source['path']).name.split('--')[0] for source in pack['sources']] == ['nuova']


@pytest.mark.parametrize('name', ['the old number', 'no number'])
def test_a_renumbered_lesson_is_heard_under_its_new_number_only(tmp_path, monkeypatch, name):
    """The number in the name of the file is the one of before: the lesson of the student counts."""
    semester = Semester(tmp_path, monkeypatch); student = semester.student
    semester.add(1)
    student.import_audio(student.audio(f'{semester.code}-2.wav' if name == 'the old number' else 'mercoledì.wav', 20), semester.code, 2)
    assert student.edit_lesson(student.lesson(semester.code, 2)['id'], number=3).status == 'OK'
    heard = student.voice.calls
    empty = student.process(semester.code, 2)
    assert empty.code == 2 and 'non ha un audio' in str(empty.data) and student.voice.calls == heard
    done = student.process(semester.code, 3)
    assert done.code == 0 and student.voice.calls == heard + 1
    semester.word = done.word
    assert any('argomento 3' in line for line in semester.lines(3))


@pytest.mark.parametrize('asked_before', [False, True], ids=['asked at once', 'after asking the empty number'])
@pytest.mark.parametrize('where', ['watched', 'linked to the course', 'through a link'])
def test_a_renumbered_file_put_in_the_folder_by_hand_is_heard_once(tmp_path, monkeypatch, where, asked_before):
    student = Student(tmp_path, monkeypatch); code = student.course()
    folder = used = tmp_path / 'Registrazioni'; folder.mkdir()
    if where == 'through a link':
        used = tmp_path / 'Nuvola'; used.symlink_to(folder)
    def configure(settings):
        settings['paths']['recording_dirs'].insert(0, str(used))
        if where == 'linked to the course':
            next(row for row in settings['courses'] if row['code'] == code)['folders']['recordings'] = str(folder)
        return settings
    student.workspace.configuration_store().update(configure)
    student.audio(f'{code}-2.wav', 20, folder)
    assert student.edit_lesson(student.lesson(code, 2)['id'], number=3).status == 'OK'
    if asked_before:
        assert student.process(code, 2).code == 2 and student.voice.calls == 0
    done = student.process(code, 3)
    assert done.code == 0 and student.voice.calls == 1, done.message


def as_written_by_050(semester):
    """The baselines and the journals did not say whose notes they were."""
    index = semester.workspace.state_dir / 'published-baselines' / f'{semester.code}.json'
    index.write_text(json.dumps({lecture: {key: row[key] for key in ('path', 'sha256')} for lecture, row in json.loads(index.read_text()).items()}))
    for path in semester.workspace.runs_dir.glob('_course_updates/*/*/*.validation.json'):
        saved = json.loads(path.read_text()); saved.pop('lessons', None); path.write_text(json.dumps(saved))


def at_the_end(semester, number, text):
    def change(document):
        _, last = publication._boundaries(document, semester.id(number))
        list(document._body._element)[last].addprevious(document.add_paragraph(text)._p)
    semester.edit(change)


@pytest.mark.parametrize('saved_by', ['this version', '0.5.0'])
@pytest.mark.parametrize('happened', ['a forgotten lesson', 'two swapped'])
def test_a_note_stays_with_its_lesson_when_the_numbers_change(semester, happened, saved_by):
    at_the_end(semester, 2, 'MIA NOTA sull’argomento 2')
    if saved_by == '0.5.0':
        as_written_by_050(semester)
    if happened == 'two swapped':
        renumber(semester, 1, 2, 'swap'); confirm(semester, 1); confirm(semester, 2)
        semester.writer.topics.update({semester.id(1): 'argomento 2', semester.id(2): 'argomento 1'})
        done = semester.again(2)
    else:
        renumber(semester, 2, 3); confirm(semester, 3)
        semester.writer.topics.update({semester.id(2): 'argomento nuovo', semester.id(3): 'argomento 2'})
        done = semester.add(2, 'la lezione dimenticata')
    assert done.status == 'PERSONAL_CONTENT_CONFLICT' and 'personal_edits_kept' in done.points
    assert 'può essere un’altra lezione' in str(done.data)
    section = semester.lines(2)
    assert 'MIA NOTA sull’argomento 2' in section and any(line.startswith('La scorta') and 'argomento 2' in line for line in section)


@pytest.mark.parametrize('saved_by', ['this version', '0.5.0'])
def test_a_section_without_edits_follows_the_numbers(semester, saved_by):
    if saved_by == '0.5.0':
        as_written_by_050(semester)
    renumber(semester, 1, 2, 'swap'); confirm(semester, 1); confirm(semester, 2)
    semester.writer.topics.update({semester.id(1): 'argomento 2', semester.id(2): 'argomento 1'})
    for number in (1, 2):
        assert semester.again(number).status.startswith('COMPLETED')
    assert any('argomento 2' in line for line in semester.lines(1)) and any('argomento 1' in line for line in semester.lines(2))


@pytest.mark.parametrize('saved_by', ['this version', '0.5.0'])
def test_a_lesson_that_kept_its_number_is_merged(semester, saved_by):
    semester.edit(remark())
    if saved_by == '0.5.0':
        as_written_by_050(semester)
    assert semester.again(1).status.startswith('COMPLETED')
    assert 'MIA NOTA' in semester.lines(1) and any('versione 2' in line for line in semester.lines(1))


def test_a_recording_assigned_by_hand_is_the_lesson_that_050_wrote(semester):
    """0.5.0 did not say whose notes they were, and « this recording is lesson 3 » is not a change of number."""
    student = semester.student
    recording = student.import_audio(student.audio('REC001.wav', 33))
    row = next(row for row in student.library()['lessons'] if recording in row['recording_ids'])
    assert student.edit_lesson(row['id'], course=semester.code, number=3).status == 'OK'
    student.process(semester.code, 3)
    at_the_end(semester, 3, 'MIA NOTA')
    as_written_by_050(semester)
    assert semester.again(3).status.startswith('COMPLETED')
    assert 'MIA NOTA' in semester.lines(3) and any('versione 2' in line for line in semester.lines(3))


def test_a_lesson_from_a_text_is_the_same_when_the_file_gets_another_name(semester):
    student = semester.student
    text = student.text(f'{semester.id(3)}.txt', 'Il docente parla delle scorte.', student.folder(semester.code, 'transcripts'))
    student.process(semester.code, 3)
    at_the_end(semester, 3, 'MIA NOTA')
    text.rename(text.with_name(f'{semester.id(3)} Rossi.txt')); student.library()
    assert semester.again(3).status.startswith('COMPLETED')
    assert 'MIA NOTA' in semester.lines(3) and any('versione 2' in line for line in semester.lines(3))


WAITING = 'w:id="901" w:author="Compagna" w:date="2026-01-01T00:00:00Z"'


def proposed(document, where):
    paragraph(document, where)._p.append(parse_xml(f'<w:ins {nsdecls("w")} {WAITING}><w:r><w:t xml:space="preserve"> PROPOSTA</w:t></w:r></w:ins>'))


def struck(document, where):
    paragraph(document, where)._p.append(parse_xml(f'<w:del {nsdecls("w")} {WAITING}><w:r><w:delText>TOLTO</w:delText></w:r></w:del>'))


def joined(document, where):
    paragraph(document, where)._p.get_or_add_pPr().append(parse_xml(f'<w:rPr {nsdecls("w")}><w:del {WAITING}/></w:rPr>'))


def restyled(document, where):
    paragraph(document, where).runs[0]._r.get_or_add_rPr().append(parse_xml(f'<w:rPrChange {nsdecls("w")} {WAITING}><w:rPr/></w:rPrChange>'))


@pytest.mark.parametrize('change', [proposed, struck, joined, restyled])
def test_a_tracked_change_waits_for_the_student(semester, change):
    semester.edit(lambda document: change(document, 'La versione 1 spiega'))
    before = Path(semester.word).read_bytes()
    done = semester.again(1)
    assert done.status == 'PERSONAL_CONTENT_CONFLICT' and 'personal_edits_kept' in done.points
    assert Path(semester.word).read_bytes() == before


@pytest.mark.parametrize('change', [proposed, struck, joined, restyled])
def test_a_tracked_change_beside_what_is_rewritten_is_still_open(semester, change):
    semester.edit(lambda document: change(document, 'argomento 1.'))
    assert semester.again(1).status.startswith('COMPLETED')
    assert any('versione 2' in line for line in semester.lines(1))
    assert WAITING.split()[0] in paragraph(Document(semester.word), 'argomento 1.')._p.xml


def test_a_word_that_nobody_removed_stays(semester):
    said = {1: 'La scorta protegge davvero sempre bene dalla domanda incerta.', 2: 'La scorta protegge sempre bene dalla domanda incerta.'}
    semester.writer.blocks = lambda lecture, version: [
        {'kind': 'heading', 'text': 'Le scorte', 'level': 3}, {'kind': 'paragraph', 'text': said[min(version, 2)], 'evidence_ids': []},
        {'kind': 'recap', 'text': 'In breve.'}]
    semester.add(3)
    def shorten(document):
        first, *others = paragraph(document, 'davvero').runs
        first.text = said[1].replace('davvero sempre bene ', '')
        for run in others: run.text = ''
    semester.edit(shorten)
    before = Path(semester.word).read_bytes()
    assert semester.again(3).status == 'PERSONAL_CONTENT_CONFLICT' and Path(semester.word).read_bytes() == before


@pytest.mark.parametrize('vocabulary', [12, 4])  # With few words the same one comes back in a sentence.
def test_a_merge_never_loses_what_both_sides_kept(vocabulary):
    merged = 0
    for seed in range(4000):
        chance = random.Random(seed)
        base = [f'w{number}' for number in (chance.sample(range(12), 8) if vocabulary == 12 else chance.choices(range(vocabulary), k=8))]
        def changed(name):
            row = list(base)
            for turn in range(chance.randint(1, 2)):
                start = chance.randrange(len(row) + 1); end = start + chance.choice([0, 1, 2, 3])
                row[start:end] = chance.choice([[], [name + str(turn)]])
            return row
        mine, new = changed('mine'), changed('new')
        text = _merge_text(*map(' '.join, (base, mine, new)))
        if text is None:
            continue
        merged += 1
        count, had, left, right = map(Counter, (text.split(), base, mine, new))
        for word in had | left | right:
            removed = max(0, had[word] - left[word]) + max(0, had[word] - right[word])
            assert count[word] >= (had[word] - removed if word in had else max(left[word], right[word])), (seed, word, base, mine, new, text)
    assert merged > 500


CHANGED = 'La versione 1 spiega'


def runs(document): return paragraph(document, CHANGED).runs


def a_term(document):
    runs(document)[0].style = 'Termine tecnico'


def small_capitals(document):
    runs(document)[0].font.small_caps = True


def a_bullet(document):
    number = document.styles['List Bullet'].element.pPr.numPr.numId.val
    paragraph(document, CHANGED)._p.get_or_add_pPr().append(parse_xml(f'<w:numPr {nsdecls("w")}><w:ilvl w:val="0"/><w:numId w:val="{number}"/></w:numPr>'))


def a_wide_page(document):
    section = deepcopy(document._body._element.sectPr)
    section.find(qn('w:pgSz')).set(qn('w:orient'), 'landscape')
    paragraph(document, CHANGED)._p.get_or_add_pPr().append(section)


def a_bookmark(document):
    place = paragraph(document, CHANGED)._p
    place.insert(1, parse_xml(f'<w:bookmarkStart {nsdecls("w")} w:id="77" w:name="punto_chiave"/>'))
    place.append(parse_xml(f'<w:bookmarkEnd {nsdecls("w")} w:id="77"/>'))


def a_cross_reference(document):
    a_bookmark(document)
    next(paragraph(document, CHANGED)._p.iter(qn('w:bookmarkStart'))).set(qn('w:name'), '_Ref123456')


def an_answer_in_a_comment(document):
    comment = next(row for row in document.comments if row.author == 'MyNotes' and f'w:id="{row.comment_id}"' in paragraph(document, CHANGED)._p.xml)
    comment.paragraphs[0].add_run(' MIA RISPOSTA')


@pytest.mark.parametrize('change', [a_term, small_capitals, a_bullet, a_wide_page, a_bookmark, a_cross_reference, an_answer_in_a_comment])
def test_an_edit_without_new_words_is_an_edit(semester, change):
    semester.edit(change)
    before = Path(semester.word).read_bytes()
    done = semester.again(1)
    assert done.status == 'PERSONAL_CONTENT_CONFLICT' and 'personal_edits_kept' in done.points
    assert Path(semester.word).read_bytes() == before


def saved_by_another_program(document):
    """What Word in Italian, or LibreOffice, writes by itself: other identifiers for styles and lists, marks for the index, defaults said aloud."""
    names = {row.get(qn('w:styleId')): f'Stile{index}' for index, row in enumerate(document.styles.element.iterchildren(qn('w:style')))}
    parts = [document._body._element, document.styles.element, document.part.numbering_part.element]
    for node in (node for part in parts for node in part.iter()):
        if node.tag == qn('w:style'):
            node.set(qn('w:styleId'), names[node.get(qn('w:styleId'))])
        elif node.tag in {qn('w:' + name) for name in ('pStyle', 'rStyle', 'basedOn', 'link', 'next', 'tblStyle')} and node.get(qn('w:val')) in names:
            node.set(qn('w:val'), names[node.get(qn('w:val'))])
        elif node.tag == qn('w:num') or node.tag == qn('w:numId') and node.get(qn('w:val')) != '0':
            key = qn('w:numId') if node.tag == qn('w:num') else qn('w:val')
            node.set(key, str(int(node.get(key)) + 300))
    for index, item in enumerate(document.paragraphs):
        for mark in item._p.iter(qn('w:pageBreakBefore')):
            mark.getparent().remove(mark); break
        if item.style.name.startswith('Heading'):
            item._p.append(parse_xml(f'<w:bookmarkStart {nsdecls("w")} w:id="{900 + index}" w:name="_Toc{index}"/>'))
            item._p.addnext(parse_xml(f'<w:bookmarkEnd {nsdecls("w")} w:id="{900 + index}"/>'))
        for run in item.runs:
            for name, value in (('smallCaps', '0'), ('vanish', 'false'), ('spacing', '0'), ('position', '0'), ('w', '100'), ('em', 'none')):
                if run._r.get_or_add_rPr().find(qn('w:' + name)) is None:
                    run._r.rPr.append(parse_xml(f'<w:{name} {nsdecls("w")} w:val="{value}"/>'))
        if 'MYNOTES ' not in item.text:  # LibreOffice says again what the style says, a hair away from it.
            before, after, line = the_space(item)
            for old in item._p.get_or_add_pPr().findall(qn('w:spacing')): item._p.pPr.remove(old)
            item._p.pPr.append(parse_xml(f'<w:spacing {nsdecls("w")} w:before="{before + 1}" w:beforeAutospacing="0" w:after="{max(0, after - 1)}" w:line="{line}" w:lineRule="auto"/>'))
            item._p.pPr.append(parse_xml(f'<w:contextualSpacing {nsdecls("w")} w:val="{int(item.style.name.startswith("MyNotes List"))}"/>'))
            item._p.pPr.append(parse_xml(f'<w:pBdr {nsdecls("w")}/>'))
    for name in ('_Int_aB3dE5', '_Hlt123', '_gjdgxs', '_heading=h.30j0zll'):  # Word's Editor, its links, Google Docs.
        paragraph(document, CHANGED)._p.append(parse_xml(f'<w:bookmarkStart {nsdecls("w")} w:id="{abs(hash(name)) % 9999}" w:name="{name}"/>'))
    document.styles.element.append(parse_xml(f'<w:style {nsdecls("w")} w:type="paragraph"/>'))
    for table in document.tables:
        for cell in (cell for row in table.rows for cell in row.cells):
            cell.paragraphs[0]._p.get_or_add_pPr().append(parse_xml(f'<w:jc {nsdecls("w")} w:val="left"/>'))
            cell._tc.get_or_add_tcPr().append(parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:fill="auto"/>'))
            cell._tc.tcPr.append(parse_xml(f'<w:vAlign {nsdecls("w")} w:val="top"/>'))
            if cell._tc is cell._tc.getparent().tc_lst[0]: cell._tc.getparent().get_or_add_trPr().append(parse_xml(f'<w:trHeight {nsdecls("w")} w:val="313" w:hRule="atLeast"/>'))
            cell._tc.tcPr.append(parse_xml(f'<w:tcBorders {nsdecls("w")}>' + ''.join(
                f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="000000"/>' for side in ('top', 'start', 'bottom', 'end')) + '</w:tcBorders>'))
        for index, column in enumerate(table._tbl.tblGrid):
            column.set(qn('w:w'), str(int(column.get(qn('w:w'))) + 7 * (-1) ** index))


def the_space(item):
    """(before, after, line) of a paragraph as its styles say, in twentieths of a point."""
    def said(name):
        direct = getattr(item.paragraph_format, name); style = item.style
        while direct is None and style is not None:
            direct, style = getattr(style.paragraph_format, name), style.base_style
        return direct
    default = item.part.document.styles.element.find(f'{qn("w:docDefaults")}/{qn("w:pPrDefault")}/{qn("w:pPr")}/{qn("w:spacing")}')
    before, after, line = said('space_before'), said('space_after'), said('line_spacing')
    return (int(before.pt * 20) if before is not None else int(default.get(qn('w:before'), 0)),
            int(after.pt * 20) if after is not None else int(default.get(qn('w:after'), 0)), round(line * 240) if line else int(default.get(qn('w:line'), 240)))


def with_a_table(semester):
    """Lesson 3 has a table with a new number each time, and one that stays."""
    text = semester.writer.blocks
    def blocks(lecture, version):
        table = lambda *rows: {'kind': 'table', 'headers': ['Livello', 'Scorta'], 'rows': [*map(list, rows)], 'evidence_ids': []}
        return [*text(lecture, version), table(('90%', '128'), ('95%', f'{version}64')), {'kind': 'paragraph', 'text': 'Tra due tabelle.', 'evidence_ids': []}, table(('Uguale', '7'))]
    semester.writer.blocks = blocks
    semester.add(3)


def test_a_word_only_opened_and_saved_receives_the_new_version(semester):
    with_a_table(semester)
    semester.edit(saved_by_another_program)
    for number in (1, 3):
        assert not course_update.holds_edits(semester.workspace, semester.code, semester.id(number), semester.word)
        done = semester.again(number)
        assert done.status.startswith('COMPLETED') and 'personal_edits_kept' not in done.points
        assert any('versione 2' in line for line in semester.lines(number))


def own(document, number):
    """The paragraphs and the tables of one lesson."""
    code = next(item.text for item in document.paragraphs if 'MYNOTES START' in item.text).split()[-1].rsplit('-L', 1)[0]
    first, last = publication._boundaries(document, f'{code}-L{number:02d}')
    nodes = list(document._body._element)[first:last + 1]
    return [item for item in document.paragraphs if item._p in nodes], [item for item in document.tables if item._tbl in nodes]


def the_one(document, number, *texts): return next(item for item in own(document, number)[0] if any(text in item.text for text in texts))


def spaced(item): item.paragraph_format.line_spacing, item.paragraph_format.space_after = 2.0, Pt(30)
def framed(item): item._p.get_or_add_pPr().insert_element_before(parse_xml(f'<w:pBdr {nsdecls("w")}><w:bottom w:val="single" w:sz="8" w:space="1" w:color="FF0000"/></w:pBdr>'), 'w:spacing')
def centred(item): item.alignment = 1
def larger(item):
    for run in item.runs: run.font.size = Pt(20)
def underlined(item):
    for run in item.runs: run.underline = True


def standing(item):
    """How it looks, without its words."""
    return (item.paragraph_format.line_spacing, item.paragraph_format.space_after, item.alignment, [(side.tag, *side.attrib.values()) for side in item._p.iterfind('.//' + qn('w:pBdr') + '/*')],
            {(run.font.size, run.underline) for run in item.runs if run.text})


@pytest.mark.parametrize('where', ['written again', 'not written again'])
@pytest.mark.parametrize('change', [spaced, framed, centred, larger, underlined])
def test_the_look_of_a_paragraph_stays_on_the_new_one(semester, change, where):
    texts = ('La versione',) if where == 'written again' else ('La scorta',)
    semester.edit(lambda document: change(the_one(document, 1, *texts)))
    before, look, other = Path(semester.word).read_bytes(), standing(the_one(Document(semester.word), 1, *texts)), standing(the_one(Document(semester.word), 1, 'In breve'))
    assert look != other
    for version in (2, 3):  # What was kept once is still the student's the next time.
        done = semester.again(1)
        assert done.status.startswith('COMPLETED') and 'personal_edits_kept' not in done.points
        document = Document(semester.word)
        assert any(f'versione {version}' in line for line in semester.lines(1))
        assert standing(the_one(document, 1, *texts)) == look and standing(the_one(document, 1, 'In breve')) == other
    assert semester.undo().status == semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == before


def cut(item, word):
    """The run of one word, alone."""
    run = next(run for run in item.runs if word in run.text); left, right = run.text.split(word, 1)
    mine, rest = deepcopy(run._r), deepcopy(run._r); run._r.addnext(mine); mine.addnext(rest)
    run.text, Run(rest, item).text = left, right
    mine = Run(mine, item); mine.text = word
    return mine


def yellow_all(item):
    for run in item.runs: run.font.highlight_color = 7


def term(item): return next(run for run in item.runs if run.style.name == 'Termine tecnico')
def moved_term(item): term(item).style = None; cut(item, 'spiega').style = 'Termine tecnico'
def no_term(item): term(item).style = None
def bold_word(item): cut(item, 'spiega').bold = True
def yellow_word(item): cut(item, 'spiega').font.highlight_color = 7
def hidden_word(item): cut(item, 'spiega').font.hidden = True


def dressed(item):
    """{word: its look} of each word of a paragraph."""
    return [(word, run.style and run.style.name, run.bold, run.font.highlight_color, run.font.hidden) for run in item.runs for word in run.text.split()]


@pytest.mark.parametrize('change', [moved_term, no_term, bold_word, yellow_word, hidden_word])
def test_the_look_of_a_word_stays_on_the_same_word(semester, change):
    plain = dressed(the_one(Document(semester.word), 1, 'La versione'))
    semester.edit(lambda document: change(the_one(document, 1, 'La versione')))
    before, look = Path(semester.word).read_bytes(), dressed(the_one(Document(semester.word), 1, 'La versione'))
    assert look != plain
    done = semester.again(1)
    assert done.status.startswith('COMPLETED') and 'personal_edits_kept' not in done.points
    assert dressed(the_one(Document(semester.word), 1, 'La versione')) == [('2' if row[0] == '1' else row[0], *row[1:]) for row in look]
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == before


def on_the_number(item): cut(item, '1').font.hidden = True
def on_everything(item):  # A new word is never hidden: nobody would know it is there.
    for run in item.runs: run.font.hidden = True
def on_another_number(item): no_term(item); cut(item, '1').style = 'Termine tecnico'
def with_a_new_word(item): moved_term(item); item.runs[-1].text += ' Da ripassare.'


@pytest.mark.parametrize('change', [on_the_number, on_everything, on_another_number, with_a_new_word])
def test_the_look_of_a_word_that_is_not_there_any_more_is_said(semester, change):
    semester.edit(lambda document: change(the_one(document, 1, 'La versione')))
    before = Path(semester.word).read_bytes()
    done = semester.again(1)
    assert done.status == 'PERSONAL_CONTENT_CONFLICT' and 'personal_edits_kept' in done.points
    assert Path(semester.word).read_bytes() == before


def several(semester, *versions):
    """Lesson 3 has these paragraphs, others at every version."""
    semester.writer.blocks = lambda lecture, version: [{'kind': 'heading', 'text': 'Le scorte', 'level': 3},
        *({'kind': 'paragraph', 'text': text, 'evidence_ids': []} for text in versions[min(version, len(versions)) - 1]), {'kind': 'recap', 'text': 'Fine.'}]
    semester.add(3)


FIRST = ['La scorta di sicurezza protegge dalla domanda incerta.', 'Il lotto economico bilancia ordini e giacenza.']


def test_the_look_goes_on_the_paragraph_that_takes_the_place_of_the_old_one(semester):
    several(semester, FIRST, ['Una frase tutta nuova.', 'Il lotto economico bilancia i costi di ordini e giacenza.', 'La scorta di sicurezza protegge sempre dalla domanda incerta.'])
    semester.edit(lambda document: spaced(the_one(document, 3, 'La scorta')))
    look = standing(the_one(Document(semester.word), 3, 'La scorta'))
    assert semester.again(3).status.startswith('COMPLETED')
    document = Document(semester.word)
    assert standing(the_one(document, 3, 'protegge sempre')) == look != standing(the_one(document, 3, 'Il lotto')) == standing(the_one(document, 3, 'tutta nuova'))


@pytest.mark.parametrize('new', [['Una frase tutta nuova.', 'Altre parole ancora.', 'Niente di uguale qui.'], ['Il professore ha anticipato data e aula.', FIRST[1]], [FIRST[1]]],
                         ids=['all new', 'one about something else', 'gone'])
@pytest.mark.parametrize('change', [spaced, framed])
def test_a_space_without_a_place_does_not_stop_the_new_text_and_is_said(semester, change, new):
    several(semester, FIRST, new)
    semester.edit(lambda document: change(the_one(document, 3, 'La scorta')))
    before = Path(semester.word).read_bytes()
    done = semester.again(3)
    assert done.status.startswith('COMPLETED') and 'look_lost' in done.points and 'personal_edits_kept' not in done.points
    texts = own(Document(semester.word), 3)[0][1:-1]
    assert {item.text for item in texts} >= {*new} and not any('La scorta' in item.text for item in texts)
    assert not any(item._p.findall('.//' + qn('w:pBdr')) or item.paragraph_format.line_spacing == 2.0 for item in texts)
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == before


def test_a_highlight_never_goes_on_words_about_something_else(semester):
    several(semester, FIRST, ['Il professore ha anticipato data e aula.', FIRST[1]])
    semester.edit(lambda document: yellow_all(the_one(document, 3, 'La scorta')))
    before = Path(semester.word).read_bytes()
    done = semester.again(3)
    assert done.status == 'PERSONAL_CONTENT_CONFLICT' and 'personal_edits_kept' in done.points and Path(semester.word).read_bytes() == before


def test_two_paragraphs_with_the_same_words_keep_their_order():
    def written(document, *texts):
        blocks = [*({'kind': 'paragraph', 'text': text} for text in texts), {'kind': 'recap', 'text': 'Fine.'}]
        publication._replace_or_append(document, {'lecture_id': 'ABC-L01', 'title': 'T', 'blocks': blocks}, {'evidence': []}, language='it')
        return document
    base, current = (written(publication._new_document({'name': 'Prova'}, {}), FIRST[0], FIRST[0], FIRST[1]) for _ in range(2))
    for item in [item for item in current.paragraphs if item.text in FIRST][::2]: yellow_all(item)
    generated = written(deepcopy(current), FIRST[0][:-1] + ' e dai ritardi.', FIRST[0], FIRST[1])
    merged, _ = course_update.merge_section(*(course_update._section(document, 'ABC-L01') for document in (base, current, generated)), base, current, generated)
    rows = [course_update._plain_text(node) or '' for node in merged]
    assert [row for row in rows if row.startswith(('La scorta', 'Il lotto'))] == [FIRST[0][:-1] + ' e dai ritardi.', FIRST[0], FIRST[1]]


def test_a_highlight_is_not_cut_when_its_paragraph_becomes_two(semester):
    several(semester, [f'{FIRST[0][:-1]} e {FIRST[1][0].lower()}{FIRST[1][1:]}'], [f'{FIRST[0][:-1]} e dai ritardi.', f'{FIRST[1][:-1]} in magazzino.'])
    semester.edit(lambda document: yellow_all(the_one(document, 3, 'La scorta')))
    before = Path(semester.word).read_bytes()
    done = semester.again(3)
    assert done.status == 'PERSONAL_CONTENT_CONFLICT' and 'personal_edits_kept' in done.points and Path(semester.word).read_bytes() == before


def test_a_space_without_a_place_does_not_bring_back_an_older_text(semester):
    """The versions of before are read again when nothing fits: their paragraphs are not the student's."""
    versions = {1: [], 2: ['Primo giro sul fornitore lento.', 'Secondo giro sul magazzino pieno.'], 3: []}
    semester.writer.blocks = lambda lecture, version: [*({'kind': 'paragraph', 'text': text, 'evidence_ids': []} for text in ('Uguale sempre.', *versions[version], 'Sempre uguale anche qui.',
        f'Coda {max(version, 2)}.')), {'kind': 'recap', 'text': 'Fine.'}]
    semester.add(3); assert semester.again(3).status.startswith('COMPLETED')
    semester.edit(lambda document: spaced(the_one(document, 3, 'Primo giro')))
    done = semester.again(3)
    assert done.status.startswith('COMPLETED') and 'look_lost' in done.points and not any(' giro sul ' in line for line in semester.lines(3))


def test_the_lines_of_a_whole_lesson_stay_apart_in_a_new_text(semester):
    """Who selects a lesson and gives it more space wants it in what comes later too, whatever the words."""
    several(semester, FIRST, ['Una frase tutta nuova.', 'Altre parole ancora.', 'Niente di uguale qui.'])
    def everything(document):
        for item in own(document, 3)[0][1:-1]: item.paragraph_format.line_spacing = 2.0
    semester.edit(everything)
    done = semester.again(3)
    assert done.status.startswith('COMPLETED') and 'personal_edits_kept' not in done.points
    texts = {item.text: item.paragraph_format.line_spacing for item in own(Document(semester.word), 3)[0][1:-1]}
    assert 'Altre parole ancora.' in texts and set(texts.values()) == {2.0}


def some_text(*rows): return {'kind': 'table', 'headers': ['Livello', 'Scorta'], 'rows': [*map(list, rows)], 'evidence_ids': []}


@pytest.mark.parametrize('cells', ['too', 'as they were'])
def test_the_space_given_to_a_whole_lesson_reaches_the_cells_only_if_theirs_changed_too(semester, cells):
    versions = [[FIRST[0], FIRST[1]], ['Una frase tutta nuova.', 'Altre parole ancora qui.', 'Terza cosa diversa.']]
    semester.writer.blocks = lambda lecture, version: [*({'kind': 'paragraph', 'text': text, 'evidence_ids': []} for text in versions[version - 1]),
        some_text(('90%', f'{version}28')), {'kind': 'recap', 'text': 'In breve, una riga che non cambia mai.'}]
    semester.add(3)
    inside = lambda document: [item for table in own(document, 3)[1] for row in table.rows for cell in row.cells for item in cell.paragraphs]
    def change(document):
        for item in [*own(document, 3)[0][1:-1], *(inside(document) if cells == 'too' else [])]: item.paragraph_format.line_spacing = 2.0
        cut(the_one(document, 3, 'In breve'), 'riga').font.highlight_color = 7
    semester.edit(change)
    done = semester.again(3); document = Document(semester.word)
    assert done.status.startswith('COMPLETED') and 'look_lost' not in done.points
    assert {item.paragraph_format.line_spacing for item in own(document, 3)[0][1:-1]} == {2.0}
    assert {item.paragraph_format.line_spacing for item in inside(document)} == {2.0 if cells == 'too' else None}


def test_new_words_and_a_new_space_in_one_paragraph_both_stay(semester):
    def both(document):
        item = the_one(document, 1, 'La versione'); spaced(item); item.runs[-1].text += ' Da ripassare.'
    semester.edit(both)
    assert semester.again(1).status.startswith('COMPLETED')
    item = the_one(Document(semester.word), 1, 'La versione')
    assert 'versione 2' in item.text and item.text.endswith('Da ripassare.') and item.paragraph_format.line_spacing == 2.0


def wider(table):
    for column, width in zip(table.columns, (Cm(4), Cm(12))):
        column.width = width
        for cell in column.cells: cell.width = width
def narrow(table):
    for column in table.columns:
        width = round(column.width * .6); column.width = width
        for cell in column.cells: cell.width = width
def drawn(table): table._tbl.tblPr.insert_element_before(parse_xml(f'<w:tblBorders {nsdecls("w")}><w:top w:val="double" w:sz="24" w:space="0" w:color="FF0000"/></w:tblBorders>'), 'w:tblLayout')
def striped(table): table.style = 'Light Grid'
def airy(table): spaced(table.cell(0, 0).paragraphs[0])


def grid(table):
    return ([column.width for column in table.columns], [cell.width for cell in table.rows[1].cells], table.style.name, standing(table.cell(0, 0).paragraphs[0])[:2],
            [tuple(side.attrib.values()) for side in table._tbl.iterfind('.//' + qn('w:tblBorders') + '/*')])


@pytest.mark.parametrize('which', [0, 1], ids=['written again', 'not written again'])
@pytest.mark.parametrize('change', [wider, narrow, drawn, striped, airy])
def test_the_look_of_a_table_stays_on_the_new_one(semester, change, which):
    with_a_table(semester)
    table = lambda: own(Document(semester.word), 3)[1][which]
    plain = grid(table())
    semester.edit(lambda document: change(own(document, 3)[1][which]))
    before, look = Path(semester.word).read_bytes(), grid(table())
    assert look != plain
    done = semester.again(3)
    assert done.status.startswith('COMPLETED') and 'personal_edits_kept' not in done.points
    assert grid(table()) == look and own(Document(semester.word), 3)[1][0].cell(2, 1).text == '264'
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == before


@pytest.mark.parametrize('change, stays', [(wider, True), (drawn, True), (airy, False)])
def test_a_table_with_another_row_keeps_what_still_has_a_place(semester, change, stays):
    semester.writer.blocks = lambda lecture, version: [{'kind': 'heading', 'text': 'Le scorte', 'level': 3}, {'kind': 'table', 'headers': ['Livello', 'Scorta'],
        'rows': [['90%', '128'], ['95%', '164'], ['99%', '233']][:version + 1], 'evidence_ids': []}, {'kind': 'recap', 'text': 'Fine.'}]
    semester.add(3)
    semester.edit(lambda document: change(own(document, 3)[1][0]))
    before, look = Path(semester.word).read_bytes(), grid(own(Document(semester.word), 3)[1][0])
    done = semester.again(3); table = own(Document(semester.word), 3)[1][0]
    assert done.status.startswith('COMPLETED') and len(table.rows) == 4 and (grid(table) == look) == stays and ('look_lost' in done.points) == (not stays)
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == before


def another_column(lecture, version):
    rows = [['Livello', 'Scorta', 'Costo'], ['90%', '128', '3']]
    return [{'kind': 'paragraph', 'text': 'Le scorte di sicurezza.', 'evidence_ids': []}, {'kind': 'table', 'headers': rows[0][:version + 1], 'rows': [rows[1][:version + 1]], 'evidence_ids': []}, {'kind': 'recap', 'text': 'Fine.'}]


def test_a_table_with_another_column_comes_out_and_says_that_its_widths_are_gone(semester):
    semester.writer.blocks = another_column; semester.add(3)
    semester.edit(lambda document: wider(own(document, 3)[1][0]))
    done = semester.again(3)
    assert done.status.startswith('COMPLETED') and 'look_lost' in done.points and len(own(Document(semester.word), 3)[1][0].columns) == 3


@pytest.mark.parametrize('rows', [1, 2])
def test_a_program_that_draws_in_the_cells_the_lines_of_a_style_it_forgets_changes_nothing(semester, rows):
    semester.writer.blocks = lambda lecture, version: [some_text(*[('90%', '128'), ('95%', '164')][:1 if version == 1 else rows]),
        {'kind': 'paragraph', 'text': f'Testo {version}.', 'evidence_ids': []}, {'kind': 'recap', 'text': 'Fine.'}]
    semester.add(3)
    def saved(document):
        for style in [row for row in document.styles.element if row.get(qn('w:type')) == 'table' and row.find(qn('w:name')).get(qn('w:val')) == 'Table Grid']: document.styles.element.remove(style)
        for table in document.tables:
            for old in table._tbl.tblPr.findall(qn('w:tblStyle')): table._tbl.tblPr.remove(old)
            for cell in table._tbl.iter(qn('w:tc')):
                cell.get_or_add_tcPr().append(parse_xml(f'<w:tcBorders {nsdecls("w")}>' + ''.join(
                    f'<w:{side} w:val="single" w:sz="4" w:space="0" w:color="000000"/>' for side in ('top', 'left', 'bottom', 'right')) + '</w:tcBorders>'))
    semester.edit(saved)
    assert not course_update.holds_edits(semester.workspace, semester.code, semester.id(3), semester.word)
    done = semester.again(3)
    assert done.status.startswith('COMPLETED') and not {'look_lost', 'personal_edits_kept'} & done.points


def test_the_size_and_the_place_that_a_program_rounds_are_not_edits():
    size = course_update._Size
    assert size((5040000, 3000000)) == size((5058000, 2982000)) and size((5040000, 3000000)) != size((5090000, 3000000))
    document = Document()
    formula = parse_xml(f'<w:p {nsdecls("w")} xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:oMathPara><m:oMath><m:r><m:t>x+1</m:t></m:r></m:oMath></m:oMathPara></w:p>')
    centred = deepcopy(formula); centred.insert(0, parse_xml(f'<w:pPr {nsdecls("w")}><w:jc w:val="center"/></w:pPr>'))
    assert course_update._signature(formula, document, set()) == course_update._signature(centred, document, set())


def test_a_full_disk_that_only_the_database_notices_is_no_damaged_file(semester, monkeypatch):
    from mynotes import notes_outcome, refusals
    from mynotes.workflow import WorkflowState
    def small(state, *_):
        state.connection.execute(f'PRAGMA max_page_count={state.connection.execute("PRAGMA page_count").fetchone()[0]}')
        state.connection.execute('CREATE TABLE more AS SELECT randomblob(99999)')
    with monkeypatch.context() as patch:
        patch.setattr(WorkflowState, 'record_source_pack', small)
        done = semester.again(1)
    assert done.code == 2 and 'Lo spazio sul disco è finito' in done.message
    error = sqlite3.OperationalError('database or disk is full'); error.sqlite_errorcode = sqlite3.SQLITE_FULL
    assert refusals.told(error)[0] == 'DISK_FULL' and notes_outcome.cause(error) == 'disk_full'
    assert semester.again(1).code == 0


def without_a_default(document):
    """LibreOffice does not say which style is the usual one, in a Word made from an ODT."""
    for style in document.styles.element.iterchildren(qn('w:style')):
        if style.get(qn('w:type')) in {'paragraph', 'character'}: style.attrib.pop(qn('w:default'), None)


def test_a_word_without_a_default_style_still_comes_out(semester):
    with_a_table(semester)
    semester.edit(without_a_default)
    done = semester.again(3)
    assert done.code == 0, done.message
    assert own(Document(semester.word), 3)[1][0].cell(2, 1).text == '264'


def test_a_document_without_a_default_style_is_read(tmp_path):
    from mynotes.extraction import extract_docx
    document = Document(); document.add_paragraph('Il punto di riordino.'); without_a_default(document); document.save(tmp_path / 'ordini.docx')
    assert 'Il punto di riordino.' in str(extract_docx(tmp_path / 'ordini.docx'))


def test_eight_points_of_the_student_are_kept(semester):
    several(semester, ['La scorta protegge dalla domanda 1.'], ['La scorta protegge dalla domanda 2.'])
    semester.edit(lambda document: setattr(the_one(document, 3, 'La scorta').paragraph_format, 'space_before', Pt(8)))
    semester.again(3)
    item = the_one(Document(semester.word), 3, 'La scorta')
    assert item.text.endswith('2.') and item.paragraph_format.space_before == Pt(8)


def test_the_space_under_a_table_that_the_student_takes_away_stays_away(semester):
    table = {'kind': 'table', 'headers': ['Livello', 'Scorta'], 'rows': [['90%', '128']], 'evidence_ids': []}
    semester.writer.blocks = lambda lecture, version: [table, {'kind': 'paragraph', 'text': f'La scorta protegge dalla domanda {version}.', 'evidence_ids': []}, {'kind': 'recap', 'text': 'Fine.'}]
    semester.add(3)
    semester.edit(lambda document: setattr(the_one(document, 3, 'La scorta').paragraph_format, 'space_before', Pt(0)))
    semester.again(3)
    item = the_one(Document(semester.word), 3, 'La scorta')
    assert item.text.endswith('2.') and item.paragraph_format.space_before == Pt(0)


@pytest.mark.parametrize('tables', [(1, 0, 0), (0, 1, 1), (1, 0, 1)])
def test_the_space_under_a_table_comes_and_goes_with_it(semester, tables):
    table = {'kind': 'table', 'headers': ['Livello', 'Scorta'], 'rows': [['90%', '128']], 'evidence_ids': []}
    paragraph = lambda text: {'kind': 'paragraph', 'text': text, 'evidence_ids': []}
    semester.writer.blocks = lambda lecture, version: [paragraph(f'La versione {version}.'), *([table] if tables[min(version, 3) - 1] else []),
        paragraph('Questa frase resta uguale.'), {'kind': 'recap', 'text': 'Fine.'}]
    semester.add(3)
    semester.edit(lambda document: the_one(document, 3, 'La versione').insert_paragraph_before('MIA NOTA'))  # The lesson is merged from here on.
    for there in tables[1:]:
        done = semester.again(3)
        assert done.code == 0 and not {'look_lost', 'personal_edits_kept'} & done.points
        document = Document(semester.word)
        assert len(own(document, 3)[1]) == there and the_one(document, 3, 'MIA NOTA')
        assert the_one(document, 3, 'Questa frase').paragraph_format.space_before == (Pt(8) if there else None)


def test_a_word_from_google_docs_still_gets_tables(semester):
    """Its margins have decimals, and no program here reads them: every table became lines of text."""
    def decimals(document):
        for margins in document._body._element.iter(qn('w:pgMar')):
            for side in ('left', 'right', 'top', 'bottom'):
                margins.set(qn('w:' + side), '850.3937007874016')
    semester.edit(decimals)
    text = semester.writer.blocks
    semester.writer.blocks = lambda *lesson: [*text(*lesson), {'kind': 'table', 'headers': ['Livello', 'Scorta'], 'rows': [['90%', '128'], ['95%', '164']], 'evidence_ids': []}]
    assert semester.add(3).status.startswith('COMPLETED')
    document = Document(semester.word)
    first, last = publication._boundaries(document, semester.id(3))
    assert [node.tag for node in list(document._body._element)[first:last + 1]].count(qn('w:tbl')) == 1
    assert document.sections[0].left_margin.cm == pytest.approx(1.5, abs=0.01)


def test_a_comment_of_an_earlier_version_is_not_an_answer(semester):
    """A paragraph that did not change keeps the comment it had, and that is not the student's."""
    semester.edit(remark())
    for _ in range(3):
        assert semester.again(1).status.startswith('COMPLETED')
    assert 'MIA NOTA' in semester.lines(1) and any('versione 4' in line for line in semester.lines(1))


def full_disk(*_): raise OSError(errno.ENOSPC, 'No space left on device')


def restored(semester):
    Path(semester.word).unlink()
    assert semester.student.call('course.restoreWord', code=semester.code).status == 'RESTORED'
    return semester.lines()


def test_a_deleted_word_comes_back_with_the_edits_of_the_last_copy(semester, monkeypatch):
    semester.edit(remark())
    with monkeypatch.context() as patch:
        patch.setattr(course_update, 'replace_word', full_disk)
        assert semester.again(1).status == 'STOPPED'
    assert 'MIA NOTA' in restored(semester)
    assert semester.again(2).status.startswith('COMPLETED') and 'MIA NOTA' in semester.lines(1)


@pytest.mark.parametrize('back', ['undo', 'an earlier copy'])
def test_a_deleted_word_does_not_come_back_with_what_was_taken_back(semester, back):
    semester.edit(remark()); before = semester.lines()
    semester.add(3)
    if back == 'undo':
        assert semester.undo().status == 'UNDONE'
    else:
        copy = max(publication.publication_history(semester.workspace, semester.code), key=lambda row: row['created_at'])
        semester.edit(remark('NON QUESTA'))
        assert semester.student.call('notes.restore', backupId=copy['backup_id']).status == 'RESTORED'
    assert semester.lines() == before == restored(semester)


def green_titles(document): document.styles['Heading 1'].font.color.rgb = RGBColor(0, 128, 0); document.styles['Heading 1'].font.size = Pt(24)
def wide_lines(document): document.styles['MyNotes Body'].font.size = Pt(14); document.styles['MyNotes Body'].paragraph_format.line_spacing = 2.0
def wide_margins(document): document.sections[0].left_margin, document.sections[0].right_margin = Cm(5), Cm(4)
def arrow_bullets(document):
    for text in document.part.numbering_part.element.iter(qn('w:lvlText')):
        if text.get(qn('w:val')) == '•': text.set(qn('w:val'), '→')
def own_footer(document):
    footer = document.sections[0].footer
    for item in footer.paragraphs[1:]: item._p.getparent().remove(item._p)
    for node in list(footer.paragraphs[0]._p): footer.paragraphs[0]._p.remove(node)
    footer.paragraphs[0].add_run('Mario Rossi, matricola 1234')


def the_look(document):
    title, body, page = document.styles['Heading 1'], document.styles['MyNotes Body'], document.sections[0]
    return (title.font.color.rgb, title.font.size, body.font.size, body.paragraph_format.line_spacing, page.left_margin, page.right_margin,
            page.footer._element.xml, sorted(text.get(qn('w:val')) for text in document.part.numbering_part.element.iter(qn('w:lvlText'))))


@pytest.mark.parametrize('change', [green_titles, wide_lines, wide_margins, arrow_bullets, own_footer])
def test_the_look_that_the_student_gave_to_the_word_stays(semester, change):
    semester.edit(change)
    before, look = Path(semester.word).read_bytes(), the_look(Document(semester.word))
    for update in (lambda: semester.add(3), lambda: semester.again(1)):
        done = update()
        assert done.status.startswith('COMPLETED') and not {'layout_margin'} & done.points
        now = the_look(Document(semester.word))
        assert now[:-1] == look[:-1] and set(now[-1]) == set(look[-1])
    assert semester.undo().status == semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == before


@pytest.mark.parametrize('by_word', [False, True], ids=['as they were', 'narrower too'])
def test_tables_follow_the_margins_of_the_student(semester, by_word):
    with_a_table(semester)
    def change(document):
        wide_margins(document)
        for table in own(document, 3)[1] if by_word else (): narrow(table)
    semester.edit(change)
    done = semester.again(3)
    document = Document(semester.word); page = document.sections[0]
    assert done.code == 0 and 'look_lost' not in done.points
    assert abs(sum(column.width for column in own(document, 3)[1][0].columns) - (page.page_width - page.left_margin - page.right_margin)) < Pt(2)


def test_a_word_of_an_older_version_gets_the_styles_it_lacks(semester):
    def older(document):
        for name in ('MyNotes Question', 'MyNotes Caption', 'Termine tecnico'):
            style = document.styles[name]; style.element.getparent().remove(style.element)
    semester.edit(older); semester.add(3)
    styles = Document(semester.word).styles
    assert styles['MyNotes Question'].font.bold and styles['MyNotes Caption'].font.size == Pt(9) and str(styles['Termine tecnico'].font.color.rgb) == 'ED7D31'


def test_a_word_of_the_student_with_a_passage_of_mynotes_stays_theirs(semester, tmp_path):
    mine = tmp_path / 'Università' / 'Economia.docx'
    mine.parent.mkdir()
    document = Document(semester.word)
    for node in list(document._body._element)[1:-1]:
        if not 'La scorta' in ''.join(node.itertext()): document._body._element.remove(node)
    document._body._element.remove(document._body._element[0])
    green_titles(document); wide_margins(document); own_footer(document); document.save(mine)
    look = the_look(document)
    assert publication.is_students(document)
    linked = semester.student.cli('course', 'link', semester.code, str(mine.parent), '--handout-file', str(mine))
    assert linked.exit_code == 0, linked.stderr
    assert semester.add(3).word == mine
    assert the_look(Document(mine))[:-1] == look[:-1] and any('La scorta' in line for line in semester.lines())


def test_an_earlier_version_comes_back_in_the_word_in_use(semester, tmp_path):
    semester.edit(remark()); semester.add(3)
    old, new = Path(semester.word), tmp_path / 'Secondo semestre' / 'Economia.docx'
    new.parent.mkdir(); new.write_bytes(old.read_bytes())
    linked = semester.student.cli('course', 'link', semester.code, str(new.parent), '--handout-file', str(new))
    assert linked.exit_code == 0, linked.stderr
    before = old.read_bytes()
    copy = max(publication.publication_history(semester.workspace, semester.code), key=lambda row: row['created_at'])
    assert semester.student.call('notes.restore', backupId=copy['backup_id']).status == 'RESTORED'
    assert old.read_bytes() == before and new.read_bytes() == Path(copy['path']).read_bytes()
    places = {lecture: word for lecture, (_, word) in published_lessons(semester.workspace).items()}
    assert {Path(word) for lecture, word in places.items() if lecture[-2:] in {'01', '02'}} == {new}
    assert semester.add(4).word == new and 'MIA NOTA' in semester.lines(1)


@pytest.mark.parametrize('side, theirs', [(1.0, True), (1.5, False), (4.0, False)])
def test_only_narrower_margins_move_the_printable_area(tmp_path, side, theirs):
    word = tmp_path / 'Economia.docx'
    document = publication._new_document({}, {}); publication._marker(document, 'MYNOTES START OPS7-L01')
    document.sections[0].left_margin = Cm(side); document.save(word)
    def look(): publication._layout_report(word, ['page'], [('text', 1)], [], '', word)
    if theirs:
        look()
    else:
        with pytest.raises(publication.PublicationError, match='outside the printable area'):
            look()


@pytest.mark.parametrize('what', ['update', 'undo'])
def test_what_another_window_has_just_finished_is_not_settled_again(semester, monkeypatch, what):
    """This window read the journal in the middle of the work of the other one, and got the locks when it was over."""
    journal, seen = publication._journal, []
    def saved(workspace, record):
        path = journal(workspace, record)
        if record['status'] == 'PUBLISHED' or (record.get('undo') or {}).get('status') == 'PREPARED':
            seen.append(deepcopy(record))
        return path
    monkeypatch.setattr(publication, '_journal', saved)
    semester.again(1)
    if what == 'undo':
        semester.undo(); semester.again(1)  # The answer is there: it goes back in the Word.
    word, library = Path(semester.word).read_bytes(), semester.student.library()['lessons']
    late = [row for row in seen if bool(row.get('undo')) == (what == 'undo')][-1]
    monkeypatch.setattr(publication, '_transactions', lambda *_: [late])
    assert [row['status'] for row in course_update.recover_interrupted(semester.workspace, semester.code)] == ['COMPLETED' if what == 'update' else 'UNDONE']
    assert Path(semester.word).read_bytes() == word and semester.student.library()['lessons'] == library


def said(done, code='older_word'): return next((row['reason'] for row in (done.data.get('notes') or done.data)['warnings'] if row['code'] == code), None)


def in_the_word(semester): return {row['number'] for row in semester.student.library()['lessons'] if row['in_course_word']}


def test_an_older_copy_that_the_cloud_brought_back_is_said_once(semester):
    semester.edit(remark()); older = Path(semester.word).read_bytes()
    semester.add(3); last = Path(semester.word).read_bytes()
    semester.edit(remark('NOTA TRE', 'argomento 3.')); Path(semester.word).write_bytes(older)
    words = said(semester.add(4))
    assert 'non c’è più la lezione 3:' in words and 'Cronologia' in words
    assert 'MIA NOTA' in semester.lines(1) and in_the_word(semester) == {1, 2, 4}
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == older
    semester.student.notes(semester.code, 4)
    assert said(semester.add(5)) is None
    # What MyNotes had written is a version like the others.
    kept = next(row for row in publication.publication_history(semester.workspace, semester.code) if Path(row['path']).read_bytes() == last)
    assert semester.student.call('notes.restore', backupId=kept['backup_id']).status == 'RESTORED'
    assert Path(semester.word).read_bytes() == last and in_the_word(semester) == {1, 2, 3}


def test_lessons_that_only_lost_their_marks_are_not_missing(semester):
    """A program that throws hidden text away leaves what the student reads."""
    def unmarked(document):
        for node in list(document._body._element):
            if 'MYNOTES ' in ''.join(node.itertext()): node.getparent().remove(node)
    semester.edit(unmarked)
    assert said(semester.add(3)) is None


def test_a_sentence_that_every_lesson_has_does_not_hide_a_missing_one(tmp_path, monkeypatch):
    semester = Semester(tmp_path, monkeypatch); blocks = semester.writer.blocks
    same = {'kind': 'paragraph', 'text': 'Il docente ricorda che l’esame si fa in due prove scritte.', 'evidence_ids': []}
    monkeypatch.setattr(semester.writer, 'blocks', lambda lecture, version: [*blocks(lecture, version)[:-1], same, blocks(lecture, version)[-1]])
    semester.add(1); semester.add(2); older = Path(semester.word).read_bytes()
    semester.add(3); Path(semester.word).write_bytes(older); semester.edit(remark())
    assert 'non c’è più la lezione 3:' in said(semester.add(4))


def test_an_older_copy_with_the_same_lessons_is_said_too(semester):
    older = Path(semester.word).read_bytes()
    semester.again(1); Path(semester.word).write_bytes(older)
    refused = semester.undo()
    assert 'più vecchia' in refused.error and Path(semester.word).read_bytes() == older
    assert 'versione di prima' in said(semester.add(3))
    assert said(semester.add(4)) is None


def test_undo_never_takes_back_an_earlier_update_from_an_older_copy(tmp_path, monkeypatch):
    semester = Semester(tmp_path, monkeypatch); semester.add(1)
    older = Path(semester.word).read_bytes()
    semester.add(2); semester.add(3); Path(semester.word).write_bytes(older)
    assert 'più vecchia' in semester.undo().error and Path(semester.word).read_bytes() == older


@pytest.mark.parametrize('back', ['undone', 'restored'])
def test_a_version_that_the_student_put_back_is_not_an_older_copy(semester, back):
    semester.edit(remark()); semester.add(3)
    if back == 'undone':
        assert semester.undo().status == 'UNDONE'
    else:
        kept = publication.publication_history(semester.workspace, semester.code)[-1]
        assert semester.student.call('notes.restore', backupId=kept['backup_id']).status == 'RESTORED'
    assert 'MIA NOTA' in semester.lines(1) and in_the_word(semester) == {1, 2}
    assert said(semester.add(4)) is None


@pytest.mark.parametrize('how', ['deleted by hand', 'undone', 'asked again'])
def test_a_lesson_missing_for_another_reason_is_not_an_older_copy(semester, how):
    newer = Path(semester.word).read_bytes()
    if how == 'undone':
        semester.undo(); Path(semester.word).write_bytes(newer)
        assert said(semester.add(3)) is None
        return
    def without(document, marks):
        first, last = publication._boundaries(document, semester.id(2)); nodes = list(document._body._element)[first:last + 1]
        for node in nodes if marks else nodes[1:-1]: node.getparent().remove(node)
    semester.edit(lambda document: without(document, how == 'asked again'))
    assert said(semester.add(3) if how == 'deleted by hand' else semester.student.notes(semester.code, 2)) is None


def asks_first(semester):
    settings = semester.workspace.configuration_store().load()
    settings['courses'][0]['publication']['mode'] = 'review'; semester.workspace.configuration_store().save(settings)


@pytest.mark.parametrize('outer, inner', [(1, 2), (2, 1)])
def test_a_lesson_dragged_inside_another_is_updated_with_it(semester, outer, inner):
    """Two lessons in one Word to approve: each was prepared alone, and here they are put together."""
    def drag(document):
        place = paragraph(document, f'spiega il livello di servizio: argomento {outer}')._p
        first, last = publication._boundaries(document, semester.id(inner))
        for node in list(document._body._element)[first:last + 1]: place.addprevious(node)
    semester.edit(drag); semester.edit(remark(before=f'argomento {inner}.'))
    asks_first(semester)
    before = Path(semester.word).read_bytes()
    waiting = semester.again(1, 2)
    assert waiting.status == 'AWAITING_APPROVAL' and Path(semester.word).read_bytes() == before
    candidate = (waiting.data.get('notes') or waiting.data)['publication']['candidate']
    assert semester.student.call('notes.publish', lecture=semester.id(1), candidate=candidate).status == 'PUBLISHED'
    everything = semester.lines()
    assert [sum(f'La versione 2 spiega il livello di servizio: argomento {number}' in line for line in everything) for number in (1, 2)] == [1, 1]
    assert everything.count('MIA NOTA') == 1 and 'MIA NOTA' in semester.lines(inner) and set(semester.lines(inner)) < set(semester.lines(outer))
    assert semester.undo().status == 'UNDONE' and Path(semester.word).read_bytes() == before
    assert semester.again(1).status == 'AWAITING_APPROVAL'


@pytest.mark.parametrize('broken', ['the end of the inner one is gone', 'each ends inside the other'])
def test_marks_that_cross_do_not_stop_two_lessons_asked_together(semester, broken):
    def cross(document):
        body = document._body._element; ends = [publication._boundaries(document, semester.id(number)) for number in (1, 2)]
        nodes = list(body); end_of_1, start_of_2, end_of_2 = nodes[ends[0][1]], nodes[ends[1][0]], nodes[ends[1][1]]
        if broken == 'each ends inside the other':
            start_of_2.getnext().addnext(end_of_1)
        else:
            nodes[ends[0][0]].getnext().addnext(start_of_2); body.remove(end_of_2)
    semester.edit(cross); semester.edit(remark())
    asks_first(semester)
    done = semester.again(1, 2)
    assert done.status == 'AWAITING_APPROVAL', done.error
    candidate = (done.data.get('notes') or done.data)['publication']['candidate']
    assert semester.student.call('notes.publish', lecture=semester.id(1), candidate=candidate).status in {'PUBLISHED', 'PARTIALLY_PUBLISHED'}
    assert sum('MIA NOTA' in line for line in semester.lines()) == 1


def test_a_line_that_begins_with_a_digit_after_a_lesson_does_not_hide_it(semester, tmp_path):
    def questions(document):
        _, last = publication._boundaries(document, semester.id(2))
        list(document._body._element)[last].addnext(document.add_paragraph('2 domande per il prof')._p)
    semester.edit(questions); before = Path(semester.word).read_bytes()
    assert lessons_in(semester.word) == {semester.id(1), semester.id(2)}
    semester.again(2)
    moved = tmp_path / 'Secondo semestre' / 'Economia.docx'
    moved.parent.mkdir(); Path(semester.word).rename(moved)
    linked = semester.student.cli('course', 'link', semester.code, str(moved.parent), '--handout-file', str(moved))
    assert linked.exit_code == 0, linked.stderr
    assert semester.undo().status == 'UNDONE' and moved.read_bytes() == before


@pytest.mark.parametrize('added', ['a paragraph', 'a row of the overview', 'a list of the student'])
def test_the_overview_is_still_one_list_after_a_merge(semester, added):
    """Its last row changes at every version, the others are those of the Word."""
    def lists():
        document = Document(semester.word); first, last = publication._boundaries(document, semester.id(1))
        rows = [(node, node.find(f'.//{qn("w:numId")}')) for node in list(document._body._element)[first:last + 1]]
        return [(''.join(text.text for text in node.iter(qn('w:t'))), number.get(qn('w:val'))) for node, number in rows if number is not None]
    def write(document):
        if added == 'a paragraph':
            return remark()(document)
        row = paragraph(document, 'Servizio')._p; mine = deepcopy(row); row.addnext(mine)
        next(mine.iter(qn('w:t'))).text = 'Rigo mio'
        if added == 'a list of the student':
            number = publication._new_numbered_list(document)
            mine.find(f'.//{qn("w:numId")}').set(qn('w:val'), str(number))
    semester.edit(write); before = dict(lists())
    semester.again(1)
    after = dict(lists())
    assert 'Costo 2' in after and {after[text] for text in after if text != 'Rigo mio'} == {before['Servizio']}
    assert after.get('Rigo mio') == before.get('Rigo mio')


def test_one_bullet_that_the_student_numbered_does_not_number_the_others(tmp_path, monkeypatch):
    semester = Semester(tmp_path, monkeypatch)
    monkeypatch.setattr(semester.writer, 'blocks', lambda lecture, version: [  # No overview: the first list of the lesson has bullets.
        {'kind': 'heading', 'text': 'Le scorte', 'level': 3}, {'kind': 'paragraph', 'text': 'La scorta protegge dalla domanda incerta.', 'evidence_ids': []},
        {'kind': 'bullets', 'items': ['Resta uguale.', f'Punto {version}.', f'Altro {version}.'], 'evidence_ids': []}, {'kind': 'recap', 'text': 'Fine.'}])
    semester.add(1)
    def number_one(document):
        paragraph(document, 'Resta uguale.')._p.get_or_add_pPr().get_or_add_numPr().get_or_add_numId().set(qn('w:val'), str(publication._new_numbered_list(document)))
    semester.edit(number_one)
    semester.again(1)
    document = Document(semester.word)
    numbers = [None if (row := paragraph(document, text)._p.pPr.numPr) is None else row.numId.val for text in ('Resta uguale.', 'Punto 2.', 'Altro 2.')]
    assert numbers[0] is not None and numbers[0] not in numbers[1:], numbers


@pytest.mark.skipif(os.name == 'nt', reason='permissions of Unix')
def test_an_update_and_its_undo_change_only_what_is_written_in_the_word(semester):
    """Its permissions, and the labels given to it in the Finder or in the file manager of Linux."""
    word, mac = Path(semester.word), sys.platform == 'darwin'
    labels = ['com.apple.metadata:_kMDItemUserTags', 'com.apple.metadata:kMDItemFinderComment'] if mac else ['user.xdg.tags', 'user.xdg.comment']
    def seen():
        shown = [subprocess.run(['/usr/bin/xattr', '-p', name, word], capture_output=True, text=True).stdout.strip() if mac
                 else os.getxattr(word, name).decode() for name in labels]
        return oct(word.stat().st_mode & 0o777), shown
    for name in labels:
        subprocess.run(['/usr/bin/xattr', '-w', name, 'da ripassare', word], check=True) if mac else os.setxattr(word, name, b'da ripassare')
    word.chmod(0o444)
    before, content = seen(), word.read_bytes()
    semester.again(1)
    assert 'versione 2' in ' '.join(semester.lines(1)) and seen() == before == ('0o444', ['da ripassare'] * 2)
    word.chmod(0o664)
    assert semester.undo().status == 'UNDONE' and word.read_bytes() == content and seen() == ('0o664', before[1])
    kept = publication.publication_history(semester.workspace, semester.code)[0]
    assert semester.student.call('notes.restore', backupId=kept['backup_id']).status == 'RESTORED' and seen() == ('0o664', before[1])


@pytest.mark.parametrize('beside', ['~$STIONEOPER_COURSE_NOTES.docx', '.~lock.GESTIONEOPER_COURSE_NOTES.docx#'], ids=['Word', 'LibreOffice'])
def test_a_word_that_is_open_is_updated_and_said(semester, beside):
    """Saved from that window, the text of before goes over the new lesson: what the student wrote is kept, and the lesson is said."""
    left_open = Document(semester.word); mark = Path(semester.word).with_name(beside); mark.write_bytes(b'x')
    done = semester.add(3)
    assert 'chiudilo senza salvare' in said(done, 'word_open') and in_the_word(semester) == {1, 2, 3}
    mark.unlink(); remark()(left_open); left_open.save(semester.word)
    again = semester.add(4)
    assert said(again, 'word_open') is None and 'aperto in Word durante un aggiornamento' in said(again) and 'la lezione 3:' in said(again)
    assert 'MIA NOTA' in semester.lines(1) and in_the_word(semester) == {1, 2, 4}
    paid = len(semester.writer.requests)
    semester.student.notes(semester.code, 3)
    assert in_the_word(semester) == {1, 2, 3, 4} and len(semester.writer.requests) == paid
