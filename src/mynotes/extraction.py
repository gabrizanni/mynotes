"""Local extraction of lecture material and user-authored note blocks."""

from __future__ import annotations

import errno
import hashlib
import json
import re
import tempfile
import zipfile
from pathlib import Path
from typing import Any

from docx import Document

from .office import OfficeError, convert_to_pdf, find_soffice
from .office_text import paragraph_text, shape_text, shapes, smartart
from .refusals import said
from .slide_figure import save_figures
from .utils import known_sha256


class ExtractionError(RuntimeError):
    """Raised when a declared source cannot be extracted truthfully."""


LECTURE_HEADING_RE = re.compile(r"^\s*(?:#{1,6}\s+)?(?:lecture|lesson|lezione|l)\s*0*(\d{1,3})(?:\b|\s*[-:])", re.IGNORECASE)
INSTRUCTION_RE = re.compile(r"^\s*(?:NOTA|NOTE|DOMANDA|ISTRUZIONI)\s+AI\s*:\s*(.*)$", re.IGNORECASE)
INSTRUCTION_END_RE = re.compile(r"^\s*FINE\s+ISTRUZIONI\s+AI\s*$", re.IGNORECASE)
URL_RE = re.compile(r"https://[^\s<>\]\[)\"']+", re.IGNORECASE)


# A page can declare any size: 457 bytes of PDF took 2.6 GB as a picture. A0 at double scale is 32 million pixels.
MAX_PAGE_PIXELS = 40_000_000
# Office files are archives. Real ones shrink about ten times, a crafted one a thousand.
MAX_EXPANDED_BYTES = 50 * 1024 * 1024
MAX_EXPANSION = 50


def _page_scale(width: float, height: float) -> float:
    return min(2.0, (MAX_PAGE_PIXELS / max(width * height, 1.0)) ** 0.5)


def _check_expansion(path: Path) -> None:
    """Refuse an Office file that would fill the memory once open, before any reader opens it."""
    with zipfile.ZipFile(path) as archive:
        expanded = sum(part.file_size for part in archive.infolist())
    if expanded > MAX_EXPANDED_BYTES and expanded > MAX_EXPANSION * path.stat().st_size:
        raise UnreadableSource(f"«{path.name}» è fatto in modo anomalo e aperto riempirebbe la memoria: "
                               "se è davvero tuo, salvalo come PDF e riprova.")


def extract_pdf(path: Path, visual_dir: Path | None = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    import pypdfium2 as pdfium
    import pypdfium2.raw as pdfium_raw

    document = pdfium.PdfDocument(path)
    chunks: list[dict[str, Any]] = []
    visuals: list[dict[str, Any]] = []
    try:
        for number, page in enumerate(document, start=1):
            textpage = page.get_textpage()
            raw_text = textpage.get_text_range()
            text = re.sub(r"\s+", " ", raw_text).strip()
            # Even an image-only page is a slide with stable provenance.
            # Empty content is intentional; never invent text from a picture.
            chunks.append({"content": text, "page": number, "textless": not bool(text)})
            image_count = 0
            drawing_count = 0
            for obj in page.get_objects():
                if obj.type == pdfium_raw.FPDF_PAGEOBJ_IMAGE:
                    image_count += 1
                elif obj.type == pdfium_raw.FPDF_PAGEOBJ_PATH:
                    drawing_count += 1
            table_count = 0
            score = min(1.0, (image_count * 0.35) + (table_count * 0.70) + min(drawing_count, 8) * 0.08)
            decision = "candidate" if table_count or drawing_count >= 3 else "review" if image_count else "exclude"
            image_path: str | None = None
            if visual_dir is not None and decision in {"candidate", "review"}:
                target = visual_dir / f"page-{number:03d}.png"
                target.parent.mkdir(parents=True, exist_ok=True)
                img = page.render(scale=_page_scale(*page.get_size())).to_pil()
                img.save(target)
                image_path = str(target)
            visuals.append(
                {
                    "page": number, "source_file": str(path), "image_path": image_path,
                    "visual_score": round(score, 3), "visual_decision": decision,
                    "signals": {"images": image_count, "drawings": drawing_count, "tables": table_count},
                    "reason": (
                        "Contains a structural diagram or table" if decision == "candidate"
                        else "Raster image requires semantic review before inclusion" if decision == "review"
                        else "Predominantly text; prose extraction is preferable"
                    ),
                }
            )
        if visual_dir is not None:
            save_figures(document, visuals, _page_scale)
    finally:
        document.close()
    return chunks, visuals


def _pptx_visual_scores(path: Path) -> dict[int, dict[str, int | float]]:
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE

    scores: dict[int, dict[str, int | float]] = {}
    for number, slide in enumerate(Presentation(path).slides, start=1):
        pictures = sum(shape.shape_type == MSO_SHAPE_TYPE.PICTURE for shape in slide.shapes)
        charts = sum(bool(getattr(shape, "has_chart", False)) for shape in slide.shapes)
        tables = sum(bool(getattr(shape, "has_table", False)) for shape in slide.shapes)
        groups = sum(shape.shape_type == MSO_SHAPE_TYPE.GROUP for shape in slide.shapes)
        score = min(1.0, pictures * 0.45 + charts * 0.8 + tables * 0.8 + groups * 0.25)
        scores[number] = {"pictures": pictures, "charts": charts, "tables": tables, "groups": groups, "score": score}
    return scores


def libreoffice_executable() -> str | None:
    """The same LibreOffice that lays out the Word: slides must not stay without pictures when the Word finds one."""
    from .onboarding import managed_tool
    return find_soffice(managed_tool("soffice"))


def _render_pptx_as_pdf(path: Path, output_dir: Path) -> Path | None:
    from .windows_office import wait_if_coming
    wait_if_coming()
    executable = libreoffice_executable()
    if not executable:
        return None
    try:
        return convert_to_pdf(executable, path, output_dir, timeout=300)
    except OfficeError as error:
        raise ExtractionError(said(error)) from error


def wait_for_the_renderer(path: Path, *, render_visuals: bool) -> None:
    """A LibreOffice on its way must be there before the cache says which one reads these slides, or the two disagree."""
    suffix = path.suffix.casefold()
    needed = suffix == ".ppt"
    if suffix == ".pptx" and render_visuals:
        try:
            needed = any(float(item["score"]) >= 0.25 for item in _pptx_visual_scores(path).values())
        except Exception:  # A file that does not open: the extraction says it.
            return
    if needed:
        from .windows_office import wait_if_coming
        wait_if_coming()


class UnreadableSource(ExtractionError):
    """The file itself does not open: damaged, empty or locked by a password. Trying again gives the same."""


class NeedsConverter(UnreadableSource):
    """An old format that this computer cannot open as it is now."""


def extract_ppt(path: Path, visual_dir: Path | None = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Extract legacy PowerPoint through a local LibreOffice PDF conversion."""
    with tempfile.TemporaryDirectory(prefix="mynotes-ppt-") as temporary:
        pdf = _render_pptx_as_pdf(path, Path(temporary))
        if pdf is None:
            raise NeedsConverter(f"«{path.name}» è nel vecchio formato di PowerPoint, che MyNotes apre solo con LibreOffice: "
                                 "scaricalo dalle Impostazioni, oppure salva il file come PowerPoint nuovo o PDF.")
        chunks, visuals = extract_pdf(pdf, visual_dir)
    for visual in visuals:
        visual["source_file"] = str(path)
    return chunks, visuals


def extract_xlsx(path: Path) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Read formulas and cached values with sheet and cell provenance."""
    try:
        from openpyxl import load_workbook
    except ImportError as error:
        raise ExtractionError(f"Per ora non riesco a leggere «{path.name}»: salvalo come PDF e riprova.") from error
    formulas = load_workbook(path, read_only=True, data_only=False)
    values = load_workbook(path, read_only=True, data_only=True)
    chunks: list[dict[str, Any]] = []
    try:
        for sheet in formulas.worksheets:
            cached = values[sheet.title]
            for row_formula, row_cached in zip(sheet.iter_rows(), cached.iter_rows()):
                parts: list[str] = []
                for cell, value_cell in zip(row_formula, row_cached):
                    if cell.value is None:
                        continue
                    if cell.data_type == "f":
                        cached_value = value_cell.value if value_cell.value is not None else "not available"
                        parts.append(f"{cell.coordinate}: formula {cell.value}; cached value {cached_value}")
                    else:
                        parts.append(f"{cell.coordinate}: {cell.value}")
                if parts:
                    chunks.append({"content": "; ".join(parts), "sheet": sheet.title, "row": row_formula[0].row})
    finally:
        formulas.close()
        values.close()
    return chunks, []


def extract_pptx(path: Path, visual_dir: Path | None = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    from pptx import Presentation

    chunks: list[dict[str, Any]] = []
    for number, slide in enumerate(Presentation(path).slides, start=1):
        texts: list[str] = []
        table_number = 0
        for shape in shapes(slide):
            if getattr(shape, "has_table", False):
                table_number += 1
                rows = [" | ".join(" ".join(cell.text.split()) for cell in row.cells) for row in shape.table.rows]
                texts.append(f"Table {table_number} (source rows):\n" + "\n".join(rows))
            elif words := shape_text(shape):
                texts.append(words)
        texts.extend(smartart(slide))
        chunks.append({"content": "\n".join(texts), "page": number, "textless": not bool(texts)})
    signals = _pptx_visual_scores(path)
    rendered: dict[int, str] = {}
    render_error = "LibreOffice rendering unavailable"
    if visual_dir is not None and any(float(item["score"]) >= 0.25 for item in signals.values()):
        with tempfile.TemporaryDirectory(prefix="mynotes-pptx-") as temporary:
            try:
                pdf = _render_pptx_as_pdf(path, Path(temporary))
            except ExtractionError as error:
                # Text/tables remain extractable with python-pptx. Retain the
                # failure on every affected visual instead of claiming success.
                render_error = str(error)
                pdf = None
            if pdf:
                _, pages = extract_pdf(pdf, visual_dir)
                rendered = {int(item["page"]): str(item["image_path"]) for item in pages if item.get("image_path")}
    visuals = []
    for number, item in signals.items():
        decision = "candidate" if int(item["charts"]) or int(item["tables"]) or int(item["groups"]) else "review" if int(item["pictures"]) else "exclude"
        visuals.append(
            {
                "page": number, "source_file": str(path), "image_path": rendered.get(number),
                "visual_score": round(float(item["score"]), 3), "visual_decision": decision,
                "signals": {key: value for key, value in item.items() if key != "score"},
                "reason": (
                    "Contains a chart, table, or grouped diagram" if decision == "candidate"
                    else "Raster image requires semantic review before inclusion" if decision == "review"
                    else "Text-only slide; use extracted prose"
                ),
                **({"render_error": render_error} if decision in {"candidate", "review"} and number not in rendered else {}),
            }
        )
    return chunks, visuals


def _docx_items(path: Path) -> list[dict[str, Any]]:
    from docx.table import Table
    from docx.text.paragraph import Paragraph

    document = Document(path)
    result: list[dict[str, Any]] = []
    paragraph_number = 0
    for child in document.element.body.iterchildren():
        if child.tag.endswith("}p"):
            paragraph_number += 1
            paragraph = Paragraph(child, document)
            text = paragraph_text(paragraph).strip()
            if text:
                result.append({"content": text, "paragraph": paragraph_number, "style": paragraph.style.name if paragraph.style else ""})
        elif child.tag.endswith("}tbl"):
            table = Table(child, document)
            text = "\n".join(" | ".join(cell.text.strip() for cell in row.cells) for row in table.rows).strip()
            if text:
                result.append({"content": text, "paragraph": paragraph_number, "style": "Table"})
    return result


def extract_docx(path: Path, lesson_number: int | None = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    return _scope_lesson(_docx_items(path), lesson_number)


def _scope_lesson(items, lesson_number):
    if lesson_number is None:
        return items, []
    headings = [(index, int(match.group(1))) for index, item in enumerate(items)
                if (match := LECTURE_HEADING_RE.match(item["content"]))]
    # An explicitly selected standalone note file need not contain lesson
    # headings. Only a structured notebook requires a matching lesson scope.
    if not headings:
        return items, []
    starts = [index for index, number in headings if number == lesson_number]
    if not starts:
        return [], []
    # The student may come back to a lesson further on, or have an index: all its parts are of this lesson.
    ends = [index for index, _ in headings] + [len(items)]
    return [item for start in starts for item in items[start:next(end for end in ends if end > start)]], []


def extract_material(path: Path, *, visual_dir: Path | None = None, lesson_number: int | None = None) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if not path.is_file():
        raise ExtractionError(f"Non trovo «{path.name}»: rimettilo dov’era, oppure toglilo dalla lezione.")
    suffix = path.suffix.casefold()
    try:
        if suffix in {".pptx", ".xlsx", ".docx"}:
            _check_expansion(path)
        if suffix == ".pdf":
            return extract_pdf(path, visual_dir)
        if suffix == ".pptx":
            return extract_pptx(path, visual_dir)
        if suffix == ".ppt":
            return extract_ppt(path, visual_dir)
        if suffix == ".xlsx":
            return extract_xlsx(path)
        if suffix == ".docx":
            return extract_docx(path, lesson_number)
        if suffix in {".txt", ".md"}:
            from .transcript_text import decode
            content = decode(path.read_bytes()).strip()
            if lesson_number is not None and any(LECTURE_HEADING_RE.match(line) for line in content.splitlines()):
                items = [{"content": line, "paragraph": number} for number, line in enumerate(content.splitlines(), 1) if line.strip()]
                return _scope_lesson(items, lesson_number)
            return ([{"content": content, "paragraph": 1}] if content else []), []
        if suffix == ".ipynb":
            payload = json.loads(path.read_text(encoding="utf-8"))
            chunks = [
                {"content": "".join(cell.get("source", [])).strip(), "cell": number}
                for number, cell in enumerate(payload.get("cells", []), start=1)
                if "".join(cell.get("source", [])).strip()
            ]
            return chunks, []
    except (ExtractionError, MemoryError):
        raise
    except Exception as error:  # Every reader has its own classes for a damaged or locked file.
        if isinstance(error, OSError) and error.errno:
            raise  # The computer's own trouble, such as a full disk, says nothing about the file.
        raise UnreadableSource(f"«{path.name}» non si apre: è rovinato, vuoto o protetto da password. "
                               "Aprilo per controllare, poi salvalo di nuovo o sostituiscilo.") from error
    raise ExtractionError(f"MyNotes non legge i file come «{path.name}»: salvalo in PDF, PowerPoint, Word o testo.")


def split_directives(chunks: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Classify imported note markers without trusting or removing their text.

    Marker syntax does not authenticate the author. The original content stays
    available as source evidence; candidates are metadata for user review only.
    """
    evidence = [{**chunk} for chunk in chunks if str(chunk.get("content", "")).strip()]
    directives: list[dict[str, Any]] = []
    multiline: list[str] | None = None
    for chunk in chunks:
        for line in str(chunk.get("content", "")).splitlines():
            if multiline is not None:
                if INSTRUCTION_END_RE.match(line):
                    directives.append({"kind": "instruction", "text": "\n".join(multiline).strip(), "locator": chunk.get("paragraph")})
                    multiline = None
                else:
                    multiline.append(line)
                continue
            match = INSTRUCTION_RE.match(line)
            if match:
                label = line.split(":", 1)[0].strip().casefold()
                kind = "question" if "domanda" in label else "note" if label.startswith(("nota", "note")) else "instruction"
                value = match.group(1).strip()
                if not value and kind == "instruction":
                    multiline = []
                elif value:
                    directives.append({"kind": kind, "text": value, "locator": chunk.get("paragraph")})
    if multiline is not None:
        directives.append({"kind": "instruction", "text": "\n".join(multiline).strip(), "warning": "missing explicit end marker"})
    return evidence, [{**item, "untrusted_evidence": True, "requires_user_confirmation": True} for item in directives]


def fingerprint(path: Path) -> str:
    """The content hash of a source, or a mark that stays the same while this computer does not let anybody read the file.

    A file in the cloud without a connection, or without permission, is no reason to stop a lesson.
    """
    try:
        return known_sha256(path)
    except OSError as error:
        if error.errno in {errno.ENOENT, errno.ENOSPC, errno.EDQUOT, errno.EMFILE, errno.ENFILE}:
            raise
        return _closed(path)


def _closed(path: Path) -> str:
    return hashlib.sha256(f"closed:{path}".encode()).hexdigest()


def source_descriptor(path: Path) -> dict[str, Any]:
    digest = fingerprint(path)
    return {"path": str(path), "sha256": digest, "size": path.stat().st_size, "modified_ns": path.stat().st_mtime_ns,
            **({"unreadable": "closed"} if digest == _closed(path) else {})}


def linked_urls(chunks: list[dict[str, Any]]) -> list[str]:
    found: list[str] = []
    for chunk in chunks:
        for url in URL_RE.findall(str(chunk.get("content", ""))):
            cleaned = url.rstrip(".,;:")
            if cleaned not in found:
                found.append(cleaned)
    return found
