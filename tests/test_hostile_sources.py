"""Files a student may receive from anyone: a small one must not fill the computer's memory."""
from __future__ import annotations

import zipfile

import pytest
from docx import Document
from PIL import Image

from mynotes import extraction
from mynotes.extraction import UnreadableSource, extract_material


def _pdf(path, side):
    drawing = b"q 100 0 0 100 0 0 cm BI /W 1 /H 1 /CS /G /BPC 8 ID \x00 EI Q"
    objects = [b"<</Type/Catalog/Pages 2 0 R>>", b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
               b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 %d %d]/Contents 4 0 R/Resources<<>>>>" % (side, side),
               b"<</Length %d>>stream\n" % len(drawing) + drawing + b"\nendstream"]
    data, offsets = b"%PDF-1.4\n", []
    for number, body in enumerate(objects, 1):
        offsets.append(len(data))
        data += b"%d 0 obj" % number + body + b"endobj\n"
    start = len(data)
    data += b"xref\n0 5\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % at for at in offsets)
    path.write_bytes(data + b"trailer<</Size 5/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF" % start)


def test_a_huge_page_is_drawn_smaller_and_a_normal_one_as_before(tmp_path, monkeypatch):
    monkeypatch.setattr(extraction, "MAX_PAGE_PIXELS", 1_000_000)
    for side, expected in ((4000, 1000), (300, 600)):
        _pdf(tmp_path / f"{side}.pdf", side)
        _, visuals = extract_material(tmp_path / f"{side}.pdf", visual_dir=tmp_path / str(side))
        with Image.open(visuals[0]["image_path"]) as image:
            assert abs(image.width - expected) <= 1 and abs(image.height - expected) <= 1


def test_an_office_file_that_expands_a_thousand_times_is_refused_before_it_is_opened(tmp_path, monkeypatch):
    honest, crafted = tmp_path / "honest.docx", tmp_path / "crafted.docx"
    document = Document()
    document.add_paragraph("Lezione")
    document.save(honest)
    with zipfile.ZipFile(honest) as source, zipfile.ZipFile(crafted, "w", zipfile.ZIP_DEFLATED) as target:
        for name in source.namelist():
            target.writestr(name, source.read(name))
        target.writestr("word/media/image1.bmp", bytes(60 * 1024 * 1024))
    assert extract_material(honest)[0][0]["content"] == "Lezione"
    monkeypatch.setattr(extraction, "Document", lambda *_: pytest.fail("the file was opened"))
    with pytest.raises(UnreadableSource, match="crafted.docx"):
        extract_material(crafted)
