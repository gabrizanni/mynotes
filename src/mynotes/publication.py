"""Transactional Word candidate building, validation, publication and restore."""

from __future__ import annotations

import json
import hashlib
from io import BytesIO
from importlib.resources import files
import re
import shutil
import time
import sqlite3
import tempfile
import uuid
import zipfile
from contextlib import contextmanager, ExitStack
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator
from unicodedata import bidirectional

from . import file_lock, word_language
import pypdfium2 as pdfium
import pypdfium2.raw as pdfium_raw
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.opc.constants import CONTENT_TYPE as CT, RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.parts.numbering import NumberingPart
from docx.shared import Cm, Inches, Pt, RGBColor
from docx.text.paragraph import Paragraph
from lxml import etree

from .configuration import effective_style
from .office import OfficeError, OfficeUnavailable, convert_to_pdf, find_soffice
from .refusals import no_course
from .review_points import MISSING_FIGURE, collecting, degrade, drain, tolerant
from .slide_figure import figure_of
from .utils import atomic_json_write, file_sha256, forget_temporaries, now_compact_utc, read_state, replace_file, replace_word, temporary_beside
from .word_language import comment_in, label
from .workspace import Workspace


class PublicationError(RuntimeError):
    """Publication stopped before damaging a cumulative handout."""

    in_plain_words = 'Non è stato possibile creare o aggiornare il Word. Quello di prima è intatto: riprova.'


class CourseWordMissing(PublicationError):
    """The course Word is not where it was: the lesson still has its own Word."""
    code = 'course_word_missing'


class CourseWordNotWritable(PublicationError):
    """Open in Word on Windows, or a folder this account may not write in."""
    code = 'course_word_not_writable'


class CourseWordUnreadable(CourseWordMissing):
    """There is a file, but it is not a Word that opens. It may be the student's only copy: never replaced."""
    code = 'course_word_unreadable'


def word_renderer_hash() -> str:
    template = Path(str(files('mynotes').joinpath('resources/base-template.docx')))
    return hashlib.sha256((file_sha256(Path(__file__)) + file_sha256(Path(word_language.__file__)) + file_sha256(template)).encode()).hexdigest()


_GREEK = {
    "alpha": "α", "beta": "β", "gamma": "γ", "delta": "δ", "epsilon": "ε",
    "theta": "θ", "lambda": "λ", "mu": "μ", "pi": "π", "rho": "ρ",
    "sigma": "σ", "tau": "τ", "phi": "φ", "omega": "ω", "Delta": "Δ",
    "Sigma": "Σ", "Pi": "Π", "Phi": "Φ", "Omega": "Ω",
    "zeta": "ζ", "eta": "η", "iota": "ι", "kappa": "κ", "nu": "ν", "xi": "ξ", "upsilon": "υ",
    "chi": "χ", "psi": "ψ", "varepsilon": "ε", "vartheta": "ϑ", "varphi": "φ", "varrho": "ϱ", "varsigma": "ς",
    "Gamma": "Γ", "Theta": "Θ", "Lambda": "Λ", "Xi": "Ξ", "Upsilon": "Υ", "Psi": "Ψ",
}
_MATH_SYMBOLS = {
    "cdot": "·", "times": "×", "div": "÷", "pm": "±", "mp": "∓", "ast": "∗", "star": "⋆", "circ": "∘", "bullet": "•",
    "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "ll": "≪", "gg": "≫", "neq": "≠", "ne": "≠",
    "approx": "≈", "sim": "∼", "simeq": "≃", "cong": "≅", "equiv": "≡", "propto": "∝",
    "to": "→", "rightarrow": "→", "leftarrow": "←", "gets": "←", "leftrightarrow": "↔", "mapsto": "↦",
    "longrightarrow": "⟶", "Rightarrow": "⇒", "Leftarrow": "⇐", "Leftrightarrow": "⇔",
    "uparrow": "↑", "downarrow": "↓", "implies": "⇒", "iff": "⇔",
    "quad": "\u2003", "qquad": "\u2003\u2003", "dots": "…", "ldots": "…", "cdots": "⋯", "vdots": "⋮", "ddots": "⋱",
    "int": "∫", "iint": "∬", "oint": "∮", "partial": "∂", "nabla": "∇", "infty": "∞", "ell": "ℓ", "hbar": "ℏ", "prime": "′",
    "in": "∈", "notin": "∉", "ni": "∋", "subset": "⊂", "subseteq": "⊆", "supset": "⊃", "supseteq": "⊇",
    "cup": "∪", "cap": "∩", "setminus": "∖", "emptyset": "∅", "varnothing": "∅",
    "forall": "∀", "exists": "∃", "neg": "¬", "lnot": "¬", "land": "∧", "wedge": "∧", "lor": "∨", "vee": "∨",
    "oplus": "⊕", "ominus": "⊖", "otimes": "⊗", "odot": "⊙", "perp": "⊥", "bot": "⊥", "top": "⊤", "parallel": "∥",
    "langle": "⟨", "rangle": "⟩", "lfloor": "⌊", "rfloor": "⌋", "lceil": "⌈", "rceil": "⌉",
    "lbrace": "{", "rbrace": "}", "mid": "|", "vert": "|", "lvert": "|", "rvert": "|", "Vert": "‖", "lVert": "‖", "rVert": "‖",
    "longleftarrow": "⟵", "longleftrightarrow": "⟷", "longmapsto": "⟼", "Longrightarrow": "⟹", "Longleftarrow": "⟸",
    "Longleftrightarrow": "⟺", "impliedby": "⇐", "Uparrow": "⇑", "Downarrow": "⇓", "updownarrow": "↕", "nearrow": "↗", "searrow": "↘",
    "swarrow": "↙", "nwarrow": "↖", "hookrightarrow": "↪", "hookleftarrow": "↩", "rightleftharpoons": "⇌", "rightharpoonup": "⇀",
    "prec": "≺", "succ": "≻", "preceq": "⪯", "succeq": "⪰", "nsubseteq": "⊈", "nmid": "∤", "models": "⊨", "vdash": "⊢", "dashv": "⊣",
    "asymp": "≍", "doteq": "≐", "triangleq": "≜", "nexists": "∄", "Re": "ℜ", "Im": "ℑ", "aleph": "ℵ", "square": "□", "Box": "□",
    "dagger": "†", "ddagger": "‡", "degree": "°", "iiint": "∭", "bigcup": "⋃", "bigcap": "⋂", "bigoplus": "⨁", "coprod": "∐",
    "backslash": "\\", "colon": ":", "varpi": "ϖ",
    "therefore": "∴", "because": "∵", "angle": "∠", "triangle": "△", "checkmark": "✓",
    **{name: name for name in ("max", "min", "sup", "inf", "lim", "arg", "argmax", "argmin", "ln", "log", "exp", "det", "dim", "ker",
                               "gcd", "deg", "Pr", "sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "arcsin", "arccos", "arctan")},
}
_MATH_ACCENTS = {"hat": "\u0302", "widehat": "\u0302", "bar": "\u0305", "overline": "\u0305", "tilde": "\u0303", "widetilde": "\u0303",
                 "vec": "\u20d7", "dot": "\u0307", "ddot": "\u0308"}
# Size and placement hints without mathematical content.
_MATH_LAYOUT = {"displaystyle", "textstyle", "scriptstyle", "limits", "nolimits", "big", "Big", "bigg", "Bigg",
                "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "Biggl", "Biggr"}
_MATH_SPACES = {",": " ", ":": " ", ";": " ", " ": " ", "!": ""}
# What encloses the rows and columns of a TeX environment.
_MATH_GRIDS = {"cases": ("{", ""), "matrix": ("", ""), "pmatrix": ("(", ")"), "bmatrix": ("[", "]"), "Bmatrix": ("{", "}"), "vmatrix": ("|", "|"), "Vmatrix": ("‖", "‖")}
LITERAL_FORMULA = 'Una formula contiene un simbolo che Word non ha saputo convertire: controllala.'
LEFTOVER_MARKUP = 'Qui il testo conteneva segni di formattazione rimasti aperti: controlla che si legga bene.'
AFTER_TABLE = 8  # Points, as before a heading.


def _m(tag: str, text: str | None = None) -> OxmlElement:
    element = OxmlElement(f"m:{tag}")
    if text is not None:
        element.text = text
    return element


def _math_run(text: str, *, normal: bool = False) -> OxmlElement:
    run = _m("r")
    if normal:
        properties = _m("rPr")
        normal_text = _m("nor")
        normal_text.set(qn("m:val"), "1")
        properties.append(normal_text)
        run.append(properties)
    run.append(_m("t", text))
    return run


class _FormulaParser:
    """Small strict LaTeX parser for the equation forms used in lecture notes."""

    def __init__(self, source: str) -> None:
        # Providers sometimes double-escape LaTeX inside a JSON text field.
        # A single backslash is the actual TeX command introducer.
        # Preserve canonical substack row separators before normalizing the
        # legacy double-escaped transport. Balanced groups can contain scripts.
        value = source.strip()
        for match in reversed(list(re.finditer(r"(?<!\\)\\substack\{", value))):
            start = match.end(); end = start; depth = 1
            while end < len(value) and depth:
                if value[end] == '{': depth += 1
                elif value[end] == '}': depth -= 1
                end += 1
            if depth:
                raise PublicationError("Unclosed substack group")
            body = value[start:end-1].replace("\\\\", "MYNOTESROWSEPARATOR")
            value = value[:start] + body + value[end-1:]
        value = re.sub(r"(?<!\\)\\begin\{(" + "|".join(_MATH_GRIDS) + r")\}.*?\\end\{\1\}",
                       lambda grid: grid[0].replace("\\\\", "MYNOTESROWSEPARATOR"), value, flags=re.DOTALL)
        value = value.replace("\\\\", "\\")
        for left, right in (("$$", "$$"), ("\\[", "\\]"), ("\\(", "\\)"), ("$", "$")):
            if value.startswith(left) and value.endswith(right):
                value = value[len(left):-len(right)].strip()
                break
        self.source = value
        self.position = 0

    def parse(self) -> list[OxmlElement]:
        result = self._sequence(None)
        if self.position != len(self.source):
            raise PublicationError(f"Unsupported formula near: {self.source[self.position:]}")
        if not result:
            raise PublicationError("Formula is empty")
        return result

    def _sequence(self, stop: str | None) -> list[OxmlElement]:
        result: list[OxmlElement] = []
        plain = ""
        while self.position < len(self.source):
            char = self.source[self.position]
            if stop and char == stop:
                break
            if char == "\\":
                if plain:
                    result.append(_math_run(plain)); plain = ""
                result.extend(self._command())
                continue
            if char in "^_":
                if plain:
                    result.append(_math_run(plain)); plain = ""
                if not result:
                    raise PublicationError("A script has no base")
                base = result.pop()
                self.position += 1
                scripts: dict[str, list[OxmlElement]] = {char: self._argument()}
                if self.position < len(self.source) and self.source[self.position] in "^_" and self.source[self.position] != char:
                    other = self.source[self.position]; self.position += 1
                    scripts[other] = self._argument()
                tag = "sSubSup" if len(scripts) == 2 else ("sSup" if "^" in scripts else "sSub")
                node = _m(tag); node.append(_m("e")); node[-1].append(base)
                if "_" in scripts:
                    sub = _m("sub"); [sub.append(item) for item in scripts["_"]]; node.append(sub)
                if "^" in scripts:
                    sup = _m("sup"); [sup.append(item) for item in scripts["^"]]; node.append(sup)
                result.append(node)
                continue
            if char == "{":
                if plain:
                    result.append(_math_run(plain)); plain = ""
                result.extend(self._argument())
                continue
            if char == "}":
                break
            plain += char
            self.position += 1
        if plain:
            result.append(_math_run(plain))
        return result

    def _argument(self) -> list[OxmlElement]:
        while self.position < len(self.source) and self.source[self.position].isspace():
            self.position += 1
        if self.position >= len(self.source):
            raise PublicationError("Formula argument is missing")
        if self.source[self.position] == "{":
            self.position += 1
            value = self._sequence("}")
            if self.position >= len(self.source) or self.source[self.position] != "}":
                raise PublicationError("Unclosed formula group")
            self.position += 1
            return value
        if self.source[self.position] == "\\":
            return self._command()
        char = self.source[self.position]; self.position += 1
        return [_math_run(char)]

    def _literal_argument(self) -> str:
        """Keep words inside LaTeX text commands literal in Word equations."""
        while self.position < len(self.source) and self.source[self.position].isspace():
            self.position += 1
        if self.position >= len(self.source) or self.source[self.position] != "{":
            raise PublicationError("Formula text requires a braced argument")
        self.position += 1
        start = self.position
        depth = 1
        while self.position < len(self.source) and depth:
            if self.source[self.position] == "{":
                depth += 1
            elif self.source[self.position] == "}":
                depth -= 1
            self.position += 1
        if depth:
            raise PublicationError("Unclosed formula text")
        return self.source[start:self.position - 1]

    def _command(self) -> list[OxmlElement]:
        self.position += 1
        match = re.match(r"[A-Za-z]+", self.source[self.position:])
        if not match:
            if self.position >= len(self.source):
                raise PublicationError("Dangling formula escape")
            char = self.source[self.position]; self.position += 1
            # As plain math a space disappears: [0,1, 0,2] became [0,1,0,2].
            return [_math_run(_MATH_SPACES.get(char, char), normal=char in _MATH_SPACES)]
        name = match.group(0); self.position += len(name)
        if name in _GREEK:
            return [_math_run(_GREEK[name])]
        if name in _MATH_SYMBOLS:
            # A wide space separates two equations: as plain math it would collapse.
            return [_math_run(_MATH_SYMBOLS[name], normal=name in {"quad", "qquad"})]
        if name in _MATH_LAYOUT:
            return []
        if name in {"left", "right"}:
            # Delimiter size is layout only; retain the following delimiter as
            # editable math, except TeX's explicit invisible delimiter.
            if self.source[self.position:self.position + 1] == ".":
                self.position += 1
            return []
        if name in _MATH_ACCENTS:
            accent = _m("acc"); properties = _m("accPr")
            character = _m("chr"); character.set(qn("m:val"), _MATH_ACCENTS[name])
            properties.append(character); accent.append(properties)
            expression = _m("e")
            for item in self._argument(): expression.append(item)
            accent.append(expression)
            return [accent]
        if name == "mathcal":
            items = self._argument()
            for item in items:
                for run in item.iter(qn("m:r")):
                    properties = run.find(qn("m:rPr"))
                    if properties is None:
                        properties = _m("rPr"); run.insert(0, properties)
                    script = _m("scr"); script.set(qn("m:val"), "script")
                    properties.append(script)
            return items
        if name in {"frac", "dfrac", "tfrac", "binom"}:
            numerator, denominator = self._argument(), self._argument()
            fraction = _m("f"); num, den = _m("num"), _m("den")
            if name == "binom":
                properties = _m("fPr"); kind = _m("type"); kind.set(qn("m:val"), "noBar")
                properties.append(kind); fraction.append(properties)
            [num.append(item) for item in numerator]; [den.append(item) for item in denominator]
            fraction.append(num); fraction.append(den)
            if name == "binom":
                delimiter = _m("d"); properties = _m("dPr")
                for tag, value in (("begChr", "("), ("endChr", ")")):
                    character = _m(tag); character.set(qn("m:val"), value); properties.append(character)
                delimiter.append(properties); expression = _m("e"); expression.append(fraction); delimiter.append(expression)
                return [delimiter]
            return [fraction]
        if name == "sqrt":
            rad = _m("rad"); props = _m("radPr"); degree = _m("deg")
            order = re.match(r"\s*\[([^\[\]]+)\]", self.source[self.position:])
            if order:  # A cube root is not a square root of "[3]x".
                self.position += order.end()
                [degree.append(item) for item in _FormulaParser(order[1]).parse()]
            else:
                hide = _m("degHide"); hide.set(qn("m:val"), "1"); props.append(hide)
            rad.append(props); rad.append(degree); expression = _m("e")
            [expression.append(item) for item in self._argument()]; rad.append(expression)
            return [rad]
        if name in {"sum", "prod"}:
            # Word displays empty placeholders for an nary element without a
            # full expression. A symbol with native scripts stays editable and
            # renders correctly even when the model omits summation limits.
            return [_math_run("∑" if name == "sum" else "∏")]
        if name == "substack":
            array = _m("eqArr")
            for row in self._literal_argument().split("MYNOTESROWSEPARATOR"):
                expression = _m("e")
                for item in _FormulaParser(row).parse(): expression.append(item)
                array.append(expression)
            return [array]
        if name in {"operatorname", "text", "textrm", "textbf", "textit", "texttt", "mbox"}:
            return [_math_run(re.sub(r"\\([_%&#$])", r"\1", self._literal_argument()).replace("--", "–"), normal=True)]
        if name == "mathbb":
            items = self._argument()
            for item in items:
                for run in item.iter(qn("m:r")):
                    properties = run.find(qn("m:rPr"))
                    if properties is None:
                        properties = _m("rPr")
                        run.insert(0, properties)
                    script = _m("scr"); script.set(qn("m:val"), "double-struck")
                    style = _m("sty"); style.set(qn("m:val"), "p")
                    properties.append(script); properties.append(style)
                    # E/P script styling is ignored by some renderers; Unicode
                    # math letters keep the same notation and remain editable.
                    exceptions = {"C": "ℂ", "H": "ℍ", "N": "ℕ", "P": "ℙ", "Q": "ℚ", "R": "ℝ", "Z": "ℤ"}
                    text = run.find(qn("m:t"))
                    if text is not None and text.text:
                        text.text = "".join(
                            exceptions.get(char, chr(0x1D538 + ord(char) - ord("A"))) if "A" <= char <= "Z"
                            else chr(0x1D552 + ord(char) - ord("a")) if "a" <= char <= "z"
                            else chr(0x1D7D8 + ord(char) - ord("0")) if "0" <= char <= "9"
                            else char for char in text.text
                        )
            return items
        if name == "begin" and (grid := re.match(r"\{(\w+)\}(.*?)\\end\{\1\}", self.source[self.position:], flags=re.DOTALL)) and grid[1] in _MATH_GRIDS:
            self.position += grid.end()
            rows = [row.split("&") for row in grid[2].split("MYNOTESROWSEPARATOR") if row.strip()]
            matrix = _m("m")
            for row in rows:
                line = _m("mr"); matrix.append(line)
                for cell in row + [""] * (max(map(len, rows)) - len(row)):
                    expression = _m("e"); line.append(expression)
                    for item in _FormulaParser(cell).parse() if cell.strip() else (): expression.append(item)
            if not any(_MATH_GRIDS[grid[1]]):
                return [matrix]
            delimiter = _m("d"); properties = _m("dPr"); delimiter.append(properties)
            for tag, value in zip(("begChr", "endChr"), _MATH_GRIDS[grid[1]]):
                character = _m(tag); character.set(qn("m:val"), value); properties.append(character)
            delimiter.append(_m("e")); delimiter[-1].append(matrix)
            return [delimiter]
        if name in {"mathrm", "mathbf", "mathit", "mathsf", "mathtt", "boldsymbol", "bm", "boxed", "underline"}:
            return self._argument()
        error = PublicationError(f"Unsupported formula command: \\{name}")
        if name in {"begin", "end"}:
            raise error  # The layout of an unknown environment cannot be kept piece by piece.
        degrade(error, 'formula', LITERAL_FORMULA)
        return [_math_run("\\" + name, normal=True)]


def _equation(formula: str) -> list[OxmlElement]:
    aligned = re.fullmatch(r"\\begin\{(aligned|gathered)\}(.*?)\\end\{\1\}", formula.strip(), flags=re.DOTALL)
    if not aligned:
        return _FormulaParser(formula).parse()
    # Preserve multiline provider equations as editable Word equations.
    # TeX alignment markers control placement, not mathematical content.
    array = _m("eqArr")
    for row in aligned.group(2).split("\\\\"):
        expression = _m("e")
        for item in _FormulaParser(row.replace("&", "")).parse():
            expression.append(item)
        array.append(expression)
    return [array]


def append_equation(document: Document, formula: str) -> None:
    try:
        items = _equation(formula)
    except PublicationError as error:
        degrade(error, 'formula', LITERAL_FORMULA)
        items = None
    paragraph = document.add_paragraph(style="MyNotes Body" if "MyNotes Body" in document.styles else None)
    if items is None:
        paragraph.add_run(formula)
        return
    math_para = _m("oMathPara"); math = _m("oMath")
    for item in items:
        math.append(item)
    math_para.append(math); paragraph._p.append(math_para)


def _marker(document: Document, value: str, *, page_break_before: bool = False) -> None:
    paragraph = document.add_paragraph(style="MyNotes Body" if "MyNotes Body" in document.styles else None); run = paragraph.add_run(value)
    run.font.hidden = True; run.font.size = Pt(1)
    paragraph.paragraph_format.space_before = Pt(0)
    paragraph.paragraph_format.space_after = Pt(0)
    paragraph.paragraph_format.line_spacing = Pt(1)
    paragraph.paragraph_format.page_break_before = page_break_before


_plain = etree.XPath("string()", smart_strings=False)
_LEGACY_LESSON_MARK = re.compile(
    r'\[([A-Z][A-Z0-9-]*)-(START|END) course=([A-Z0-9]+) lecture=([A-Z0-9]+-L\d+) revision=([^ ]+) created=([^\]]+)\]'
)


def _marker_text(plain: str, item: Any) -> str:
    """The text of a paragraph that may hold a marker, and nothing for one without the letters of its first word.

    python-docx puts the text of a paragraph together again at every step of `itertext`: too slow for each one of a course Word.
    """
    return "".join(item.itertext()) if all(letter in plain for letter in "YMNOTES") else ""


def _boundaries(document: Document, lecture_id: str) -> tuple[int, int] | None:
    children = list(document._body._element)
    plain = [_plain(item) for item in children]
    marked = [(index, _marker_text(text, children[index])) for index, text in enumerate(plain)]
    starts = [index for index, text in marked if f"MYNOTES START {lecture_id}" in text]
    ends = [index for index, text in marked if f"MYNOTES END {lecture_id}" in text]
    # Older note tools used hidden, fully scoped START/END metadata. Accept
    # only the exact paired grammar; a visible quote or a course title is not
    # a writable lesson boundary. Never infer sections from headings alone.
    legacy = []
    code = lecture_id.rsplit('-L', 1)[0]
    for index, item in enumerate(children):
        if item.tag != qn('w:p') or '[' not in plain[index]:
            continue
        text = ''.join(item.xpath('.//w:t/text()'))
        match = _LEGACY_LESSON_MARK.fullmatch(text)
        if not match or match[3] != code or match[4] != lecture_id:
            continue
        runs = item.findall('.//' + qn('w:r'))
        if not runs or any(run.find('./' + qn('w:rPr') + '/' + qn('w:vanish')) is None
                           or run.find('./' + qn('w:rPr') + '/' + qn('w:vanish')).get(qn('w:val')) in {'0','false','off'} for run in runs):
            raise PublicationError('Historical lesson markers are not hidden, verified boundaries')
        legacy.append((index, match[1], match[2], match[5]))
    if legacy:
        if starts or ends or len(legacy) != 2 or legacy[0][2] != 'START' or legacy[1][2] != 'END' or legacy[0][1] != legacy[1][1] or legacy[0][3] != legacy[1][3]:
            raise PublicationError('Historical lesson boundaries are missing, duplicated or ambiguous')
        return legacy[0][0], legacy[1][0]
    if not starts and not ends:
        return None
    if len(starts) != 1 or len(ends) != 1 or starts[0] >= ends[0]:
        raise PublicationError("Existing lecture boundaries are missing, duplicated or ambiguous")
    return starts[0], ends[0]


def _slide_title(pack: dict[str, Any], identifier: str) -> str:
    source = next((row for row in pack.get('evidence', []) if row.get('id') == identifier), {})
    lines = [line.strip() for line in str(source.get('content') or source.get('text') or '').splitlines()]
    return next((line for line in lines if 3 < len(line) <= 90 and re.search(r'[^\W\d_]{3}', line)), '')


def _append_visual(document: Document, visual: dict[str, Any], decision: dict[str, Any], *, language: str = "en") -> None:
    image = Path(str(visual.get("image_path", ""))).expanduser()
    if not image.is_file():
        raise PublicationError(f"Selected visual is missing: {image}")
    paragraph = document.add_paragraph(style="MyNotes Body"); paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    paragraph.paragraph_format.space_before = Pt(6)
    paragraph.paragraph_format.keep_with_next = True
    width, figure = min(Inches(5.4), _usable_width(document)), figure_of(Path(visual.get("original_image_path") or image), image)
    if figure:
        from PIL import Image
        with Image.open(image) as slide, Image.open(figure) as alone:
            width = int(width * min(1, alone.width / slide.width))  # As sharp as the whole slide would be.
    paragraph.add_run().add_picture(str(figure or image), width=width)
    caption = document.add_paragraph(style="MyNotes Caption")
    caption.paragraph_format.keep_with_next = False
    page = f", {label('page', language)} {visual['page']}" if visual.get("page") is not None else ""
    source_name = Path(str(visual.get("source_file") or image.name)).name
    reason = decision.get('reason') or label('course_figure', language)
    caption.add_run(f"{label('figure', language)} — {reason} ({source_name}{page})")


def _usable_width(document: Document) -> int:
    """What fits in every section: a lesson is written at the end and then moved to its place."""
    gutter_at_top = document.settings.element.find(qn("w:gutterAtTop"))
    vertical = gutter_at_top is not None and gutter_at_top.get(qn("w:val")) not in {"0", "false", "off"}
    return min((section.page_width or Cm(21)) - (section.left_margin or 0) - (section.right_margin or 0)
               - (0 if vertical else section.gutter or 0) for section in document.sections)


def _append_rows(document: Document, rows: list[list[str]]) -> None:
    if not rows:
        return
    if (not isinstance(rows, list) or any(not isinstance(row, (list, tuple)) or not row
                                        or any(not isinstance(cell, str) for cell in row) for row in rows)):
        raise PublicationError("Word table needs non-empty rows of text")
    width = len(rows[0])
    if any(len(row) != width for row in rows):
        raise PublicationError("Word table rows must have the same number of cells; no missing cells were inferred")
    if any(_formatting_residue(cell, inline_supported=True) for row in rows for cell in row):
        degrade(PublicationError("Word table cell contains unresolved Markdown or escaped newlines"), 'markup', LEFTOVER_MARKUP)
        rows = [[_without_residue(cell).replace("\n", " ") for cell in row] for row in rows]
    table = document.add_table(rows=len(rows), cols=width)
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    available = _usable_width(document)
    if available <= 0:
        raise PublicationError("Word section has no usable width for a table")
    table.autofit = False
    available_twips = available // 635
    column_width = (available_twips // width) * 635
    for column in table.columns:
        column.width = column_width
    table_width = table._tbl.tblPr.find(qn("w:tblW"))
    table_width.set(qn("w:type"), "dxa")
    table_width.set(qn("w:w"), str(available_twips))
    repeat_header = OxmlElement("w:tblHeader")
    table.rows[0]._tr.get_or_add_trPr().append(repeat_header)
    for row_index, row in enumerate(rows):
        table.rows[row_index]._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
        for column_index, value in enumerate(row):
            cell = table.cell(row_index, column_index)
            cell.width = column_width
            _append_inline(cell.paragraphs[0], str(value))
            for paragraph in cell.paragraphs:
                paragraph.style = document.styles["MyNotes Body"]
                for run in paragraph.runs:
                    if run.style.name == "Termine tecnico":
                        continue
                    if width >= 6:
                        run.font.size = Pt(8)
                    elif width >= 4:
                        run.font.size = Pt(9)
                    if row_index == 0 and run.style.name != "Termine tecnico":
                        run.bold = True


def _key_terms(blocks: list[dict[str, Any]]) -> tuple[str, ...]:
    """Use declared terms as a per-lecture vocabulary, never a hard-coded course list."""
    declared: set[str] = set()
    for block in blocks:
        for value in (block.get("text", ""), block.get("answer", ""), *block.get("items", [])):
            declared.update(match.group(1).strip() for match in re.finditer(r"\[\[term:([^\]]+)\]\]", str(value)))
    return tuple(sorted(declared, key=len, reverse=True))


_TEX_PAIR = re.compile(r"\\{1,2}\(.+?\\{1,2}\)|\\{1,2}\[.+?\\{1,2}\]")


def _inline_math_tokens(line: str) -> list[str]:
    """Find TeX delimiters without consuming currency signs or escaped dollars.

    Numeric currency can precede a real inline equation. Rejected openings are
    skipped one at a time so the following equation's opening stays available.
    The unambiguous TeX pairs are always equations.
    """
    tokens: list[str] = []
    cursor = 0
    while cursor < len(line):
        opening = line.find("$", cursor)
        paired = _TEX_PAIR.search(line, cursor)
        if paired and (opening < 0 or paired.start() < opening):
            tokens.append(paired.group())
            cursor = paired.end()
            continue
        if opening < 0:
            break
        if opening and line[opening - 1] == "\\":
            cursor = opening + 1
            continue
        after = line[opening + 1:opening + 2]
        if opening and line[opening - 1].isdigit() and not (after.isalnum() or after in {"$", "\\", "(", "{"}):
            cursor = opening + 1  # "100$ e 200$": money written after the number.
            continue
        delimiter = "$$" if line.startswith("$$", opening) else "$"
        content = opening + len(delimiter)
        closing = content
        while True:
            closing = line.find(delimiter, closing)
            if closing < 0 or closing == 0 or line[closing - 1] != "\\":
                break
            closing += len(delimiter)
        if closing < 0:
            break
        body = line[content:closing].strip()
        numeric = bool(re.match(r"\d", body))
        next_character = line[closing + len(delimiter):closing + len(delimiter) + 1]
        mathematics = bool(re.search(r"\\(?:[A-Za-z]+|[%,])|[+*/=<>^_-]|\{,\}", body))  # No price is written 1{,}7 or 16\,777.
        simple = bool(re.fullmatch(r"[\w.,]+|\d[\d\s.,;]*\d", line[content:closing]))
        # Four plain words in a row are a sentence between two dollar signs.
        prose = bool(re.search(r"(?<![\\\w])[^\W\d_]{2,}(?:\s+[^\W\d_]{2,}){3,}", re.sub(r"\\[A-Za-z]+\{[^{}]*\}", "", body)))
        # "$x + $y$" opens again there; in "$R =$ revenue" and "$100-84=$ Rs. 16" the sentence goes on with words.
        # "Sell at $10-12, so cost <$ 9" is two prices with words between them.
        calculation = re.match(r"\d[^$]*(?:[-+*/×÷]|\\[a-z]+).*[=<>]$", line[content:closing]) and not re.search(r"(?<![\\\w])[^\W\d_]{2,}", body)
        incomplete = bool(re.search(r"(?<!\^)[+*/=<>_-]\s*$", body)) and not (
            (calculation or re.match(r"[^\s\d].*[=<>]$", line[content:closing])) and not re.match(r"[\w\\({$]", next_character))
        # "$250$M" is a number and its unit; in "$5 and $10M" the second sign opens another price.
        currency = numeric and (next_character.isalnum() and not (simple and next_character.isalpha()) or not (mathematics or simple))
        if delimiter == "$" and (not body or currency or incomplete or prose or "\n" in body or _TEX_PAIR.search(body)):
            cursor = opening + 1
            continue
        tokens.append(line[opening:closing + len(delimiter)])
        cursor = closing + len(delimiter)
    return tokens


# A sentence that opens with a marked term arrived as "buffer stock protects": the marker hides from the writer that it is a first word.
# Only plain words: eBay, p-value and x stay as they are.
_FIRST_TERM = re.compile(r"^(\s*\**\[\[term:)([^\W\d_A-Z])(?=[^\W\d_A-Z]{2,}(?:[\s\]]|-))")
_NEXT_TERM = re.compile(r"((?<=[^\W\d_]{2}[.!?]\s)\**\[\[term:)([^\W\d_A-Z])(?=[^\W\d_A-Z]{2,}(?:[\s\]]|-))")
_SHORTENED = re.compile(r"\b(?:es|ecc|cfr|vs|al|etc|approx|ca|pag|cap|fig|eq|art|sez|sec|ch|pp|dott|prof|dr|mr|ms)\.\s$", re.IGNORECASE)


def _append_inline(paragraph: Any, line: str, key_terms: tuple[str, ...] = ()) -> None:
    """Accent declared technical terms on recurring narrative uses."""
    if not "".join(paragraph._p.itertext()).strip():
        line = _FIRST_TERM.sub(lambda found: found[1] + found[2].upper(), line, count=1)
    line = _NEXT_TERM.sub(lambda found: found[0] if _SHORTENED.search(line, 0, found.start()) else found[1] + found[2].upper(), line)
    # An acronym is a term only in capitals: "AI" is not the Italian word "ai".
    names = "|".join(re.escape(term) if term.isupper() else f"(?i:{re.escape(term)})" for term in key_terms)
    term_pattern = re.compile(rf"(?<!\w)(?:{names})(?!\w)") if key_terms else None

    def append_plain(value: str) -> None:
        value = value.replace(r"\\$", "$" ).replace(r"\$", "$").replace(r'\"', '"')
        # "$3\\times0.50=$1.50" is money, not a formula, but nobody reads "\\times".
        value = re.sub(r"(?<=[\d)% ])\\(times|cdot|div|approx|leq|geq|le|ge|pm)(?=[\s\d($]|$)", lambda sign: _MATH_SYMBOLS[sign[1]], value)
        if not value:
            return
        # Recover only an unambiguous parenthesized bounded sum/product.
        # Code spans bypass append_plain; ordinary prose and variable names
        # must never acquire math semantics merely because they contain '_'.
        bare = re.search(r"\((?P<operator>sum|prod)(?P<body>_\{[^{}\n]+\}\^\{[^{}\n]+\}\s*[A-Za-z]\^\{[^{}\n]+\})\)", value)
        if bare:
            append_plain(value[:bare.start()] + "(")
            math = _m("oMath")
            for item in _FormulaParser("\\" + bare.group("operator") + bare.group("body")).parse():
                math.append(item)
            paragraph._p.append(math)
            append_plain(")" + value[bare.end():])
            return
        if term_pattern is None:
            paragraph.add_run(value)
            return
        cursor = 0
        for found in term_pattern.finditer(value):
            if found.start() > cursor:
                paragraph.add_run(value[cursor:found.start()])
            paragraph.add_run(found.group()).style = "Termine tecnico"
            cursor = found.end()
        if cursor < len(value):
            paragraph.add_run(value[cursor:])

    math_tokens = _inline_math_tokens(line)
    math_pattern = "|".join(re.escape(value) for value in math_tokens) or "(?!)"
    token = re.compile(
        "(?P<math>" + math_pattern + ")"
        r"|\[\[term:(?P<term>.+?)\]\]"
        r"|\*\*\*(?P<both>[^\s*](?:[^*]*[^\s*])?)\*\*\*"
        r"|(?:(?<!\s)\*\*|\*\*(?!\s))(?P<bold>.+?)\*\*"
        r"|(?<![\w*])\*(?![\s*])(?P<italic>.+?)(?<![\s*])\*(?![\w*$])"
        r"|`(?P<code>[^`]+)`"
    )
    cursor = 0
    for match in token.finditer(line):
        if match.start() > cursor:
            append_plain(line[cursor:match.start()])
        if match.group("math") is not None:
            cursor = match.end()
            try:
                items = _FormulaParser(match.group("math")).parse()
            except PublicationError as error:
                degrade(error, 'formula', LITERAL_FORMULA)
                paragraph.add_run(match.group("math"))
                continue
            math = _m("oMath")
            for item in items:
                math.append(item)
            paragraph._p.append(math)
            continue
        if match.group("both") is not None:
            first = len(paragraph.runs)
            _append_inline(paragraph, match.group("both"), key_terms)
            for nested in paragraph.runs[first:]:
                if nested.style.name != "Termine tecnico":
                    nested.bold = nested.italic = True
            cursor = match.end()
            continue
        if match.group("bold") is not None and any(marker in match.group("bold") for marker in ("$", "[[term:", "`", "*")):
            first = len(paragraph.runs)
            _append_inline(paragraph, match.group("bold"), key_terms)
            for nested in paragraph.runs[first:]:
                if nested.style.name != "Termine tecnico":
                    nested.bold = True
            cursor = match.end()
            continue
        if match.group("italic") is not None and any(marker in match.group("italic") for marker in ("$", "[[term:", "`", "**")):
            first = len(paragraph.runs)
            _append_inline(paragraph, match.group("italic"), key_terms)
            for nested in paragraph.runs[first:]:
                if nested.style.name != "Termine tecnico":
                    nested.italic = True
            cursor = match.end()
            continue
        run = paragraph.add_run(next(match.group(name) for name in ("term", "bold", "italic", "code") if match.group(name) is not None))
        is_term = match.group("term") is not None or (match.group("bold") is not None and term_pattern is not None and term_pattern.fullmatch(run.text))
        if is_term:
            run.style = "Termine tecnico"
        elif match.group("bold") is not None:
            run.bold = True
        elif match.group("italic") is not None:
            run.italic = True
        cursor = match.end()
    if cursor < len(line):
        append_plain(line[cursor:])


# What a lesson on prompts or code quotes is written as it is: there \n is two characters, not a new line.
_BOLD_MARK = re.compile(r"(?<!\s)\*\*|\*\*(?!\s)")  # With a space on both sides it is an operator: 2 ** 3.
QUOTED = re.compile(r'(`[^`\n]+`|"[^"|\n]+"|“[^”|\n]+”|«[^»|\n]+»)')


def _formatting_residue(value: str, *, inline_supported: bool = False) -> bool:
    """Recognize formatting errors without mistaking TeX or paths for escapes."""
    text = QUOTED.sub(lambda quoted: quoted[0].replace("\\n", ""), value)
    for token in _inline_math_tokens(text):
        text = text.replace(token, "x")  # A bold formula is still a pair of marks around something.
    text = re.sub(r"(?<!`)`(?!`)[^`]+`(?!`)", "", text)
    # Windows/UNC paths are literal data, not serialized paragraph breaks.
    text = re.sub(r"(?:(?<!\w)[A-Za-z]:\\|\\\\|(?<!\w)\.\.?\\)[^\s]+", "", text)
    text = re.sub(r"\\n(?:u|eq|ot|abla)\b", "", text)
    if inline_supported:
        text = re.sub(r"\[\[term:([^\]]+)\]\]", r"\1", text)
        text = re.sub(r"\*\*(.+?)\*\*", r"\1", text)
    return bool("\\n" in text or _BOLD_MARK.search(text) or "[[term:" in text
                or re.search(r"\|\s*:?-{3,}:?\s*\|", text)
                or re.search(r"(?m)^\s*\|[^|]+\|", text)
                or "```" in text)


def _without_residue(value: str) -> str:
    """Drop only unpaired marks; paired emphasis and terms still render."""
    text = "".join(part if at % 2 else re.sub(r"\\n(?!(?:u|e|eq|eg|i|ot|otin|abla|olimits)\b)", "\n", part)
                   for at, part in enumerate(QUOTED.split(value))).replace("```", "")
    if len(_BOLD_MARK.findall(text)) % 2:
        text = _BOLD_MARK.sub("", text)
    return re.sub(r"\[\[term:(?![^\[\]]+\]\])", "", text)


def _legacy_table_text(value: str) -> str:
    r"""Decode only serialized line boundaries adjacent to a pipe-table row.

    Do not globally decode backslashes: \\nu, \\neq and filesystem paths can
    be valid course content. Ambiguous malformed tables are rejected later.
    """
    protected = _inline_math_tokens(value)
    protected.extend(match.group() for match in re.finditer(
        r"(?<!`)`(?!`)[^`]+`(?!`)|(?:(?<!\w)[A-Za-z]:\\|\\\\|(?<!\w)\.\.?\\)[^\s]+", value))
    protected.extend(quoted for quoted in QUOTED.findall(value) if "\\n" in quoted)
    text = value
    for index, token in enumerate(protected):
        text = text.replace(token, f"\x00MYNOTES_LITERAL_{index}\x00")
    text = re.sub(r"(?:\\n)+(?=\s*\|)", lambda match: "\n" * (len(match.group()) // 2), text)
    text = re.sub(r"(?<=\|)(?:\\n)+", lambda match: "\n" * (len(match.group()) // 2), text)
    # Retain the common legacy sentence-break case without interpreting a TeX
    # command starting with n as a newline. Other ambiguous escapes fail QA.
    text = re.sub(r"(?<=[.!?;:])(?:\\n)+(?!u\b|eq\b|ot\b|abla\b)",
                  lambda match: "\n" * (len(match.group()) // 2), text)
    for index, token in enumerate(protected):
        text = text.replace(f"\x00MYNOTES_LITERAL_{index}\x00", token)
    return text


def _markdown_cells(line: str) -> list[str]:
    cells = re.split(r"(?<!\\)\|", line.strip()[1:-1])
    return [cell.strip().replace(r"\|", "|") for cell in cells]


def _append_text(document: Document, value: str, key_terms: tuple[str, ...] = ()) -> None:
    """Convert unambiguous legacy Markdown tables to native Word elements."""
    text = _legacy_table_text(str(value))
    lines = text.splitlines()
    index = 0
    while index < len(lines):
        line = lines[index].strip()
        if not line:
            index += 1
            continue
        if line.startswith("```") and (end := next((at for at in range(index + 1, len(lines)) if lines[at].strip() == "```"), 0)):
            code = document.add_paragraph(style="MyNotes Body").add_run("\n".join(lines[index + 1:end]))  # Spaces included.
            code.font.name = "Courier New"
            index = end + 1
            continue
        if (line.startswith("$$") and line.endswith("$$") and len(line) > 4) or (line.startswith("\\[") and line.endswith("\\]") and len(line) > 4):
            append_equation(document, line)
            index += 1
            continue
        if line.startswith("|") and line.endswith("|"):
            rows: list[list[str]] = []
            while index < len(lines) and lines[index].strip().startswith("|") and lines[index].strip().endswith("|"):
                rows.append(_markdown_cells(lines[index]))
                index += 1
            if (len(rows) < 2 or not all(re.fullmatch(r":?-{3,}:?", cell) for cell in rows[1])
                    or any(len(row) != len(rows[0]) for row in rows)):
                degrade(PublicationError("Malformed Markdown table: expected a rectangular header, separator and rows"), 'table_cells',
                        'Questa tabella era incompleta: controlla righe e colonne.')
                rows = [row for row in rows if not all(re.fullmatch(r":?-{3,}:?", cell) for cell in row)]
                width = max(map(len, rows), default=0)
                _append_rows(document, [row + [""] * (width - len(row)) for row in rows])
                continue
            _append_rows(document, [rows[0], *rows[2:]])
            continue
        if _formatting_residue(line, inline_supported=True):
            degrade(PublicationError("Paragraph contains unresolved Markdown table or escaped newlines"), 'markup', LEFTOVER_MARKUP)
            first, *following = _without_residue(line).splitlines() or [""]
            lines[index + 1:index + 1] = following
            line = first.strip()
        if line.startswith(("- ", "* ")):
            paragraph = document.add_paragraph(style="MyNotes List Bullet")
            paragraph._p.get_or_add_pPr().append(deepcopy(_list_properties(document, "List Bullet")))
            line = line[2:]
        else:
            paragraph = document.add_paragraph(style="MyNotes Body")
        # The model sometimes returns Markdown emphasis inside JSON strings.
        if len(line) > 2 and line[0] == line[-1] == "*" and "*" not in line[1:-1].replace("**", ""):
            first_run = len(paragraph.runs)
            _append_inline(paragraph, line[1:-1], key_terms)
            for run in paragraph.runs[first_run:]:
                if run.style.name != "Termine tecnico":
                    run.italic = True
        else:
            _append_inline(paragraph, line, key_terms)
        index += 1


def _heading(document: Document, text: str, level: int) -> None:
    if level not in {2, 3, 4}:
        raise PublicationError(f"Unsupported heading level: {level}")
    _append_inline(document.add_paragraph(style=f"Heading {level - 1}"), text)


def _list_properties(document: Document, name: str) -> Any:
    generated = document.styles[f"MyNotes {name}"].element.pPr
    if generated is not None and generated.numPr is not None:
        return generated.numPr
    return document.styles[name].element.pPr.numPr


def _new_numbered_list(document: Document) -> int:
    """Give each lecture overview its own Word numbering sequence."""
    numbering = document.part.numbering_part.element
    style_num = _list_properties(document, "List Number").numId.val
    existing = [item for item in numbering if item.tag == qn("w:num")]
    source = next((item for item in existing if int(item.get(qn("w:numId"))) == style_num), None)
    if source is None:
        raise PublicationError("Word numbering definition is missing")
    source_abstract_id = source.find(qn("w:abstractNumId")).get(qn("w:val"))
    abstract_definition = deepcopy(next(item for item in numbering if item.tag == qn('w:abstractNum')
                                       and item.get(qn('w:abstractNumId')) == source_abstract_id))
    abstract_id = str(max((int(item.get(qn('w:abstractNumId'))) for item in numbering if item.tag == qn('w:abstractNum')),default=-1)+1)
    abstract_definition.set(qn('w:abstractNumId'),abstract_id)
    for tag in ('nsid','tmpl'):
        element=abstract_definition.find(qn('w:'+tag))
        if element is not None:element.set(qn('w:val'),uuid.uuid4().hex[:8].upper())
    for linked_style in list(abstract_definition.iter(qn('w:pStyle'))):
        linked_style.getparent().remove(linked_style)
    # Word requires every abstract definition before all concrete instances.
    numbering.insert(next((i for i,item in enumerate(numbering) if item.tag==qn('w:num')),len(numbering)),abstract_definition)
    number_id = max((int(item.get(qn("w:numId"))) for item in existing), default=0) + 1
    number = OxmlElement("w:num"); number.set(qn("w:numId"), str(number_id))
    abstract = OxmlElement("w:abstractNumId"); abstract.set(qn("w:val"), abstract_id)
    override = OxmlElement("w:lvlOverride"); override.set(qn("w:ilvl"), "0")
    start = OxmlElement("w:startOverride"); start.set(qn("w:val"), "1")
    override.append(start); number.append(abstract); number.append(override); numbering.append(number)
    return number_id


def _set_numbered_item(paragraph: Any, number_id: int) -> None:
    properties = paragraph._p.get_or_add_pPr()
    numbering = OxmlElement("w:numPr")
    level = OxmlElement("w:ilvl"); level.set(qn("w:val"), "0")
    number = OxmlElement("w:numId"); number.set(qn("w:val"), str(number_id))
    numbering.append(level); numbering.append(number); properties.append(numbering)


def _lesson_heading(lecture_id: str, title: str, *, language: str = "en") -> str:
    match = re.search(r"-L0*(\d+)$", lecture_id, flags=re.IGNORECASE)
    if not match:
        return title.strip()
    lesson_number = int(match.group(1))
    clean_title = re.sub(r"^\s*(?:lecture|lezione|cours|clase|vorlesung)\s+\d+\s*[:\-–—]\s*", "", title, flags=re.IGNORECASE).strip()
    name = f"{label('lesson', language)} {lesson_number}"
    return f"{name}{' : ' if word_language.language_of(language) == 'fr' else ': '}{clean_title}" if clean_title else name


def _display_source_citations(text: str, evidence_ids: list[str]) -> str:
    """Keep technical source IDs in metadata, removing only exact cited lists."""
    known = set(evidence_ids)
    protected = ['`[^`]*`', *[re.escape(value) for value in _inline_math_tokens(text)]]
    pattern = '|'.join(protected) + r'|[ \t]*\((?P<ids>[STHW]\d+(?:\s*[,;–—-]\s*[STHW]\d+)*)\)'
    return re.sub(pattern, lambda m: '' if m['ids'] and set(re.findall(r'[STHW]\d+', m['ids'])) <= known else m[0], text)


def _append_plain(document: Document, block: dict[str, Any]) -> None:
    """The words of a block whose layout failed, without any interpretation."""
    values = [*(block.get(field) for field in ('label', 'question', 'text', 'answer', 'expression')), *(block.get('items') or []),
              *(' | '.join(map(str, row)) for row in block.get('rows') or [] if isinstance(row, (list, tuple)))]
    for value in values:
        if value:
            document.add_paragraph(str(value), style="MyNotes Body")


def _space_after_tables(document: Document, first: int) -> None:
    """A table has no space of its own below it: the text after it touched its last line."""
    nodes = list(document._body._element)[first:]
    for table, node in zip(nodes, nodes[1:]):
        if table.tag == qn("w:tbl") and node.tag == qn("w:p"):
            paragraph = Paragraph(node, document._body)
            if not paragraph.style.name.startswith(("Heading", "MyNotes Question")):  # These have theirs, or the one of the student's Word.
                paragraph.paragraph_format.space_before = Pt(AFTER_TABLE)


def append_note_blocks(document: Document, notes: dict[str, Any], pack: dict[str, Any], *, language: str = "en", recap_language: str = "it") -> None:
    """Shared native Word narrative renderer for lectures and standalone study guides."""
    visuals = {str(item.get("evidence_id")): item for item in pack.get("visuals", [])}
    decisions = {str(item.get("evidence_id")): item for item in notes.get("visual_decisions", [])}
    blocks = notes.get("blocks") or []
    if blocks:
        key_terms = _key_terms(blocks)
        qa_heading_added = False
        first_node = len(document._body._element) - len(document._body._element.findall(qn("w:sectPr")))
        def render(block):
            nonlocal qa_heading_added
            kind = block["kind"]
            if kind in {"bullets", "table"} and block.get("text") and block["text"] != block.get("label"):
                _append_text(document, block["text"], key_terms)  # The writer's own introduction.
                document.paragraphs[-1].paragraph_format.keep_with_next = True
            if kind == "overview":
                _heading(document, label('overview', language), 3)
                number_id = _new_numbered_list(document)
                for item in block["items"]:
                    paragraph = document.add_paragraph(style="MyNotes List Number")
                    _set_numbered_item(paragraph, number_id)
                    _append_inline(paragraph, str(item))
                    for run in paragraph.runs:
                        if run.style.name != "Termine tecnico":
                            run.bold = True
            elif kind == "heading":
                _heading(document, block["text"], int(block["level"]))
            elif kind in {"paragraph", "recap"}:
                if kind == "recap":
                    _heading(document, word_language.recap_heading(language, recap_language), 3)
                first_paragraph = len(document._body._element.p_lst)
                _append_text(document, block["text"], key_terms)
                if kind == "recap":
                    recap_paragraphs = document.paragraphs[first_paragraph:]
                    for paragraph in recap_paragraphs[:-1]:
                        paragraph.paragraph_format.keep_with_next = True
                    if recap_paragraphs:
                        recap_paragraphs[-1].paragraph_format.keep_together = True
            elif kind == "bullets":
                for item in block["items"]:
                    _append_text(document, "- " + re.sub(r"^\s*[-*•]\s+", "", str(item)), key_terms)
            elif kind == "qa":
                if not qa_heading_added:
                    _heading(document, label('questions', language), 3)
                    qa_heading_added = True
                question = document.add_paragraph(style="MyNotes Question")
                question.paragraph_format.keep_with_next = True
                _append_inline(question, str(block["question"]))
                _append_text(document, str(block["answer"]), key_terms)
            elif kind == "table":
                if block.get("label"):
                    _append_text(document, block["label"])
                    document.paragraphs[-1].paragraph_format.keep_with_next = True
                _append_rows(document, block["rows"])
            elif kind == "formula":
                if block.get("label"):
                    _append_text(document, block["label"])
                    document.paragraphs[-1].paragraph_format.keep_with_next = True
                append_equation(document, str(block["expression"]))
            elif kind == "visual":
                identifier = str(block["visual_id"])
                if identifier not in visuals or decisions.get(identifier, {}).get("decision") != "include":
                    raise PublicationError("Ordered visual is unavailable or not approved")
                # The decision's reason is a note between the model and MyNotes, never a
                # caption: without one, the title written on the slide says what it is.
                _append_visual(document, visuals[identifier], {**decisions[identifier],
                    'reason': block.get('text') or _slide_title(pack, identifier)}, language=language)
        for original_block in blocks:
            first_rendered_paragraph=len(document._body._element.p_lst)
            rendered_before = len(document._body._element)
            block = deepcopy(original_block)
            for field in ('text', 'question', 'answer'):
                if isinstance(block.get(field), str) and block['kind'] != 'formula':
                    block[field] = _display_source_citations(block[field],
                        [*block.get('evidence_ids', []), *pack.get('_render_reference_ids', [])])
            with collecting(tolerant()) as found:
                try:
                    render(block)
                except (PublicationError, KeyError, TypeError, ValueError, OSError) as error:
                    if block['kind'] == 'visual':
                        degrade(error, 'figure_missing', MISSING_FIGURE)
                    else:
                        degrade(error, 'plain_text', 'Questo passaggio è riportato come testo semplice: controllane formule e impaginazione.')
                    body = document._body._element
                    added = len(body) - rendered_before
                    end = len(body) - (1 if body[-1].tag == qn("w:sectPr") else 0)
                    for element in list(body)[end - added:end]:
                        body.remove(element)
                    _append_plain(document, block)
                comments = list(dict.fromkeys([*original_block.get('review_comments', []), *(point['reason'] for point in found)]))
            if comments:
                paragraphs=document.paragraphs[first_rendered_paragraph:]
                if not paragraphs and len(document._body._element)>rendered_before and document.tables:paragraphs=document.tables[-1].cell(0,0).paragraphs
                if not paragraphs:
                    degrade(PublicationError('A review comment has no rendered content anchor'))
                    continue
                paragraph=paragraphs[0]
                anchor=paragraph.runs[0] if paragraph.runs else paragraph.add_run('')
                for reason in comments:
                    document.add_comment(runs=[anchor],text=comment_in(language, str(reason)),author='MyNotes',initials='MN')
        _space_after_tables(document, first_node)


def _read_from_the_right(node: Any) -> None:
    """Say which paragraphs are in Arabic, Hebrew…: Word would start them from the left, with the final point at the wrong end."""
    def side(texts):
        return next((kind != "L" for text in texts for kind in map(bidirectional, text.text or "") if kind in {"L", "R", "AL"}), False)
    for paragraph in node.iter(qn("w:p")):
        if not side(paragraph.iter(qn("w:t"))):
            continue
        paragraph.get_or_add_pPr().insert_element_before(OxmlElement("w:bidi"), "w:adjustRightInd", "w:snapToGrid", "w:spacing", "w:ind",
                                                         "w:contextualSpacing", "w:mirrorIndents", "w:suppressOverlap", "w:jc", "w:outlineLvl", "w:rPr", "w:sectPr")
        for run in paragraph.iter(qn("w:r")):
            if any(kind in {"R", "AL"} for text in run.iter(qn("w:t")) for kind in map(bidirectional, text.text or "")):
                properties = run.get_or_add_rPr()
                for mark in ("b", "i"):  # Right-to-left letters have marks of their own.
                    if (found := properties.find(qn(f"w:{mark}"))) is not None:
                        found.addnext(OxmlElement(f"w:{mark}Cs"))
                properties.append(OxmlElement("w:rtl"))


def _append_block(document: Document, notes: dict[str, Any], pack: dict[str, Any], *, page_break_before: bool = False, language: str = "en", recap_language: str = "it") -> None:
    lecture_id = notes["lecture_id"]
    before = len(document._body._element) - len(document._body._element.findall(qn("w:sectPr")))
    _marker(document, f"MYNOTES START {lecture_id}", page_break_before=page_break_before)
    _heading(document, _lesson_heading(lecture_id, str(notes["title"]), language=language), 2)
    visuals = {str(item.get("evidence_id")): item for item in pack.get("visuals", [])}
    decisions = {str(item.get("evidence_id")): item for item in notes.get("visual_decisions", [])}
    if notes.get("blocks"):
        append_note_blocks(document, notes, pack, language=language, recap_language=recap_language)
    else:
        if notes.get("summary"):
            _append_text(document, notes["summary"])
        if notes.get("bullets"):
            _heading(document, label('key_points', language), 3)
            for bullet in notes["bullets"]:
                _append_text(document, f"- {bullet}")
        for section in notes.get("sections", []):
            _heading(document, section["heading"], int(section["level"]))
            if section.get("body"):
                _append_text(document, section["body"])
            for bullet in section.get("bullets", []):
                _append_text(document, f"- {bullet}")
        _append_rows(document, notes.get("table", []))
        formulas = list(notes.get("formulas", []))
        if notes.get("formula") and all(item.get("expression") != notes["formula"] for item in formulas):
            formulas.insert(0, {"label": "Formula", "expression": notes["formula"]})
        if formulas:
            _heading(document, label('formulas', language), 3)
            for item in formulas:
                if item.get("label"):
                    _append_text(document, str(item["label"]))
                append_equation(document, str(item["expression"]))
        for identifier, decision in decisions.items():
            if decision.get("decision") == "include":
                visual = visuals.get(identifier)
                if not visual:
                    raise PublicationError("Selected visual does not exist in the source pack")
                _append_visual(document, visual, decision, language=language)
    _marker(document, f"MYNOTES END {lecture_id}")
    for node in list(document._body._element)[before:]:
        _read_from_the_right(node)


def _profile_color(value: str, fallback: str) -> RGBColor:
    try:
        return RGBColor.from_string(value.lstrip("#"))
    except (TypeError, ValueError):
        return RGBColor.from_string(fallback)


def _numbering(document: Document) -> Any:
    """The numbering definitions. A Word of LibreOffice, Pages or TextEdit without a list has none, and python-docx cannot add them."""
    if not any(rel.reltype == RT.NUMBERING for rel in document.part.rels.values()):
        part = NumberingPart(document.part.package.next_partname("/word/numbering%d.xml"), CT.WML_NUMBERING, OxmlElement("w:numbering"), document.part.package)
        document.part.relate_to(part, RT.NUMBERING)
    return document.part.numbering_part.element


def _ensure_template_styles(document: Document, preserve: set[str]) -> set[str]:
    """Import absent base styles/numbering into a candidate, never its original: the names of the lists it had to draw.

    Existing cumulative documents may come from older/localized Word exports
    without List Number/List Bullet. Remap imported numbering IDs so existing
    paragraphs retain their own definitions.
    """
    template = Document(str(files("mynotes").joinpath("resources/base-template.docx")))
    style_ids, named = {s.style_id for s in document.styles}, {}
    for style in document.styles:  # Read once: python-docx looks through all of them for every name.
        named.setdefault(style.name, style.style_id)
    mapping = {}; missing = []
    for style in template.styles:
        if style.name in named:
            mapping[style.style_id] = named[style.name]
        else:
            identifier = style.style_id
            while identifier in style_ids: identifier = "MyNotesBase" + identifier
            style_ids.add(identifier);mapping[style.style_id] = identifier
            missing.append(style)
    numbering = _numbering(document)
    source_numbering = template.part.numbering_part.element
    num_map = {}; abstract_map = {}
    def number(old_id):
        if old_id in num_map:return num_map[old_id]
        source = next(n for n in source_numbering if n.tag==qn('w:num') and n.get(qn('w:numId'))==old_id)
        abstract_id = source.find(qn('w:abstractNumId')).get(qn('w:val'))
        if abstract_id not in abstract_map:
            abstract = deepcopy(next(a for a in source_numbering if a.tag==qn('w:abstractNum') and a.get(qn('w:abstractNumId'))==abstract_id))
            new_abstract = str(max((int(a.get(qn('w:abstractNumId'))) for a in numbering if a.tag==qn('w:abstractNum')),default=-1)+1)
            abstract_map[abstract_id]=new_abstract;abstract.set(qn('w:abstractNumId'),new_abstract)
            for ref in abstract.iter(qn('w:pStyle')):
                ref.set(qn('w:val'),mapping.get(ref.get(qn('w:val')),ref.get(qn('w:val'))))
            numbering.insert(next((i for i,item in enumerate(numbering) if item.tag==qn('w:num')),len(numbering)),abstract)
        num = deepcopy(source);new_num=str(max((int(n.get(qn('w:numId'))) for n in numbering if n.tag==qn('w:num')),default=0)+1)
        num.set(qn('w:numId'),new_num);num.find(qn('w:abstractNumId')).set(qn('w:val'),abstract_map[abstract_id]);numbering.append(num);num_map[old_id]=new_num
        return new_num
    for style in missing:
        element=deepcopy(style.element);element.set(qn('w:styleId'),mapping[style.style_id]);element.attrib.pop(qn('w:default'),None)
        for tag in ('basedOn','next','link'):
            ref=element.find(qn('w:'+tag))
            if ref is not None:ref.set(qn('w:val'),mapping.get(ref.get(qn('w:val')),ref.get(qn('w:val'))))
        for ref in element.iter(qn('w:numId')):ref.set(qn('w:val'),number(ref.get(qn('w:val'))))
        document.styles.element.append(element)
    def drawn(num_id):
        """This list exists and says how its first level looks."""
        abstract = next((n.find(qn('w:abstractNumId')).get(qn('w:val')) for n in numbering if n.tag==qn('w:num') and n.get(qn('w:numId'))==num_id), None)
        return any(a.find(qn('w:lvl')+'/'+qn('w:lvlText')) is not None for a in numbering if a.tag==qn('w:abstractNum') and a.get(qn('w:abstractNumId'))==abstract)
    redrawn = set()
    for name in ('List Number','List Bullet'):
        style = document.styles[name]
        ppr = style.element.pPr
        numpr = ppr.numPr if ppr is not None else None
        identifier=numpr.find(qn('w:numId')) if numpr is not None else None
        if identifier is None or not drawn(identifier.get(qn('w:val'))):
            if name in preserve:
                # The student's list can inherit numbering, or intentionally
                # have none. Give the generated list its own definition.
                generated = f"MyNotes {name}"
                if generated not in document.styles:
                    document.styles.add_style(generated, WD_STYLE_TYPE.PARAGRAPH).base_style = style
                style = document.styles[generated]
                ppr = style.element.pPr
                if ppr is not None and ppr.numPr is not None and ppr.numPr.numId is not None and drawn(str(ppr.numPr.numId.val)):
                    continue
                numpr = ppr.numPr if ppr is not None else None
            else:
                redrawn.add(name)
            ppr = style.element.get_or_add_pPr()
            source=deepcopy(template.styles[name].element.pPr.numPr)
            source.numId.val=int(number(str(source.numId.val)))
            if numpr is not None:ppr.remove(numpr)
            ppr.append(source)
    return redrawn


GUEST = "MyNotes Guest"
_LESSON_MARK = re.compile(r"MYNOTES START [A-Z0-9]+-L\d|\[[A-Z][A-Z0-9-]*-START course=")


def is_students(document: Document) -> bool:
    """A Word the student had before MyNotes, which adds its lessons to it: the pages, titles and lists keep their look.

    The answer stays in the file, as an unused hidden style: it is the same after an undo, a copy or a move.
    """
    # "MyNotes Body" alone says nothing: it also comes with a passage pasted from a lesson.
    return GUEST in {style.name for style in document.styles} or _written(document) and not any(
        _LESSON_MARK.search(_marker_text(_plain(item), item) or _plain(item)) for item in document._body._element)


def _written(document: Document) -> bool:
    body = document._body._element
    return next(body.iter(qn("w:drawing"), qn("w:pict"), qn("m:oMath")), None) is not None or bool(_plain(body).strip())


def _configure_document(document: Document, profile: dict[str, Any], *, set_page_layout: bool = False) -> None:
    """Give a Word the study design and the native heading hierarchy.

    A new Word gets everything. One that is there keeps the look it has, and gets only the styles it lacks.
    """
    for page in document._body._element.iter(qn("w:pgMar"), qn("w:pgSz")):  # Google Docs writes 850.3937007874016: no program here reads it.
        for key, value in page.attrib.items():
            if re.fullmatch(r"-?\d+\.\d+", value):
                page.set(key, str(round(float(value))))
    for kind, name in ((WD_STYLE_TYPE.PARAGRAPH, "Normal"), (WD_STYLE_TYPE.CHARACTER, "Default Paragraph Font")):
        if document.styles.default(kind) is None:  # LibreOffice does not say which it is, in a Word made from an ODT.
            style = document.styles[name] if name in document.styles else document.styles.add_style(name, kind)
            style._element.set(qn("w:default"), "1")
    guest = not set_page_layout and is_students(document)
    names = {style.name for style in document.styles}
    new = set_page_layout or "MyNotes Body" not in names and not _written(document)
    redrawn = _ensure_template_styles(document, names if guest else set())
    there = set() if new else names - redrawn
    def named_style(name: str, base: str) -> Any:
        if name in document.styles:
            return document.styles[name]
        result = document.styles.add_style(name, WD_STYLE_TYPE.PARAGRAPH)
        result.base_style = document.styles[base]
        return result

    def named_character_style(name: str) -> Any:
        if name in document.styles:
            return document.styles[name]
        return document.styles.add_style(name, WD_STYLE_TYPE.CHARACTER)

    def set_font_family(style: Any, family: str) -> None:
        if guest:
            return  # The lessons are written in the font of the document they join.
        style.font.name = family
        fonts = style._element.get_or_add_rPr().rFonts
        if fonts is not None:
            for attribute in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "csTheme", "cstheme"):
                fonts.attrib.pop(qn(f"w:{attribute}"), None)
            fonts.set(qn("w:eastAsia"), family)
            fonts.set(qn("w:cs"), family)

    body_font = str(profile.get("body_font", "Aptos"))
    heading_font = str(profile.get("heading_font", "Aptos Display"))
    if guest and GUEST not in names:
        mark = document.styles.add_style(GUEST, WD_STYLE_TYPE.PARAGRAPH)
        mark.hidden, mark.quick_style = True, False
    body = named_style("MyNotes Body", "Normal")
    if "MyNotes Body" not in there:
        set_font_family(body, body_font)
        if not guest:
            body.font.size = Pt(float(profile.get("body_pt", 11)))
        body.paragraph_format.space_after = Pt(float(profile.get("body_after_pt", 3)))
        body.paragraph_format.line_spacing = float(profile.get("body_line_spacing", 1.15))
    if "Termine tecnico" not in there:
        term = named_character_style("Termine tecnico")
        set_font_family(term, body_font)
        term.font.bold = True
        term.quick_style = True
        term.hidden = False
        term.unhide_when_used = True
        term.priority = 20
        term.font.color.rgb = _profile_color(str(profile.get("accent_color", "ED7D31")), "ED7D31")
    heading_color = _profile_color(str(profile.get("heading_color", "0F4761")), "0F4761")
    for level, point_size in ((2, "lesson_heading_pt"), (3, "section_heading_pt"), (4, "subsection_heading_pt")):
        style = document.styles[f"Heading {level - 1}"]
        if style.name in there:
            continue
        set_font_family(style, heading_font)
        style.font.size = Pt(float(profile.get(point_size, {2: 16, 3: 14, 4: 12}[level])))
        style.font.bold = True
        style.font.italic = False
        style.font.color.rgb = heading_color
        style.paragraph_format.space_before = Pt(float(profile.get("heading_before_pt", 8)))
        style.paragraph_format.space_after = Pt(float(profile.get("heading_after_pt", 4)))
        style.paragraph_format.keep_with_next = True
        properties = style._element.get_or_add_pPr()
        outline = properties.find(qn("w:outlineLvl"))
        if outline is None:
            outline = OxmlElement("w:outlineLvl")
            properties.append(outline)
        outline.set(qn("w:val"), str(level - 2))
        style.quick_style = True
        style.hidden = False
        style.priority = level - 1
    for name in ("List Number", "List Bullet"):
        style = named_style(f"MyNotes {name}", name)
        if style.name not in there:
            set_font_family(style, body_font)
            if not guest:
                style.font.size = Pt(float(profile.get("body_pt", 11)))
            style.paragraph_format.space_after = Pt(3)
        if name == "List Bullet" and name not in there:
            # Unicode bullets avoid a private-use Symbol glyph disappearing in PDF.
            numbering = document.part.numbering_part.element
            num_id = document.styles[name]._element.pPr.numPr.numId.val
            number = next(item for item in numbering if item.tag == qn("w:num") and item.get(qn("w:numId")) == str(num_id))
            abstract_id = number.find(qn("w:abstractNumId")).get(qn("w:val"))
            abstract = next(item for item in numbering if item.tag == qn("w:abstractNum") and item.get(qn("w:abstractNumId")) == abstract_id)
            level = abstract.find(qn("w:lvl"))
            level.find(qn("w:lvlText")).set(qn("w:val"), "•")
            look = level.find(qn("w:rPr"))
            if look is None:
                look = OxmlElement("w:rPr"); level.append(look)
            fonts = look.find(qn("w:rFonts"))
            if fonts is None:
                fonts = OxmlElement("w:rFonts"); look.insert(0, fonts)
            fonts.set(qn("w:ascii"), body_font)
            fonts.set(qn("w:hAnsi"), body_font)
    caption = named_style("MyNotes Caption", "Caption")
    if caption.name not in there:
        set_font_family(caption, body_font)
        caption.font.size = Pt(9)
        caption.font.bold = True
        caption.font.italic = True
        caption.font.color.rgb = _profile_color(str(profile.get("caption_color", "595959")), "595959")
    question = named_style("MyNotes Question", "Intense Quote")
    if question.name not in there:
        question.base_style = document.styles["Intense Quote"]
        set_font_family(question, body_font)
        if not guest:
            question.font.size = Pt(float(profile.get("body_pt", 11)))
        question.font.color.rgb = _profile_color(str(profile.get("question_color", "4F81BD")), "4F81BD")
        question.font.bold = True
        question.font.italic = True
        question.paragraph_format.left_indent = Pt(46.8)
        question.paragraph_format.right_indent = Pt(46.8)
        question.paragraph_format.space_before = Pt(10)
        question.paragraph_format.space_after = Pt(14)
        question.paragraph_format.keep_with_next = True
    if guest:
        return
    for section in document.sections if new else ():
        section.top_margin = section.bottom_margin = Cm(1.5)
        section.left_margin = section.right_margin = Cm(1.5)
        if set_page_layout:
            section.page_width = Cm(21)
            section.page_height = Cm(29.7)
        if profile.get("page_numbers", True):
            _ensure_page_number(section)
    if profile.get("page_numbers", True):
        settings = document.settings._element
        update = settings.find(qn("w:updateFields"))
        if update is None:
            update = OxmlElement("w:updateFields")
            settings.append(update)
        update.set(qn("w:val"), "true")


def _ensure_page_number(section: Any) -> None:
    footer = section.footer
    if "PAGE" in footer._element.xml:
        return
    paragraph = footer.paragraphs[0] if footer.paragraphs and not footer.paragraphs[0].text else footer.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    for kind in ("begin", "separate", "end"):
        run = OxmlElement("w:r")
        field = OxmlElement("w:fldChar")
        field.set(qn("w:fldCharType"), kind)
        run.append(field)
        paragraph._p.append(run)
        if kind == "begin":
            instruction = OxmlElement("w:r")
            text = OxmlElement("w:instrText")
            text.set(qn("xml:space"), "preserve")
            text.text = " PAGE "
            instruction.append(text)
            paragraph._p.append(instruction)
        elif kind == "separate":
            fallback = OxmlElement("w:r")
            text = OxmlElement("w:t")
            text.text = "1"
            fallback.append(text)
            paragraph._p.append(fallback)


def _new_document(course: dict[str, Any], profile: dict[str, Any]) -> Document:
    template = files("mynotes").joinpath("resources/base-template.docx")
    document = Document(BytesIO(template.read_bytes()))
    _configure_document(document, profile, set_page_layout=True)
    # The template is in English: Word would underline every word of notes in another language.
    language = word_language.language_of((course.get("languages") or {}).get("notes", "en"))
    for node in document.styles.element.iter(qn("w:lang")):
        node.set(qn("w:val"), word_language.SPELLING[language])
    _say_it_is_ai(document, language, str(course.get("name") or ""))
    return document


def _say_it_is_ai(document: Document, language: str, title: str) -> None:
    """Say in a new Word that AI wrote it: a small line in the footer, and the same in the file's properties."""
    notice = word_language.label("ai_notice", language)
    paragraph = document.sections[0].footer.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = paragraph.add_run(notice)
    run.font.size = Pt(8)
    run.font.color.rgb = _profile_color("767676", "767676")
    properties = document.core_properties
    properties.title, properties.last_modified_by = title[:255], "MyNotes"
    properties.comments, properties.keywords = notice, "AI-generated"


def preview_style_document(profile: dict[str, Any], output_path: Path) -> Path:
    """Build a self-contained Word preview using synthetic teaching content."""
    from PIL import Image, ImageDraw, ImageFont

    output_path = Path(output_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    document = _new_document({"name": "Anteprima"}, profile)
    writing = profile.get("writing_style", "clear_study")
    explanations = {
        "concise": "Inventory helps meet demand, but carrying it has a cost.",
        "clear_study": "[[term:Inventory]] helps meet demand when replenishment is not immediate. The chosen quantity balances **service level** against holding cost.",
        "detailed": "[[term:Inventory]] helps meet demand when replenishment is not immediate. A larger quantity may reduce missed sales, but raises tied-up capital and holding cost. The choice therefore compares **service level**, demand and lead time together.",
    }
    bullet_counts = {"prose_first": 1, "balanced": 2, "list_first": 4}
    bullets = [
        "Estimate expected demand.",
        "Assess replenishment lead time.",
        "Compare service and cost.",
        "Revisit the choice when conditions change.",
    ][:bullet_counts.get(str(profile.get("list_density")), 2)]
    blocks: list[dict[str, Any]] = [
        {"kind": "overview", "items": ["Inventory and demand", "Service level", "Holding cost"]},
        {"kind": "heading", "text": "Inventory and service level", "level": 3},
        {"kind": "paragraph", "text": explanations.get(str(writing), explanations["clear_study"])},
        {"kind": "heading", "text": "How to assess the choice", "level": 4},
        {"kind": "bullets", "items": bullets},
        {"kind": "table", "rows": [["Period", "Demand", "Stock"], ["1", "100", "120"], ["2", "110", "120"]]},
        {"kind": "formula", "label": "Available stock after demand", "expression": "I_{end}=I_{start}-D"},
    ]
    visuals: list[dict[str, Any]] = []
    decisions: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory(prefix="mynotes-style-preview-") as temporary:
        if profile.get("image_policy", "essential") != "none":
            image_path = Path(temporary) / "diagramma-sintetico.png"
            image = Image.new("RGB", (900, 240), "white")
            draw = ImageDraw.Draw(image)
            fill, outline = "#E7F0F5", "#0F4761"
            font = ImageFont.load_default(size=28)
            for left, label in ((30, "Demand"), (340, "Inventory"), (650, "Service")):
                draw.rounded_rectangle((left, 55, left + 220, 185), radius=18, fill=fill, outline=outline, width=5)
                text_width = draw.textbbox((0, 0), label, font=font)[2]
                draw.text((left + (220 - text_width) / 2, 106), label, fill=outline, font=font)
            draw.line((250, 120, 335, 120), fill="#ED7D31", width=7)
            draw.line((560, 120, 645, 120), fill="#ED7D31", width=7)
            image.save(image_path)
            visuals.append({"evidence_id": "PREVIEW", "image_path": str(image_path), "source_file": "diagramma-sintetico.png"})
            decisions.append({"evidence_id": "PREVIEW", "decision": "include", "reason": "Synthetic preview diagram"})
            blocks.append({"kind": "visual", "visual_id": "PREVIEW"})
        if profile.get("image_policy") == "explanatory":
            blocks.append({"kind": "paragraph", "text": "Explanatory images accompany a step when they add useful information."})
        sample_questions = [
            ("Perché un'impresa mantiene una scorta quando il rifornimento non è immediato?", "La scorta copre la domanda mentre il rifornimento è in corso."),
            ("Come cambia il compromesso tra livello di servizio e costo quando aumenta la scorta?", "Una scorta maggiore può migliorare il servizio, ma aumenta il costo di mantenimento."),
        ]
        for question, answer in sample_questions[:min(int(profile.get("question_count", 5)), 2)]:
            blocks.append({"kind": "qa", "question": question, "answer": answer})
        if profile.get("recap", True):
            recap = "Inventory supports service, but carrying it has a cost." if profile.get("recap_language") in {"en", "same_as_notes"} else "Le scorte sostengono il servizio, ma comportano un costo."
            blocks.append({"kind": "recap", "text": recap})
        notes = {"lecture_id": "PREVIEW-L01", "title": "Layout example", "blocks": blocks, "visual_decisions": decisions}
        _append_block(document, notes, {"visuals": visuals}, recap_language=str(profile.get("recap_language", "it")))
        # This synthetic preview is never published: hidden lesson boundaries
        # are unnecessary and can create a blank trailing page when it fills.
        for paragraph in list(document.paragraphs):
            if paragraph.text in {"MYNOTES START PREVIEW-L01", "MYNOTES END PREVIEW-L01"}:
                paragraph._p.getparent().remove(paragraph._p)
        document.save(output_path)
    return output_path


def _replace_or_append(document: Document, notes: dict[str, Any], pack: dict[str, Any], *, language: str = "en", recap_language: str = "it") -> None:
    lecture_id = notes["lecture_id"]
    boundary = _boundaries(document, lecture_id)
    body = document._body._element
    before = list(body)
    insertion = boundary[0] if boundary is not None else len(before) - (1 if len(before) and before[-1].tag == qn("w:sectPr") else 0)
    if boundary is None and not is_students(document):
        code, number = lecture_id.rsplit('-L', 1)
        for index, item in enumerate(before):
            match = re.search(r'MYNOTES START ' + re.escape(code) + r'-L(\d+)', _marker_text(_plain(item), item))
            if match and int(match[1]) > int(number):
                insertion = index; break
    preceding = before[:insertion]
    page_break_before = any(item.tag != qn("w:sectPr") and "".join(item.itertext()).strip() for item in preceding)
    _append_block(document, notes, pack, page_break_before=page_break_before, language=language, recap_language=recap_language)
    old = set(before)
    added = [item for item in list(body) if item not in old and item.tag != qn("w:sectPr")]
    for item in added:
        body.remove(item)
    if boundary is not None:
        start, end = boundary; insertion = start
        for item in before[start:end + 1]:
            body.remove(item)
    for item in added:
        body.insert(insertion, item); insertion += 1


def _course(configuration: dict[str, Any], code: str) -> dict[str, Any]:
    for course in configuration["courses"]:
        if course["code"] == code:
            return course
    raise PublicationError(no_course(code))


def _target(course: dict[str, Any], workspace: Workspace) -> Path:
    from .note_files import handout_path
    return handout_path(course, workspace)


def _load_candidate(workspace: Workspace, lecture_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    path = workspace.runs_dir / lecture_id / "lecture_notes.candidate.json"
    try:
        candidate = json.loads(path.read_text(encoding="utf-8"))
        pack = json.loads(Path(candidate["source_pack"]).read_text(encoding="utf-8"))
    except (OSError, KeyError, json.JSONDecodeError) as error:
        raise PublicationError(f"Cannot load candidate/source pack for {lecture_id}: {error}") from error
    from .lesson_registry import assert_generation_allowed, named
    from .notes_sources import now_of
    code, number = lecture_id.rsplit('-L', 1)
    assert_generation_allowed(workspace, code, int(number))
    if other := now_of(workspace, lecture_id, pack):
        error = PublicationError(f"Il testo da cui sono scritti gli appunti della lezione {int(number)} ora è {named(other)}, perciò il Word non è stato toccato. "
                                 "Se l’hai spostato per errore, rimettilo in questa lezione e riprendi; altrimenti aggiungi qui la trascrizione giusta.")
        error.code = 'text_elsewhere'
        raise error
    if any(choice.get('status') == 'deferred' for choice in candidate.get('slide_ownership', {}).values()):
        raise PublicationError('Slide placement is deferred; review the next transcript and resume the batch before building or updating Word')
    if candidate.get('organization_receipt'):
        try:
            from .batch import _read
            receipt = candidate['organization_receipt']; organization_path = Path(receipt['path'])
            if (not organization_path.is_absolute() or organization_path.is_symlink()
                    or not organization_path.resolve().is_relative_to(workspace.root.resolve())
                    or file_sha256(organization_path) != receipt['sha256']):
                raise ValueError('Organization receipt changed or moved outside this workspace')
            organization = _read(organization_path)
            expected = {key: choice for key, choice in organization['after'].items()
                        if choice['owner'] == lecture_id and choice['status'] != 'pending'}
            pending = sorted(key for key, choice in organization['after'].items() if choice['status'] == 'pending')
            if (organization['kind'] != 'integrated_organization' or organization['lecture_id'] != lecture_id
                    or candidate.get('slide_ownership') != expected
                    or candidate.get('pending_course_slides') != pending):
                raise ValueError('Candidate differs from its source-bound organization receipt')
        except (OSError, KeyError, ValueError, TypeError, RuntimeError) as error:
            raise PublicationError('Integrated organization provenance cannot be verified: ' + str(error)) from error
    if candidate.get("published_to_word") is True:
        pass
    if candidate.get("source_pack_hash") != file_sha256(Path(candidate["source_pack"])):
        raise PublicationError("Source pack changed after candidate generation")
    accepted = bool(candidate.get('batch_id') and candidate.get('batch_fingerprint') and candidate.get('batch_group') is not None)
    if accepted:
        from .batch import _read
        completion = workspace.runs_dir/'_batches'/candidate['batch_id']/candidate['batch_fingerprint']/f"group-{candidate['batch_group']:03d}"/'complete.json'
        before_publish = deepcopy(candidate)
        before_publish['published_to_word'] = False
        before_publish.pop('published_path', None); before_publish.pop('published_hash', None)
        digest = hashlib.sha256((json.dumps(before_publish, ensure_ascii=False, indent=2, sort_keys=True)+'\n').encode()).hexdigest()
        if not any(entry['lecture_id'] == lecture_id and entry['sha256'] == digest for entry in _read(completion)['candidates']):
            raise PublicationError('Batch candidate differs from its validated completion record')
        origin = candidate.get('source_revalidation')
        if origin:
            for key in ('manifest', 'returned', 'original_attempt'):
                p = Path(origin[key])
                if not p.resolve().is_relative_to(workspace.root.resolve()) or file_sha256(p) != origin[key+'_sha256']:
                    raise PublicationError('Original writing revalidation provenance changed')
    if candidate.get('reviewed_revision'):
        try:
            from .reviewed_revision import verify
            verify(candidate, workspace.root)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
            raise PublicationError('Observed-defect revision cannot be verified: ' + str(error)) from error
    if candidate.get('reference_review'):
        try:
            from .reference_review import verify
            verify(candidate['reference_review'], workspace.root)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
            raise PublicationError('Source reference rectification cannot be verified: ' + str(error)) from error
    if candidate.get("repair_lineage"):
        try:
            from .batch_recovery import verify_repair_lineage
            verify_repair_lineage(candidate,workspace.root)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError) as error:
            raise PublicationError("Targeted correction provenance cannot be verified: " + str(error)) from error
    # Earlier interactive repairs accepted ERROR envelopes as candidates.
    # Reject those historical transports before rendering or publication.
    for name in candidate.get("shared_attempt_paths", []):
        attempt = Path(name)
        if not attempt.is_absolute():
            continue  # Legacy/injected adapters have no persisted transport.
        if not attempt.resolve().is_relative_to(workspace.root.resolve()):
            raise PublicationError("Candidate transport is outside its private workspace")
        try:
            from .batch_recovery import attempt_record
            if not (record := attempt_record(attempt)):
                if accepted:
                    continue  # These notes are the ones accepted when the answer arrived: a lost or spoiled copy of it does not undo them.
                raise ValueError("Attempt is missing or unreadable")
            if record.get("transport") == "agy_local_recovery_v1":
                from .local_recovery import verify_local_receipt
                verify_local_receipt(attempt, workspace.root)
                continue
            if record.get("envelope", {}).get("transport") == "agy_progressive_v2":
                from .agy_progressive import verify_receipt
                verified_notes = verify_receipt(record, workspace.root)
                # A joint response uses global IDs; lesson candidates use local
                # IDs. Only aliases proven by the intact transport may be hidden
                # in display text. Do not infer aliases from unverified prose.
                def references(value):
                    if isinstance(value, dict):
                        return [i for key,item in value.items() for i in
                                (item if key == 'evidence_ids' and isinstance(item,list) else references(item))]
                    if isinstance(value, list):
                        return [i for item in value for i in references(item)]
                    return []
                pack['_render_reference_ids'] = sorted(set(pack.get('_render_reference_ids', [])) | set(references(verified_notes)))
                envelope = record['envelope']
            elif record.get("envelope", {}).get("transport") == "agy_joint_v1":
                from .evidence_refs import spread
                from .simple_notes import certified
                from .providers import ProviderRequest, RequestedModel
                from .batch import batch_notes_schema
                expected=candidate.get('requested_model',record['requested'])
                request=ProviderRequest(lecture_id,{}, {},RequestedModel(**expected),
                    response_schema=batch_notes_schema(autonomous_organization=True))
                verified_notes=certified(record,request)
                def joint_references(value):
                    if isinstance(value,dict):
                        return [i for key,item in value.items() for i in
                            ([i for one in item for i in spread(one)] if key=='evidence_ids' and isinstance(item,list) else joint_references(item))]
                    if isinstance(value,list):return [i for item in value for i in joint_references(item)]
                    return []
                pack['_render_reference_ids']=sorted(set(pack.get('_render_reference_ids',[]))|set(joint_references(verified_notes)))
                continue  # The complete answer was just decoded; a later provider error does not undo it.
            elif record.get("requested", {}).get("provider") == "codex" and "--json" in record.get("command", []):
                from .codex_notes import certified
                from .batch import batch_notes_schema
                from .providers import ProviderRequest, RequestedModel
                certified(record, ProviderRequest(lecture_id, {}, {}, RequestedModel(**record['requested']),
                    response_schema=batch_notes_schema(autonomous_organization=True)))
                continue  # As above: the complete answer was just decoded.
            elif record.get("requested", {}).get("provider") == "claude" and (record.get("error") or record.get("returncode") != 0):
                from .batch import batch_notes_schema
                from .batch_recovery import saved_answer
                from .providers import ProviderRequest, RequestedModel
                if saved_answer(record, ProviderRequest(lecture_id, {}, {}, RequestedModel(**record['requested']),
                        response_schema=batch_notes_schema(autonomous_organization=True))) is not None:
                    continue
                envelope = {}
            elif record.get("envelope", {}).get("transport") == "agy_parts_v1":
                from .agy_parts import verify_receipt
                verify_receipt(record, workspace.root)
                envelope = record["envelope"]
            else:
                envelope = json.loads(record.get("stdout", "{}")) if record.get("requested", {}).get("provider") == "agy" else {}
        except (OSError, ValueError, TypeError, KeyError, RuntimeError) as error:
            raise PublicationError("Candidate transport cannot be verified") from error
        if record.get("error") or record.get("returncode") != 0 or (isinstance(envelope, dict) and str(envelope.get("status", "SUCCESS")).upper() != "SUCCESS"):
            raise PublicationError("Candidate came from a failed provider transport; retained for review, not Word publication")
    return candidate, pack


def _soffice() -> str | None:
    from .onboarding import managed_tool
    return find_soffice(managed_tool("soffice"))


_LAST_RENDER: dict[str, Any] = {}


def _word_content(path: Path, renderer: str) -> str | None:
    """What a Word shows. The same lesson built twice differs in its saving date and in the random names of its lists."""
    digest = hashlib.sha256(renderer.encode())
    try:
        with zipfile.ZipFile(path) as archive:
            for name in sorted(set(archive.namelist()) - {"docProps/core.xml"}):
                part = archive.read(name)
                if name == "word/numbering.xml":
                    part = re.sub(rb'<w:(nsid|tmpl) w:val="[0-9A-Fa-f]*"/>', b"", part)
                digest.update(json.dumps([name, hashlib.sha256(part).hexdigest()]).encode())
    except (OSError, zipfile.BadZipFile):
        return None  # Whether it can be opened is for the renderer to say.
    return digest.hexdigest()


def _render_and_validate(docx: Path, output_dir: Path, *, timeout_seconds: float = 300) -> dict[str, Any]:
    """Convert and measure a Word. One lesson is built up to three times with the same content: measured once."""
    soffice = _soffice()
    content = _word_content(docx, soffice) if soffice else None
    last = dict(_LAST_RENDER)
    if content and last.get("content") == content and Path(last["pdf"]).is_file():
        output_dir.mkdir(parents=True, exist_ok=True)
        pdf = output_dir / f"{docx.stem}.pdf"
        if pdf != Path(last["pdf"]):
            shutil.copyfile(last["pdf"], pdf)
        return _layout_report(pdf, *deepcopy(last["measures"]), soffice, docx)
    try:
        if not soffice:
            raise OfficeUnavailable("LibreOffice/soffice is required to validate Word rendering before publication")
        pdf = convert_to_pdf(soffice, docx, output_dir, timeout=timeout_seconds)
    except OfficeUnavailable as error:
        degrade(PublicationError(str(error)), 'layout_not_checked', 'L’impaginazione del Word non è stata controllata: LibreOffice non era disponibile o si è bloccato.')
        return {"pdf": None, "pages": [], "renderer": None}
    except OfficeError as error:
        raise PublicationError(str(error)) from error
    rendered = pdfium.PdfDocument(pdf)
    pages, clipped, empty = [], [], []
    try:
        for index, page in enumerate(rendered):
            textpage = page.get_textpage()
            try:
                text = textpage.get_text_range().strip()
                # Check actual positioned glyphs, not only extracted text.
                # Footers may be below the body margin; horizontal overflow
                # and physical-page clipping are never intentional layout.
                width, height = page.get_size()
                margin = 1.5 / 2.54 * 72
                body_characters = 0
                for character in range(textpage.count_chars()):
                    if not textpage.get_text_range(character, 1).strip():
                        continue
                    left, bottom, right, top = textpage.get_charbox(character)
                    if right <= left or top <= bottom:
                        continue
                    if top >= margin - 3 and bottom <= height - margin + 3:
                        body_characters += 1
                    if left < margin - 3 or right > width - margin + 3 or bottom < -1 or top > height + 1:
                        clipped.append(('text', index + 1))
                images = body_images = 0
                for obj in page.get_objects():
                    if obj.type == pdfium_raw.FPDF_PAGEOBJ_IMAGE:
                        images += 1
                        left, bottom, right, top = obj.get_bounds()
                        if top >= margin - 3 and bottom <= height - margin + 3:
                            body_images += 1
                        if left < margin - 3 or right > width - margin + 3 or bottom < -1 or top > height + 1:
                            clipped.append(('an image', index + 1))
            finally:
                textpage.close()
            if not body_characters and not body_images:
                empty.append(index + 1)
            pages.append({"page": index + 1, "characters": len(text), "body_characters": body_characters, "images": images})
    finally:
        rendered.close()
    if not pages:
        raise PublicationError("Rendered Word has no pages")
    _LAST_RENDER.clear()
    _LAST_RENDER.update(content=content, pdf=str(pdf), measures=deepcopy((pages, clipped, empty)))
    return _layout_report(pdf, pages, clipped, empty, soffice, docx)


def _narrow_margins(document: Document) -> bool:
    """True when the student moved the text nearer to the edge than MyNotes does: the printable area is theirs."""
    return any(margin is not None and margin.cm < 1.49 for section in document.sections for margin in
               (section.top_margin, section.bottom_margin, section.left_margin, section.right_margin))


def _layout_report(pdf: Path, pages: list, clipped: list, empty: list, soffice: str, docx: Path) -> dict[str, Any]:
    def numbers(values): return ', '.join(map(str, sorted(set(values))))
    document = Document(docx) if clipped or empty else None
    if document and GUEST in {style.name for style in document.styles}:
        clipped = empty = []  # Their margins and their blank pages.
    elif clipped and _narrow_margins(document):
        clipped = []
    if clipped:
        degrade(PublicationError(f'Rendered Word has {clipped[0][0]} outside the printable area at page {clipped[0][1]}'), 'layout_margin',
                f'Nel Word qualcosa esce dal margine di stampa (pagina {numbers(page for _, page in clipped)}).')
    if empty:
        degrade(PublicationError(f"Rendered Word contains an empty page at {empty[0]}"), 'layout_empty_page',
                f'Nel Word c’è una pagina vuota (pagina {numbers(empty)}).')
    return {"pdf": str(pdf), "pages": pages, "renderer": soffice}


def _validate_comment_links(archive, document_xml):
    from xml.etree import ElementTree as ET
    referenced={n.get(qn('w:id')) for n in ET.fromstring(document_xml).iter(qn('w:commentReference'))}
    if not referenced:return 0
    if 'word/comments.xml' not in archive.namelist():
        raise PublicationError('Word review comments have no content part')
    known={n.get(qn('w:id')) for n in ET.fromstring(archive.read('word/comments.xml')).iter(qn('w:comment'))}
    if referenced-known:raise PublicationError('Word review comment references are dangling')
    return len(referenced)


def _docx_structure(path: Path, lecture_id: str, expected_visuals: int, expected_formula: bool,
                    expected_tables: list[list[list[str]]] | None = None) -> dict[str, Any]:
    from .note_files import main_part
    with zipfile.ZipFile(path) as archive:
        document_xml = archive.read(main_part(archive))
        _validate_comment_links(archive,document_xml)
        media = [name for name in archive.namelist() if name.startswith("word/media/")]
    document = Document(path)
    # Word may cut the text of a mark into several runs.
    start, end = (sum(f"MYNOTES {side} {lecture_id}" in "".join(item.itertext()) for item in document._body._element) for side in ("START", "END"))
    if (start, end) != (1, 1):
        raise PublicationError("Candidate Word does not contain exactly one lecture boundary pair")
    equations = document_xml.count(b"<m:oMath")
    if expected_formula and not equations:
        degrade(PublicationError("Formula was not written as a native Word equation"))
    if len(media) < expected_visuals:
        degrade(PublicationError("One or more selected visuals were not embedded in Word"))
    in_lesson = False
    tables: list[list[list[str]]] = []
    for element in document._body._element:
        value = "".join(node.text or "" for node in element.iter(qn("w:t")))
        if f"MYNOTES START {lecture_id}" in value:
            in_lesson = True
            continue
        if f"MYNOTES END {lecture_id}" in value:
            break
        if not in_lesson:
            continue
        # Include cell paragraphs, unlike Document.paragraphs, which excludes
        # them. Scope the guard to this generated lesson, not historical notes.
        for paragraph in element.iter(qn("w:p")):
            text = "".join(node.text or "" for node in paragraph.iter(qn("w:t")))
            if _formatting_residue(text):
                degrade(PublicationError("Candidate Word contains literal Markdown or escaped newlines"))
        if element.tag == qn("w:tbl"):
            tables.append([["".join(node.text or "" for node in cell.iter(qn("w:t")))
                            for cell in row.findall(qn("w:tc"))] for row in element.findall(qn("w:tr"))])
    # Inline emphasis and native equations can change plain-text extraction;
    # compare the native table shapes here and cell content in renderer tests.
    unmatched = list(tables)
    for expected in expected_tables or []:
        shape = [len(row) for row in expected]
        match = next((index for index, actual in enumerate(unmatched) if [len(row) for row in actual] == shape), None)
        if match is None:
            degrade(PublicationError("Candidate Word is missing an expected native table"))
            continue
        unmatched.pop(match)
    return {"markers": {"start": start, "end": end}, "equations": equations, "embedded_media": len(media),
            "lesson_tables": len(tables), "sections": len(document.sections)}


@collecting()
def build_word_candidate(workspace: Workspace, lecture_id: str, *, timeout_seconds: float | None = None, mode: str = "update") -> dict[str, Any]:
    if mode not in {"update","standalone"}:raise PublicationError("Unknown Word build mode")
    build_started = time.monotonic()
    lecture_id = lecture_id.upper(); code = lecture_id.split("-L", 1)[0]
    configuration = workspace.configuration_store().load(); course = _course(configuration, code)
    profile = effective_style(configuration, code)
    source_candidate = workspace.runs_dir / lecture_id / "lecture_notes.candidate.json"
    source_candidate_hash = file_sha256(source_candidate)
    candidate, pack = _load_candidate(workspace, lecture_id); notes = candidate["notes"]
    from .memory import candidate_style
    profile = candidate_style(configuration, code, candidate)
    image_limit = candidate.get("request_options", {}).get("image_limit")
    if image_limit is None:
        image_limit = profile.get("image_limit")
    if image_limit is not None:
        if type(image_limit) is not int or image_limit < 0:
            raise PublicationError("Candidate image_limit must be a non-negative integer")
        if sum(item.get("decision") == "include" for item in notes.get("visual_decisions", [])) > image_limit:
            raise PublicationError("Candidate exceeds the effective image_limit; review the content before building")
    if profile.get("image_policy") == "none" and any(item.get("decision") == "include" for item in notes.get("visual_decisions", [])):
        raise PublicationError("Image policy is none, but this candidate includes visuals; regenerate the notes with the current course style")
    target = _target(course, workspace)
    if mode == "update" and not target.exists() and workspace.database_path.is_file():
        from .workflow import WorkflowState
        check = WorkflowState(workspace.database_path)
        try:
            if check.connection.execute("SELECT 1 FROM lesson_runs WHERE output_path=? AND status='PUBLISHED'", (str(target),)).fetchone():
                raise PublicationError("Saved final handout is missing; locate it or restore a backup before updating")
        finally:
            check.close()
    run_dir = workspace.runs_dir / lecture_id / "word"
    run_dir.mkdir(parents=True, exist_ok=True)
    output = run_dir / f"{lecture_id}-{uuid.uuid4().hex[:10]}.candidate.docx"
    baseline_hash = file_sha256(target) if mode == "update" and target.is_file() else None
    if mode == "update" and target.is_file():
        document = Document(target)
        _configure_document(document, profile)
    else:
        document = _new_document(course, profile)
    _replace_or_append(document, notes, pack, language=str(profile.get("notes_language") or course.get("languages", {}).get("notes", "en")), recap_language=str(profile.get("recap_language", "it")))
    document.save(output)
    expected_visuals = sum(1 for item in notes.get("visual_decisions", []) if item.get("decision") == "include")
    expected_formula = bool(notes.get("formula") or notes.get("formulas") or any(block.get("kind") == "formula" for block in notes.get("blocks", [])))
    expected_tables = ([block["rows"] for block in notes["blocks"] if block.get("kind") == "table"]
                       if notes.get("blocks") else ([notes["table"]] if notes.get("table") else []))
    structure = _docx_structure(output, lecture_id, expected_visuals, expected_formula, expected_tables)
    remaining = timeout_seconds - (time.monotonic()-build_started) if timeout_seconds is not None else None
    if remaining is not None and remaining <= 0:raise PublicationError('Word build exhausted its active budget; candidate retained')
    render = (_render_and_validate(output, run_dir / f"{output.stem}-render", timeout_seconds=remaining)
              if timeout_seconds is not None else _render_and_validate(output, run_dir / f"{output.stem}-render"))
    if file_sha256(source_candidate) != source_candidate_hash:
        raise PublicationError("Notes candidate changed during Word build; rebuild from the current notes")
    review_points = drain(lecture_id)
    validation = {"lecture_id": lecture_id, "mode": mode, "review_points": review_points, "source_candidate_hash": source_candidate_hash, "renderer_hash": word_renderer_hash(), "candidate": str(output), "candidate_hash": file_sha256(output), "target": str(target), "baseline_hash": baseline_hash, "structure": structure, "render": render, "validated_at": now_compact_utc()}
    atomic_json_write(output.with_suffix(".validation.json"), validation)
    from .workflow import WorkflowState
    state = WorkflowState(workspace.database_path)
    try:
        state.connection.execute("UPDATE candidate_runs SET status='WORD_CANDIDATE_VALIDATED', updated_at=? WHERE lecture_id=?", (now_compact_utc(), lecture_id))
        state.connection.commit()
    finally:
        state.close()
    return {"status": "WORD_CANDIDATE_VALIDATED", **validation}


def _place_is_there(target: Path) -> None:
    from .note_files import missing_place
    if absent := missing_place(target):
        raise CourseWordMissing(f'{absent} Il Word del corso è lì: non ho cambiato nulla.')


@contextmanager
def _lock(target: Path) -> Iterator[None]:
    _place_is_there(target)  # Before any folder is created.
    target = target.resolve()  # One lock for one file, whatever link leads to it.
    lock = target.with_suffix(target.suffix + ".mynotes.lock"); lock.parent.mkdir(parents=True, exist_ok=True)
    with lock.open("a+", encoding="utf-8") as handle:
        try:
            file_lock.flock(handle.fileno(), file_lock.LOCK_EX | file_lock.LOCK_NB)
        except BlockingIOError as error:
            raise PublicationError('Il Word del corso è già in aggiornamento in un’altra finestra: aspetta che finisca, poi riprova.') from error
        try:
            forget_temporaries(target)
            yield
        finally:
            file_lock.flock(handle.fileno(), file_lock.LOCK_UN)


def _journal(workspace: Workspace, payload: dict[str, Any]) -> Path:
    directory = workspace.state_dir / "publication-transactions"; directory.mkdir(parents=True, exist_ok=True)
    path = directory / f"{payload['transaction_id']}.json"; atomic_json_write(path, payload); return path


def _as_it_is_now(workspace: Workspace, record: dict[str, Any]) -> dict[str, Any]:
    """The journal of this update, read again under the locks: another process can have settled it meanwhile."""
    return read_state(workspace.state_dir / "publication-transactions" / f"{record['transaction_id']}.json") or record


def _content_fingerprint(payload):
    return hashlib.sha256(json.dumps({k: v for k, v in payload.items()
        if k not in {"published_to_word", "published_path", "published_hash"}}, sort_keys=True).encode()).hexdigest()


def _publication_state(workspace, target, code, updated=()):
    """What the records say of the lessons in this Word, and of those `updated` in it now: until now they can have been in another one."""
    from .workflow import WorkflowState
    bootstrap = WorkflowState(workspace.database_path)
    bootstrap.close()
    with sqlite3.connect(workspace.database_path) as connection:
        connection.row_factory = sqlite3.Row
        rows = [dict(row) for row in connection.execute("SELECT * FROM lesson_runs")
                if row["lecture_id"] in updated or Path(row["output_path"]).resolve() == target.resolve()]
    candidates = {}
    for row in rows:
        path = workspace.runs_dir / row['lecture_id'] / 'lecture_notes.candidate.json'
        if payload := read_state(path):
            candidates[row['lecture_id']] = {"content_hash": _content_fingerprint(payload),
                "publication": {k: payload[k] for k in ('published_to_word', 'published_path', 'published_hash') if k in payload}}
    from .published_lessons import baseline_index
    return {'lessons': rows, 'candidates': candidates, 'baseline_index': baseline_index(workspace, code)}


def _restore_publication_state(workspace, target, snapshot):
    """Restore Word membership without discarding newer, reusable content candidates."""
    from .workflow import WorkflowState, _write_status_markdown
    bootstrap = WorkflowState(workspace.database_path)
    bootstrap.close()
    snapshot = snapshot or {'lessons': [], 'candidates': {}}
    digest = file_sha256(target) if target.is_file() else ''
    with sqlite3.connect(workspace.database_path) as connection:
        affected = {row[0] for row in connection.execute('SELECT lecture_id,output_path FROM lesson_runs')
                    if Path(row[1]).resolve() == target.resolve()}
        affected.update(row['lecture_id'] for row in snapshot['lessons'])
        connection.executemany("UPDATE lesson_runs SET status='ROLLED_BACK',updated_at=? WHERE lecture_id=?",
                               [(now_compact_utc(), lecture) for lecture in affected])
        for row in snapshot['lessons']:
            row = dict(row)
            if row['status'] == 'PUBLISHED' and digest and Path(row['output_path']).resolve() == target.resolve():  # A Word that was missing before is still missed.
                row['output_hash'] = digest
            columns = ['lecture_id','input_hash','status','provider','model','effort','quality','output_path','output_hash','sources_json','updated_at']
            connection.execute('INSERT OR REPLACE INTO lesson_runs VALUES(?,?,?,?,?,?,?,?,?,?,?)', [row[k] for k in columns])
        for lecture in affected:
            path = workspace.runs_dir / lecture / 'lecture_notes.candidate.json'
            if not path.is_file():
                connection.execute("UPDATE candidate_runs SET status='NEEDS_REVIEW' WHERE lecture_id=?", (lecture,))
                continue
            payload = json.loads(path.read_text())
            recorded = connection.execute('SELECT candidate_hash FROM candidate_runs WHERE lecture_id=?', (lecture,)).fetchone()
            if recorded and recorded[0] != file_sha256(path):
                # Preserve external edits, but never leave them certified as published.
                connection.execute("UPDATE candidate_runs SET status='NEEDS_REVIEW' WHERE lecture_id=?", (lecture,))
                continue
            saved = snapshot.get('candidates', {}).get(lecture)
            matches = saved and saved['content_hash'] == _content_fingerprint(payload)
            for key in ('published_to_word', 'published_path', 'published_hash'):
                payload.pop(key, None)
            payload['published_to_word'] = False
            if matches:
                payload.update(saved['publication'])
                if payload.get('published_to_word') and Path(payload.get('published_path') or target).resolve() == target.resolve():
                    payload['published_hash'] = digest
            atomic_json_write(path, payload)
            connection.execute('UPDATE candidate_runs SET status=?,candidate_hash=?,updated_at=? WHERE lecture_id=?',
                               ('PUBLISHED' if payload.get('published_to_word') else 'CANDIDATE_READY', file_sha256(path), now_compact_utc(), lecture))
    from .published_lessons import index_path
    code = next((row['lecture_id'].split('-L')[0] for row in snapshot['lessons']), None)
    if code is None:
        code = next((lecture.split('-L')[0] for lecture in affected), None)
    if code:
        atomic_json_write(index_path(workspace, code), snapshot.get('baseline_index', {}))
    state = WorkflowState(workspace.database_path)
    try:
        _write_status_markdown(workspace, state.rows())
    finally:
        state.close()


def _archive(workspace: Workspace, target: Path, course_code: str, *, reason: str, updated: Any = (), saved: Path | None = None) -> dict[str, Any] | None:
    """Keep a copy of the course Word as it is now, or of `saved`, a version of it that is not there any more."""
    source = saved or target
    if not source.is_file():
        return None
    directory = workspace.archives_dir / "word" / course_code; directory.mkdir(parents=True, exist_ok=True)
    original_hash = file_sha256(source)
    backup_id = f"{now_compact_utc()}-{original_hash[:12]}-{uuid.uuid4().hex[:8]}"
    path = directory / f"{backup_id}.docx"; shutil.copy2(source, path)
    if file_sha256(path) != original_hash or file_sha256(source) != original_hash:
        raise PublicationError("Word changed while saving its safety backup; no update was made")
    metadata = {"backup_id": backup_id, "course": course_code, "path": str(path), "sha256": file_sha256(path), "source": str(target), "reason": reason, "created_at": now_compact_utc(), "publication_state": _publication_state(workspace, target, course_code, updated)}
    atomic_json_write(directory / f"{backup_id}.json", metadata); return metadata


def publish_word_candidate(workspace: Workspace, lecture_id: str, candidate_path: Path | None = None, *, accept_current_word: bool = False, decline: bool = False) -> dict[str, Any]:
    lecture_id = lecture_id.upper(); code = lecture_id.split("-L", 1)[0]
    from .workflow import WorkflowState
    state_bootstrap = WorkflowState(workspace.database_path); state_bootstrap.close()
    course = _course(workspace.configuration_store().load(), code); target = _target(course, workspace)
    if candidate_path is None:
        matches = list((workspace.runs_dir / lecture_id / "word").glob("*.candidate.docx"))
        for path in (workspace.runs_dir/'_course_updates'/code).glob('*/course.candidate.docx'):
            report = path.with_suffix('.validation.json')
            if report.is_file() and lecture_id in json.loads(report.read_text()).get('requested_lectures', []):
                matches.append(path)
        matches.sort(key=lambda path: path.stat().st_mtime)
        if not matches:
            raise PublicationError("No validated Word candidate exists; run mynotes build first")
        candidate_path = matches[-1]
    validation_path = candidate_path.with_suffix(".validation.json")
    try:
        validation = json.loads(validation_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise PublicationError("Candidate has no valid render/structure report") from error
    if validation.get('mode') == 'course_update':
        # An app names any lesson of the request: the Word to approve can have fewer, when some stopped or are there already.
        from .workflow import parse_lecture_id
        if parse_lecture_id(lecture_id)[0] != parse_lecture_id(validation['lecture_ids'][0])[0]:
            raise PublicationError('Validated Word candidate belongs to a different course')
        from . import notes_scope
        from .course_update import OUTDATED, build_course_revision, publish_course_revision
        if decline:
            return notes_scope.decline(workspace, lecture_id, validation_path)
        # Without the lessons the student said no to; if there are no others, it is a change of mind.
        wanted = [lecture for lecture in validation['requested_lectures'] if lecture not in validation.get('declined', [])]
        if wanted and wanted != validation['requested_lectures']:
            built = build_course_revision(workspace, wanted)
            if built['status'] == 'PERSONAL_CONTENT_CONFLICT':
                return built
            read = validation['source_candidate_hashes']
            if built['baseline_hash'] != validation['baseline_hash'] or built['source_candidate_hashes'] != {lecture: read[lecture] for lecture in wanted}:
                raise PublicationError(OUTDATED)  # Only pages that were read go in.
            candidate_path = Path(built['candidate'])
        done = publish_course_revision(workspace, candidate_path)
        notes_scope.approved(workspace, done['lectures'], done)
        return done
    if decline:
        raise PublicationError('Only the notes that wait for approval can be declined')
    if validation.get("lecture_id") != lecture_id:
        raise PublicationError("Validated Word candidate belongs to a different lecture")
    if not isinstance(validation.get("target"), str) or Path(validation["target"]).resolve() != target.resolve():
        raise PublicationError("Validated Word candidate belongs to a different course target; rebuild for this course")
    candidate_hash = file_sha256(candidate_path)
    if validation.get("candidate_hash") != candidate_hash:
        raise PublicationError("Candidate changed after validation")
    if validation.get("mode","update") != "update":
        raise PublicationError("Standalone or cumulative candidates require their own explicit publication workflow")
    from .workflow import _generation_lock
    with _generation_lock(workspace, lecture_id), _lock(target):
        current = file_sha256(target) if target.is_file() else None
        with sqlite3.connect(workspace.database_path) as connection:
            published = connection.execute("SELECT status,output_path,output_hash FROM lesson_runs WHERE lecture_id=?", (lecture_id,)).fetchone()
        if current == candidate_hash and published and published[0] == "PUBLISHED" and Path(published[1]).resolve() == target.resolve() and published[2] == current:
            return {"status": "SKIPPED", "lecture_id": lecture_id, "output": str(target), "reason": "validated_candidate_already_published"}
        # This candidate replaces the whole lesson: only text that is MyNotes' own may go.
        from .course_update import holds_edits
        if not accept_current_word and current is not None and holds_edits(workspace, code, lecture_id, target):
            raise PublicationError("Nel Word del corso questa lezione contiene modifiche tue, o un testo che MyNotes non sa di aver scritto: non l’ho sostituita. "
                                   "Genera di nuovo gli appunti per aggiornarla: le tue aggiunte restano.")
        source_candidate = workspace.runs_dir / lecture_id / "lecture_notes.candidate.json"
        source_candidate_hash = validation.get("source_candidate_hash")
        if not source_candidate_hash:
            raise PublicationError("Word candidate has no notes fingerprint; rebuild before publishing")
        if file_sha256(source_candidate) != source_candidate_hash:
            raise PublicationError("Notes candidate changed after Word build; rebuild before publishing")
        payload, source_pack = _load_candidate(workspace, lecture_id)
        sources = source_pack.get("availability", {})
        transaction = {"transaction_id": uuid.uuid4().hex, "lecture_id": lecture_id, "target": str(target), "candidate": str(candidate_path), "candidate_hash": candidate_hash, "baseline_hash": validation.get("baseline_hash"), "status": "PREPARED", "created_at": now_compact_utc()}
        journal = _journal(workspace, transaction)
        if current != transaction["baseline_hash"] and not accept_current_word:
            transaction["status"] = "NEEDS_REVIEW"; transaction["reason"] = "target_changed"; _journal(workspace, transaction)
            raise PublicationError("Cumulative Word changed after candidate creation; rebuild on the current file or explicitly accept it")
        transaction["content_hash"] = _content_fingerprint(payload)
        transaction["publication_state"] = _publication_state(workspace, target, code, [lecture_id])
        transaction["backup"] = _archive(workspace, target, code, reason=f"before {lecture_id} publication", updated=[lecture_id])
        transaction["status"] = "BACKED_UP"; _journal(workspace, transaction)
        temporary = temporary_beside(target)
        try:
            shutil.copy2(candidate_path, temporary)
            if file_sha256(temporary) != candidate_hash:
                raise PublicationError("Word candidate changed during publication")
            if file_sha256(source_candidate) != source_candidate_hash:
                raise PublicationError("Notes candidate changed during publication; rebuild before publishing")
            if (file_sha256(target) if target.is_file() else None) != current:
                raise PublicationError("Cumulative Word changed during publication")
            replace_word(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
        transaction["status"] = "PUBLISHED"; transaction["target_hash"] = file_sha256(target); _journal(workspace, transaction)
        if transaction["target_hash"] != transaction["candidate_hash"]:
            raise PublicationError("Published Word hash does not match validated candidate")
        if file_sha256(source_candidate) != source_candidate_hash:
            raise PublicationError("Notes candidate changed during publication; inspect the published Word before recovery")
        payload["published_to_word"] = True
        payload["published_path"] = str(target); payload["published_hash"] = transaction["target_hash"]
        atomic_json_write(source_candidate, payload)
        requested = payload.get("requested_model", {}); actual = payload.get("actual_model", {})
        published_source_hash = file_sha256(source_candidate)
        with sqlite3.connect(workspace.database_path) as connection:
            row = connection.execute("SELECT input_hash FROM candidate_runs WHERE lecture_id=?", (lecture_id,)).fetchone()
            input_hash = row[0] if row else payload.get("source_pack_hash", "")
            connection.execute(
                """INSERT INTO lesson_runs VALUES(?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(lecture_id) DO UPDATE SET input_hash=excluded.input_hash,status=excluded.status,
                   provider=excluded.provider,model=excluded.model,effort=excluded.effort,quality=excluded.quality,
                   output_path=excluded.output_path,output_hash=excluded.output_hash,sources_json=excluded.sources_json,
                   updated_at=excluded.updated_at""",
                (lecture_id, input_hash, "PUBLISHED", actual.get("provider", requested.get("provider", "unknown")), actual.get("model", requested.get("model", "unknown")), actual.get("effort", requested.get("effort", "unknown")), payload.get("quality", requested.get("quality", "standard")), str(target), transaction["target_hash"], json.dumps(sources, sort_keys=True), now_compact_utc()),
            )
            connection.execute("UPDATE candidate_runs SET status='PUBLISHED', candidate_hash=?, updated_at=? WHERE lecture_id=?", (published_source_hash, now_compact_utc(), lecture_id))
        from .workflow import WorkflowState, _write_status_markdown
        state = WorkflowState(workspace.database_path)
        try:
            _write_status_markdown(workspace, state.rows())
        finally:
            state.close()
        transaction["status"] = "COMPLETED"; transaction["completed_at"] = now_compact_utc(); _journal(workspace, transaction)
    return {"status": "PUBLISHED", "lecture_id": lecture_id, "output": str(target), "backup": transaction.get("backup"), "transaction": str(journal), "undo_hint": "Puoi chiedermi di annullare l’ultimo aggiornamento."}


def update_course_notes(workspace: Workspace, lecture_id: str | list[str]) -> dict[str, Any]:
    """Update one or several related lessons with one cumulative transaction."""
    from .course_update import update_course
    return update_course(workspace, lecture_id)


def _transactions(workspace, target):
    root = workspace.state_dir / 'publication-transactions'
    records = []
    for path in root.glob('*.json'):
        record = read_state(path)
        if record and Path(record['target']).resolve() == target.resolve():
            records.append(record)
    return sorted(records, key=lambda r: r.get('created_at', ''), reverse=True)


@contextmanager
def _restore_locks(workspace, target, extra=()):
    """Freeze affected candidate metadata as well as the cumulative Word."""
    from .workflow import WorkflowState, _generation_lock
    bootstrap = WorkflowState(workspace.database_path)
    bootstrap.close()
    with sqlite3.connect(workspace.database_path) as connection:
        lectures = {row[0] for row in connection.execute('SELECT lecture_id,output_path FROM lesson_runs')
                    if Path(row[1]).resolve() == target.resolve()}
    lectures.update(extra)
    with ExitStack() as stack:
        for lecture in sorted(lectures):
            stack.enter_context(_generation_lock(workspace, lecture))
        stack.enter_context(_lock(target))
        yield


def _expected(workspace: Workspace, target: Path) -> str | None:
    """The content of this Word after what MyNotes did last: an update, an undo or a version put back."""
    from .workflow import WorkflowState
    state = WorkflowState(workspace.database_path)
    try:
        return state.expected_output_hash(target)
    finally:
        state.close()


def undo_last_update(workspace: Workspace, course_code: str) -> dict[str, Any]:
    """Undo one completed publication, including a document's first creation."""
    course = _course(workspace.configuration_store().load(), course_code.upper())
    target = _target(course, workspace)
    _place_is_there(target)
    from .workflow import settle_database
    settle_database(workspace.database_path)
    # The computer stopped during an update or an undo: what the student sees as the last update is settled first.
    from .course_update import recover_interrupted
    before = file_sha256(target) if target.is_file() else None
    for record in recover_interrupted(workspace, course['code']):
        if record['status'] == 'UNDONE' or record['status'] == 'ROLLED_BACK' and before == record.get('candidate_hash'):
            return {'status': 'UNDONE', 'course': course['code'], 'lecture_id': record['lecture_id'], 'output': str(target),
                    'output_exists': target.is_file(), 'pre_restore_backup': record.get('undo', {}).get('backup')}
    records = [r for r in _transactions(workspace, target) if r.get('status') == 'COMPLETED']
    if not records:
        raise PublicationError('NOTHING_TO_UNDO: Non c’è un aggiornamento da annullare nel Word di questo corso.')
    digest = file_sha256(target) if target.is_file() else None
    record = next((r for r in records if r.get('target_hash') == digest), None)
    if record is None and digest is None:
        raise CourseWordMissing('Non trovo più il Word del corso, quindi non posso annullare l’ultimo aggiornamento. '
                                'Rimettilo dov’era, oppure ripristinalo: non ho cambiato nulla.')
    if record is not None and record is not records[0] and digest != _expected(workspace, target):
        raise PublicationError('WORD_CHANGED: Nel Word c’è una copia più vecchia dell’ultimo aggiornamento, forse rimessa da OneDrive o iCloud: '
                               'annullare toglierebbe un aggiornamento di prima. Non ho cambiato nulla.')
    if record is None:
        raise PublicationError('WORD_CHANGED: Hai modificato il Word dopo l’ultimo aggiornamento: annullarlo toglierebbe anche le tue modifiche. Non ho cambiato nulla.')
    with _restore_locks(workspace, target, record.get('lecture_ids', [record['lecture_id']])):
        current = file_sha256(target) if target.is_file() else None
        if current != record.get('target_hash'):
            raise PublicationError('WORD_CHANGED: Hai modificato il Word dopo l’ultimo aggiornamento: annullarlo toglierebbe anche le tue modifiche. Non ho cambiato nulla.')
        backup = record.get('backup')
        source = Path(backup['path']) if backup else None
        if source is not None and (not source.is_file() or file_sha256(source) != backup['sha256']):
            raise PublicationError('BACKUP_GONE: La copia di prima non c’è più o è rovinata, quindi non posso annullare. Il Word è rimasto com’era.')
        safety = _archive(workspace, target, course['code'], reason=f"before undo {record['transaction_id']}")
        if safety is None:
            raise PublicationError('Non riesco a salvare una copia del Word di adesso, quindi non ho annullato nulla. Controlla lo spazio sul disco e riprova.')
        record['undo'] = {'status': 'PREPARED', 'backup': safety,
                          'restored_hash': backup['sha256'] if backup else None}
        _journal(workspace, record)
        if source is not None:
            temporary = temporary_beside(target)
            try:
                shutil.copy2(source, temporary)
                if file_sha256(temporary) != backup['sha256'] or file_sha256(target) != current:
                    raise PublicationError('WORD_CHANGED: Il Word è cambiato mentre annullavo: chiudilo e riprova. Non ho cambiato nulla.')
                replace_word(temporary, target)
            finally:
                temporary.unlink(missing_ok=True)
        else:
            if file_sha256(target) != current:
                raise PublicationError('WORD_CHANGED: Il Word è cambiato mentre annullavo: chiudilo e riprova. Non ho cambiato nulla.')
            target.resolve().unlink()  # The removed first creation remains in the verified safety backup.
        _restore_publication_state(workspace, target, record.get('publication_state'))
        record['status'] = 'UNDONE'
        record['undo']['status'] = 'COMPLETED'
        record['undo']['completed_at'] = now_compact_utc()
        _journal(workspace, record)
    return {'status': 'UNDONE', 'course': course['code'], 'lecture_id': record['lecture_id'],
            'output': str(target), 'output_exists': target.is_file(), 'pre_restore_backup': safety}


def publication_history(workspace: Workspace, course_code: str | None = None) -> list[dict[str, Any]]:
    root = workspace.archives_dir / "word"
    files = root.glob("*/*.json") if not course_code else (root / course_code.upper()).glob("*.json")
    result = []
    for path in sorted(files):
        try:
            result.append(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, json.JSONDecodeError):
            continue
    return result


def _backup(workspace: Workspace, backup_id: str) -> tuple[dict[str, Any], Path]:
    matches = [item for item in publication_history(workspace) if item.get("backup_id") == backup_id]
    if len(matches) != 1:
        raise PublicationError("BACKUP_GONE: Questa copia non è più nell’elenco: aggiorna la pagina. Il Word è rimasto com’era.")
    metadata = matches[0]; source = Path(metadata["path"])
    if not source.is_file() or file_sha256(source) != metadata["sha256"]:
        raise PublicationError("BACKUP_GONE: Questa copia non c’è più o è rovinata: scegline un’altra. Il Word è rimasto com’era.")
    return metadata, source


def copy_backup(workspace: Workspace, backup_id: str) -> dict[str, Any]:
    """A Word to read before choosing: whatever is written in it, the backup stays as it was."""
    metadata, source = _backup(workspace, backup_id)
    made = datetime.strptime(metadata["created_at"], "%Y%m%dT%H%M%S%fZ").replace(tzinfo=timezone.utc).astimezone()
    folder = workspace.root / "previews"
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    name, number = f'{metadata["course"]} {made:%Y-%m-%d %H.%M.%S}', 1
    target = folder / f"{name}.docx"
    while target.exists() and file_sha256(target) != metadata["sha256"]:  # The student wrote in that one.
        number += 1
        target = folder / f"{name} ({number}).docx"
    if not target.exists():
        temporary = temporary_beside(target)
        try:
            shutil.copy2(source, temporary)
            replace_file(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
    return {"status": "COPIED", "backup_id": backup_id, "output": str(target)}


def _state_in(target: Path, metadata: dict[str, Any]) -> dict[str, Any] | None:
    """What the records said with this copy, for a Word that can be another file now."""
    state, source = deepcopy(metadata.get('publication_state')), Path(metadata['source']).resolve()
    if not state or source == target.resolve():
        return state
    places = [(row, 'output_path') for row in state['lessons']]
    places += [(saved['publication'], 'published_path') for saved in state.get('candidates', {}).values()]
    for record, key in places:
        if record.get(key) and Path(record[key]).resolve() == source:
            record[key] = str(target)
    return state


def restore_backup(workspace: Workspace, backup_id: str) -> dict[str, Any]:
    metadata, source = _backup(workspace, backup_id)
    from .workflow import settle_database
    settle_database(workspace.database_path)
    course = next((course for course in workspace.configuration_store().load()['courses'] if course['code'] == metadata['course']), None)
    target = _target(course, workspace) if course else Path(metadata['source'])  # The Word in use, also when this copy is of an earlier one.
    if not target.is_file():
        _place_is_there(target)
        target.parent.mkdir(parents=True, exist_ok=True)
    with _restore_locks(workspace, target, [row["lecture_id"] for row in metadata.get("publication_state", {}).get("lessons", [])]):
        current_hash = file_sha256(target) if target.is_file() else None
        safety = _archive(workspace, target, metadata["course"], reason=f"before restore {backup_id}")
        temporary = temporary_beside(target)
        try:
            shutil.copy2(source, temporary)
            if file_sha256(temporary) != metadata['sha256'] or (file_sha256(target) if target.is_file() else None) != current_hash:
                raise PublicationError("WORD_CHANGED: Il Word è cambiato mentre lo ripristinavo: chiudilo e riprova. Non ho cambiato nulla.")
            replace_word(temporary, target)
            _restore_publication_state(workspace, target, _state_in(target, metadata))
        finally:
            temporary.unlink(missing_ok=True)
    return {"status": "RESTORED", "backup_id": backup_id, "output": str(target), "pre_restore_backup": safety}


def finish_undo(workspace, payload):
    """Complete the records of an undo that stopped after the Word was back, or forget one that had not begun."""
    target = Path(payload['target'])
    with _restore_locks(workspace, target, payload.get('lecture_ids', [payload['lecture_id']])):
        payload = _as_it_is_now(workspace, payload)
        if payload.get('undo', {}).get('status') != 'PREPARED':
            return payload
        current = file_sha256(target) if target.is_file() else None
        if current == payload['undo']['restored_hash']:
            _restore_publication_state(workspace, target, payload.get('publication_state'))
            payload['status'] = 'UNDONE'
            payload['undo']['status'] = 'COMPLETED'
        elif current == payload.get('target_hash'):
            payload['undo']['status'] = 'ABORTED'
        else:
            payload['status'] = 'NEEDS_REVIEW'
            payload['reason'] = 'ambiguous_undo_state'
        _journal(workspace, payload)
    return payload


def recover_publications(workspace: Workspace) -> list[dict[str, Any]]:
    directory = workspace.state_dir / "publication-transactions"
    results = []
    for path in sorted(directory.glob("*.json")) if directory.is_dir() else []:
        payload = json.loads(path.read_text(encoding="utf-8"))
        if payload.get('undo', {}).get('status') == 'PREPARED':
            results.append(finish_undo(workspace, payload))
            continue
        if payload.get("status") in {"COMPLETED", "ABORTED", "NEEDS_REVIEW", "UNDONE", "ROLLED_BACK"}:
            continue
        if payload.get('original_candidates'):
            from .course_update import recover_course_revision
            try:
                results.append(recover_course_revision(workspace, payload))
            except (OSError, ValueError, RuntimeError) as error:
                payload.update(status='NEEDS_REVIEW', reason=str(error)); atomic_json_write(path, payload); results.append(payload)
            continue
        target = Path(payload["target"]); current = file_sha256(target) if target.is_file() else None
        if current == payload.get("candidate_hash"):
            payload["status"] = "COMPLETED"; payload["recovered_at"] = now_compact_utc()
        elif current == payload.get("baseline_hash") or (current is None and payload.get("baseline_hash") is None):
            payload["status"] = "ABORTED"; payload["recovered_at"] = now_compact_utc()
        else:
            payload["status"] = "NEEDS_REVIEW"; payload["reason"] = "ambiguous_recovery_state"
        atomic_json_write(path, payload); results.append(payload)
    return results
