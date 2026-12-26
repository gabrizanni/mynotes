"""Continue a student's Word using only synthetic local files and saved notes."""
import json
from base64 import b64decode
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import pytest
from docx import Document
from docx.enum.section import WD_ORIENT, WD_SECTION_START
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt
from lxml import etree
from PIL import Image

from mynotes import publication
from mynotes.cli import main
from mynotes.configuration import course_template
from mynotes.context import render_context, task_context
from mynotes.course_links import link_course_folder, recordings_found
from mynotes.course_restore import restore_course_word
from mynotes.course_update import build_course_revision, publish_course_revision
from mynotes.memory import config_view, writing_configuration
from mynotes.note_files import is_open
from mynotes.published_lessons import lessons_in, published_lessons
from mynotes.providers import ProviderRequest, RequestedModel, _context, _prompt
from mynotes.serve_methods import BY_NAME, build_argv, validate
from mynotes.sourcepack import build_source_pack
from mynotes.utils import atomic_json_write, file_sha256
from test_publication import fake_render, prepared


@pytest.fixture
def course(tmp_path, monkeypatch):
    for variable, folder in {
        "MYNOTES_HOME": "engine",
        "MYNOTES_CAPTURE_HOME": "capture",
        "MYNOTES_USER_HOME": "user",
        "MYNOTES_WORKSPACE": "private",
    }.items():
        path = tmp_path / folder
        path.mkdir()
        monkeypatch.setenv(variable, str(path))
    monkeypatch.setattr(publication, "_render_and_validate", fake_render)
    workspace, _ = prepared(tmp_path, visual=True)
    store = workspace.configuration_store()
    settings = store.load()
    other = course_template()
    other.update(code="HIST", name="History")
    settings["courses"].append(other)
    store.save(settings)
    folder = tmp_path / "Course"
    folder.mkdir()
    return workspace, folder


def link(workspace, folder, word, capsys, *, dry_run=False, recordings=None):
    method = BY_NAME["course.link"]
    params = {"code": "OPS7", "path": str(folder), "handoutFile": str(word), "dryRun": dry_run}
    if recordings is not None:
        params["recordings"] = str(recordings)
    argv, files = build_argv(method, validate(method, params), str(workspace.root))
    assert not files
    status = main(argv)
    output = capsys.readouterr()
    return status, json.loads(output.out) if status == 0 else output.err


@pytest.fixture
def student_word(course):
    _, folder = course
    word = folder / "Dispensa.docx"
    document = Document()
    document.styles["Title"].font.name = "Georgia"
    document.styles["Normal"].font.size = Pt(14)
    document.styles["Heading 1"].font.size = Pt(22)
    term = document.styles.add_style("Termine tecnico", WD_STYLE_TYPE.CHARACTER)
    term.font.italic = True
    term.font.bold = False
    document.add_paragraph("La mia dispensa", "Title")
    document.add_heading("Prima di MyNotes", 1)
    document.add_paragraph("Un termine personale").runs[0].style = term
    bullet = document.styles["List Bullet"]
    bullet.base_style = document.styles["List Bullet 2"]
    bullet.element.pPr.remove(bullet.element.pPr.numPr)
    document.add_paragraph("Punto personale", "List Bullet")
    document.add_paragraph("Passo personale", "List Number")
    document.add_table(rows=1, cols=1).cell(0, 0).text = "Tabella personale"
    photo = BytesIO()
    Image.new("RGB", (18, 12), "blue").save(photo, "PNG")
    photo.seek(0)
    document.add_picture(photo, width=Cm(3))
    portrait = document.sections[0]
    portrait.page_width, portrait.page_height = Cm(21), Cm(29.7)
    portrait.left_margin = portrait.right_margin = Cm(5)
    portrait.top_margin = portrait.bottom_margin = Cm(3)
    portrait.gutter = Cm(1)
    portrait.header.paragraphs[0].text = "Intestazione personale"
    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    portrait.footer.paragraphs[0]._p.append(field)
    landscape = document.add_section(WD_SECTION_START.NEW_PAGE)
    landscape.orientation = WD_ORIENT.LANDSCAPE
    landscape.page_width, landscape.page_height = Cm(29.7), Cm(21)
    landscape.left_margin = landscape.right_margin = Cm(6)
    landscape.header.is_linked_to_previous = False
    landscape.header.paragraphs[0].text = "Intestazione orizzontale"
    document.add_paragraph("Ultima pagina originale")
    document.save(word)
    return word


def assert_student_part_unchanged(original, updated):
    def elements(nodes):
        return [etree.tostring(node, with_tail=False) for node in nodes]

    before = list(original._body._element)
    after = list(updated._body._element)
    # Compare every original body node and the final section properties, which
    # are kept after the appended lessons by the Word format.
    assert elements(after[:len(before) - 1] + after[-1:]) == elements(before)
    old_styles = {style.style_id: style.element.xml for style in original.styles}
    new_styles = {style.style_id: style.element.xml for style in updated.styles}
    assert {key: new_styles[key] for key in old_styles} == old_styles
    old_numbering = elements(original.part.numbering_part.element)
    new_numbering = elements(updated.part.numbering_part.element)
    assert [number for number in new_numbering if number in old_numbering] == old_numbering
    for rel in original.part.rels.values():
        if rel.reltype.rsplit("/", 1)[-1] in {"header", "footer", "image"}:
            assert updated.part.rels[rel.rId].target_part.blob == rel.target_part.blob


def save_lesson(workspace, number, text):
    lecture = f"OPS7-L{number:02}"
    first = workspace.runs_dir / "OPS7-L01"
    run = workspace.runs_dir / lecture
    run.mkdir(exist_ok=True)
    source = run / "source_pack.json"
    pack = json.loads((first / "source_pack.json").read_text())
    pack["lecture_id"] = lecture
    pack["course"]["lesson_number"] = number
    atomic_json_write(source, pack)
    payload = json.loads((first / "lecture_notes.candidate.json").read_text())
    payload["notes"].update(lecture_id=lecture, blocks=[
        {"kind": "paragraph", "text": text},
        {"kind": "overview", "items": ["Sequenza di lavoro"]},
        {"kind": "bullets", "items": ["Valutare il risultato"]},
        {"kind": "table", "rows": [["Fase", "Valore", "Unità"], ["A", "1", "m"], ["B", "2", "m"]]},
        {"kind": "visual", "visual_id": "S001"},
    ])
    payload.update(source_pack=str(source), source_pack_hash=file_sha256(source), published_to_word=False)
    atomic_json_write(run / "lecture_notes.candidate.json", payload)
    return lecture


def publish(workspace, lecture):
    built = build_course_revision(workspace, [lecture])
    assert built["status"] == "WORD_CANDIDATE_VALIDATED"
    assert publish_course_revision(workspace, Path(built["candidate"]))["status"] == "PUBLISHED"


@pytest.mark.parametrize("beside", ["~$spensa.docx", ".~lock.Dispensa.docx#"], ids=["Word", "LibreOffice"])
def test_a_word_that_is_open_is_linked_and_said_until_it_is_closed(course, student_word, capsys, beside):
    workspace, folder = course
    original = student_word.read_bytes()
    lock = folder / beside
    lock.write_bytes(b"somebody")

    def shown():
        return config_view(workspace.configuration_store().load())["courseWordOpen"]

    assert shown() == {"OPS7": False, "HIST": False}
    assert link(workspace, folder, student_word, capsys, dry_run=True)[1]["course_word"]["open"] is True
    status, result = link(workspace, folder, student_word, capsys)
    assert (status, result["status"], result["course_word"]["open"]) == (0, "LINKED", True)
    assert shown() == {"OPS7": True, "HIST": False} and student_word.read_bytes() == original
    lock.unlink()
    assert shown() == {"OPS7": False, "HIST": False}
    assert link(workspace, folder, student_word, capsys)[1]["course_word"]["open"] is False


@pytest.mark.parametrize("name, beside, said", [
    ("Storia.docx", "~$Storia.docx", True),
    ("Storia1.docx", "~$toria1.docx", True),
    ("Storia 1.docx", "~$oria 1.docx", True),
    ("Storia 1.docx", "~$Storia 1.docx", True),
    ("Storia 1.docx", "~$Fisica.docx", False),
    ("Storia 1.docx", ".~lock.Fisica.docx#", False),
])
def test_the_file_word_leaves_beside_an_open_document_has_a_shortened_name(tmp_path, name, beside, said):
    word = tmp_path / name
    (tmp_path / beside).touch()
    assert not is_open(word)  # Only a name, until the first notes.
    word.touch()
    assert is_open(word) is said


def test_link_publish_rewrite_and_undo_preserve_the_students_word(course, student_word, capsys):
    workspace, folder = course
    original_bytes = student_word.read_bytes()
    original = Document(student_word)
    assert publication.is_students(original)
    status, result = link(workspace, folder, student_word, capsys)
    assert status == 0
    assert result["status"] == "LINKED"
    assert result["note_files"]["handout"] == str(student_word)
    assert result["course_word"]["status"] == "CONTINUES"
    assert result["course_word"]["message"] == (
        "Le nuove lezioni si aggiungono in fondo a «Dispensa.docx». Quello che c’è già resta com’è, "
        "e prima di ogni aggiornamento ne salvo una copia."
    )
    assert student_word.read_bytes() == original_bytes

    # Add an earlier lesson number second. It still goes at the end.
    first = save_lesson(workspace, 2, "Prima versione della spiegazione.")
    publish(workspace, first)
    after_first = Document(student_word)
    assert_student_part_unchanged(original, after_first)
    prefix_size = len(original._body._element) - 1
    assert after_first._body._element[prefix_size].text == f"MYNOTES START {first}"
    assert after_first._body._element[-2].text == f"MYNOTES END {first}"

    room = min(section.page_width - section.left_margin - section.right_margin - section.gutter
               for section in original.sections)
    assert len(after_first.inline_shapes) == 2
    assert Cm(9.9) < after_first.inline_shapes[-1].width <= room
    assert len(after_first.tables) == 2
    table = after_first.tables[-1]
    assert Cm(9.9) < sum(column.width for column in table.columns) <= room
    assert all(sum(cell.width for cell in row.cells) <= room for row in table.rows)
    assert int(table._tbl.tblPr.find(qn("w:tblW")).get(qn("w:w"))) * 635 <= room

    second = save_lesson(workspace, 1, "Spiegazione della seconda aggiunta.")
    publish(workspace, second)
    both = student_word.read_bytes()
    assert_student_part_unchanged(original, Document(student_word))
    save_lesson(workspace, 2, "Nuova versione della spiegazione.")
    publish(workspace, first)
    revised = Document(student_word)
    assert publication.is_students(revised)
    assert_student_part_unchanged(original, revised)
    texts = [paragraph.text for paragraph in revised.paragraphs]
    assert [text for text in texts if text.startswith("MYNOTES ")] == [
        f"MYNOTES START {first}", f"MYNOTES END {first}",
        f"MYNOTES START {second}", f"MYNOTES END {second}",
    ]
    assert "Prima versione della spiegazione." not in texts
    assert texts.count("Nuova versione della spiegazione.") == 1
    assert texts.count("Spiegazione della seconda aggiunta.") == 1
    assert publication.undo_last_update(workspace, "OPS7")["status"] == "UNDONE"
    assert student_word.read_bytes() == both


def test_a_course_that_goes_on_in_another_word_leaves_the_earlier_lessons_in_theirs(course, capsys):
    workspace, folder = course
    first, second = folder / "Primo.docx", folder / "Secondo.docx"
    for word in (first, second):
        document = Document()
        document.add_paragraph(f"Miei appunti in {word.name}")
        document.save(word)
    def places():
        return {lecture: Path(word).name for lecture, (_, word) in published_lessons(workspace).items()}
    assert link(workspace, folder, first, capsys)[0] == 0
    publish(workspace, save_lesson(workspace, 1, "Prima lezione."))
    assert link(workspace, folder, second, capsys)[0] == 0
    before = second.read_bytes()
    publish(workspace, save_lesson(workspace, 2, "Seconda lezione."))
    assert places() == {"OPS7-L01": "Primo.docx", "OPS7-L02": "Secondo.docx"}
    assert publication.undo_last_update(workspace, "OPS7")["status"] == "UNDONE"
    assert second.read_bytes() == before
    assert places() == {"OPS7-L01": "Primo.docx"}
    # Back in the first Word, its own last update can still be undone.
    assert link(workspace, folder, first, capsys)[0] == 0
    assert publication.undo_last_update(workspace, "OPS7")["output"] == str(first)
    assert places() == {}


@pytest.fixture
def two_words(course, capsys):
    """Lesson 1 is in the first Word, and the course goes on in the second one."""
    workspace, folder = course
    words = [folder / "Primo.docx", folder / "Secondo.docx"]
    for word in words:
        document = Document()
        document.add_paragraph(f"Miei appunti in {word.name}")
        document.save(word)
    assert link(workspace, folder, words[0], capsys)[0] == 0
    publish(workspace, save_lesson(workspace, 1, "Prima lezione."))
    assert link(workspace, folder, words[1], capsys)[0] == 0
    return workspace, folder, *words


def places(workspace):
    return {lecture: word and Path(word).name for lecture, (_, word) in published_lessons(workspace).items()}


def test_a_restored_word_does_not_take_the_lessons_of_the_other_one(two_words):
    workspace, _, first, second = two_words
    publish(workspace, save_lesson(workspace, 2, "Seconda lezione."))
    other = first.read_bytes()
    second.unlink()
    result = restore_course_word(workspace, "OPS7")
    assert result["status"] == "RESTORED" and result["added"] == [] and result["lectures"] == ["OPS7-L02"]
    assert lessons_in(second) == {"OPS7-L02"}
    assert places(workspace) == {"OPS7-L01": "Primo.docx", "OPS7-L02": "Secondo.docx"}
    assert first.read_bytes() == other


def test_a_word_that_vanished_is_missed_also_when_the_last_update_was_in_the_other_one(two_words, capsys):
    workspace, folder, first, second = two_words
    publish(workspace, save_lesson(workspace, 2, "Seconda lezione."))
    assert link(workspace, folder, first, capsys)[0] == 0
    publish(workspace, save_lesson(workspace, 3, "Terza lezione."))
    assert link(workspace, folder, second, capsys)[0] == 0
    second.unlink()
    with pytest.raises(publication.CourseWordMissing):
        build_course_revision(workspace, [save_lesson(workspace, 4, "Quarta lezione.")])
    assert restore_course_word(workspace, "OPS7")["lectures"] == ["OPS7-L02"]
    assert "Miei appunti in Secondo.docx" in [paragraph.text for paragraph in Document(second).paragraphs]


@pytest.mark.parametrize("way", ["undo", "backup"])
def test_undo_of_a_lesson_written_again_in_the_second_word_leaves_it_in_the_first(two_words, way):
    workspace, _, first, second = two_words
    before = second.read_bytes()
    publish(workspace, save_lesson(workspace, 1, "Prima lezione, riscritta."))
    assert places(workspace) == {"OPS7-L01": "Secondo.docx"}
    if way == "undo":
        publication.undo_last_update(workspace, "OPS7")
    else:
        copy = publication.publication_history(workspace, "OPS7")[-1]
        publication.restore_backup(workspace, copy["backup_id"])
    assert second.read_bytes() == before
    assert places(workspace) == {"OPS7-L01": "Primo.docx"}


def test_back_in_the_first_word_nothing_is_called_edited(two_words, capsys):
    workspace, folder, first, second = two_words
    publish(workspace, save_lesson(workspace, 2, "Seconda lezione."))
    word = link(workspace, folder, first, capsys)[1]["course_word"]
    assert word["edited_since"] is False and "modifiche" not in word["message"]


def test_each_of_two_copies_keeps_its_own_last_update(course, capsys):
    """The course goes on in a copy made in the Finder, then in the first Word, then in the copy again."""
    workspace, folder = course
    first, copy = folder / "Primo.docx", folder / "Copia.docx"
    Document().save(first)
    assert link(workspace, folder, first, capsys)[0] == 0
    publish(workspace, save_lesson(workspace, 1, "Prima lezione."))
    copy.write_bytes(first.read_bytes())
    assert link(workspace, folder, copy, capsys)[0] == 0
    before = copy.read_bytes()
    publish(workspace, save_lesson(workspace, 2, "Seconda lezione."))
    assert link(workspace, folder, first, capsys)[0] == 0
    assert publication.undo_last_update(workspace, "OPS7")["output"] == str(first)
    assert link(workspace, folder, copy, capsys)[0] == 0
    assert publication.undo_last_update(workspace, "OPS7")["output"] == str(copy)
    assert copy.read_bytes() == before


def test_two_courses_cannot_choose_the_same_word_before_it_is_there(course, capsys):
    workspace, folder = course
    store = workspace.configuration_store()
    settings = store.load()
    word = folder / "Dispensa.docx"
    settings["courses"][1]["files"]["handout"] = str(word)
    store.save(settings)
    status, error = link(workspace, folder, word, capsys)
    assert status == 2 and "è già il Word del corso «History»" in error


def test_the_notes_that_became_the_course_word_do_not_stop_the_lessons(course, capsys):
    workspace, folder = course
    mine = folder / "Appunti.docx"
    document = Document()
    document.add_paragraph("I miei appunti")
    document.save(mine)
    assert link_course_folder(workspace, "OPS7", folder)["note_files"]["personal_notes"] == str(mine)
    status, result = link(workspace, folder, mine, capsys)
    assert status == 0 and result["note_files"] == {"personal_notes": "", "handout": str(mine)}
    transcript = workspace.root / "lezione.txt"
    transcript.write_text("Oggi parliamo di scorte.")
    assert not build_source_pack(workspace, "OPS7-L05", transcript_path=transcript)["availability"]["personal_notes"]


def test_empty_word_does_not_become_a_guest(course):
    workspace, _ = course
    original = Document()
    original.add_paragraph()
    assert not publication.is_students(original)
    target = publication._target(workspace.configuration_store().load()["courses"][0], workspace)
    target.parent.mkdir()
    original.save(target)
    candidate = publication.build_word_candidate(workspace, "OPS7-L01")
    output = Document(candidate["candidate"])
    assert not publication.is_students(output)
    assert output.sections[0].left_margin.cm == pytest.approx(1.5, abs=0.01)


# A ZIP member with real password protection (synthetic content, test-only
# password). Add the other parts of a python-docx package for the link test.
LOCKED_MAIN_PART = (
    "UEsDBAoACQAAAOORmF1fW9FMFwAAAAsAAAARAAAAd29yZC9kb2N1bWVudC54bWzjrefJ+2T5tQTQ/eTIZOFWa8wAObWnqFBL"
    "BwhfW9FMFwAAAAsAAABQSwECHgMKAAkAAADjkZhdX1vRTBcAAAALAAAAEQAAAAAAAAABAAAApIEAAAAAd29yZC9kb2N1bWVudC54"
    "bWxQSwUGAAAAAAEAAQA/AAAAVgAAAAAA"
)


@pytest.mark.parametrize("kind", [
    "text", "broken_xml", "missing_body", "password",
    "other_course", "other_course_legacy",
])
def test_link_refuses_unusable_or_foreign_word_without_saving(course, capsys, kind):
    workspace, folder = course
    word = folder / "Chosen.docx"
    if kind == "text":
        word.write_text("Non è un file Word.")
    elif kind in {"broken_xml", "missing_body", "password"}:
        plain = BytesIO()
        Document().save(plain)
        if kind == "password":
            word.write_bytes(b64decode(LOCKED_MAIN_PART))
            with ZipFile(word) as locked:
                with pytest.raises(RuntimeError, match="password"):
                    locked.read("word/document.xml")
        with ZipFile(plain) as source, ZipFile(word, "a") as output:
            for name in source.namelist():
                if name != "word/document.xml":
                    output.writestr(name, source.read(name))
            if kind != "password":
                output.writestr("word/document.xml", b"<broken" if kind == "broken_xml" else b"<broken/>")
    else:
        document = Document()
        if kind == "other_course_legacy":
            for mark in ("START", "END"):
                publication._marker(document, f"[LEGACY-{mark} course=HIST lecture=HIST-L01 revision=1 created=2026-01-01]")
        else:
            publication._marker(document, "MYNOTES START HIST-L01")
            document.add_paragraph("Una lezione di storia")
            publication._marker(document, "MYNOTES END HIST-L01")
        document.save(word)
    before = workspace.configuration_path.read_bytes()
    original = word.read_bytes()
    status, error = link(workspace, folder, word, capsys)
    assert status == 2
    assert word.name in error
    expected = {
        "other_course": "è già il Word del corso «History»",
        "other_course_legacy": "è già il Word del corso «History»",
    }
    assert expected.get(kind, "non si apre come Word") in error
    assert workspace.configuration_path.read_bytes() == before
    assert word.read_bytes() == original
    assert list(folder.iterdir()) == [word]


def test_a_word_of_the_same_course_under_another_code_is_continued(course, capsys):
    """The student set MyNotes up again: the course has a new code, its Word still has the old one."""
    workspace, folder = course
    word = folder / "Chosen.docx"
    document = Document()
    publication._marker(document, "MYNOTES START OLDCODE-L01")
    document.add_paragraph("La lezione di prima")
    publication._marker(document, "MYNOTES END OLDCODE-L01")
    document.save(word)
    original = word.read_bytes()
    status, error = link(workspace, folder, word, capsys)
    assert status == 0, error
    assert word.read_bytes() == original


def test_recordings_found_reports_known_courses_unknown_and_missing(course, capsys):
    workspace, folder = course
    word = folder / "Dispensa.docx"
    Document().save(word)
    audio = folder / "Registrazioni"
    audio.mkdir()
    settings = workspace.configuration_store().load()
    assert recordings_found(workspace, str(audio / "missing"), settings) is None
    assert recordings_found(workspace, str(audio), settings) == {
        "folder": str(audio), "total": 0, "by_course": {}, "unknown": 0,
    }
    for name in ("OPS7-L1.m4a", "Operations 2.WAV", "HIST 1.mp3", "Voice memo.m4a", ".HIST 2.mp3", "OPS7 3.txt"):
        (audio / name).touch()
    (audio / "HIST 3.wav").mkdir()
    before = workspace.configuration_path.read_bytes()
    status, result = link(workspace, folder, word, capsys, dry_run=True, recordings=audio)
    assert status == 0 and result["status"] == "READY"
    assert result["recordings_found"] == {
        "folder": str(audio), "total": 4, "by_course": {"HIST": 1, "OPS7": 2}, "unknown": 1,
    }
    assert workspace.configuration_path.read_bytes() == before


@pytest.mark.parametrize("joint", [True, False], ids=["joint", "legacy"])
def test_course_words_reach_writer_and_current_style_takes_precedence(course, joint):
    workspace, _ = course
    store = workspace.configuration_store()
    settings = store.load()
    words = "Il docente parte dai casi. Preferisco appunti molto sintetici e solo elenchi."
    settings["courses"][0].update(
        context=words, style={"writing_style": "detailed"},
        preferences={"persistent_instructions": ["Spiega i casi in prosa."]},
    )
    settings = store.save(settings)
    saved_course, style = writing_configuration(settings, "OPS7")
    lecture = "OPS7-L01"
    request = ProviderRequest(
        lecture, saved_course, {}, RequestedModel("codex", "", "", "standard"),
        source_pack={"evidence": []},
        batch_context={"progressive_protocol": 3, "lessons": [lecture], "lesson_evidence": {lecture: []}} if joint else None,
        style=style,
    )
    context = _context(request)
    trusted = json.loads(context.splitlines()[1])
    assert trusted["course_in_the_students_words"] == words
    assert (trusted if joint else trusted["global_note_style"])["how_i_want_my_notes" if joint else "freeform_preferences"] == "Spiega i casi in prosa."
    prompt = _prompt(request)
    assert context in prompt
    assert "in full detail" in prompt
    assert ("how_i_want_my_notes; every other rule above; course_in_the_students_words" if joint
            else "Resolved writing preferences override older original answers") in prompt
    coordinator = task_context(settings, "notes", "OPS7", workspace=workspace)
    assert coordinator["course_in_the_students_words"] == words
    assert "## course_in_the_students_words" in render_context(coordinator)
