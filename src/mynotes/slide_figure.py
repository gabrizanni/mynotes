"""The graph, the diagram or the table of a slide without the rest of the slide, only where its place is certain.

The figure is what is left of a slide without its title, its lists and paragraphs, and what the template draws on every
slide. In any doubt there is no figure, and the notes show the whole slide.
"""
from __future__ import annotations

import ctypes
import re
from collections import Counter
from pathlib import Path

from .utils import known_sha256

SOURCE = re.compile(r'\W*(?:sources?|notes?|font[ei]|nota|data|elaborazione)\b.{0,20}?:', re.IGNORECASE)
BULLET = re.compile(r'(?:[•◦▪▫■□●○‣∙·➢➤►▶✓✔✗✘❖◆◇»§\uf000-\uf0ff]|(?:[-–—*×ovüØq]|\(?\d{1,2}[.)])\s)')
MANY = 4000


class Doubt(Exception):
    """The whole slide is the picture."""


class Piece(list):
    """Left, top, right and bottom on the page, in points, and what is there."""
    def __init__(self, box, kind='group', text=''):
        super().__init__(box)
        self.kind, self.text, self.marks = kind, text, ()
    width = property(lambda self: self[2] - self[0])
    height = property(lambda self: self[3] - self[1])
    area = property(lambda self: self.width * self.height)


def _join(boxes):
    lefts, tops, rights, bottoms = zip(*boxes)
    return Piece([min(lefts), min(tops), max(rights), max(bottoms)])


def _apart(one, other):
    """The space between two boxes, below zero where one is over the other."""
    return max(one[0] - other[2], other[0] - one[2], one[1] - other[3], other[1] - one[3])


def _inside(box, outer, slack=2.0):
    return box[0] >= outer[0] - slack and box[1] >= outer[1] - slack and box[2] <= outer[2] + slack and box[3] <= outer[3] + slack


def _groups(drawings, space):
    """Drawings that are near each other are one."""
    groups = []
    for piece in drawings:
        near = [group for group in groups if _apart(group, piece) < space]
        groups = [group for group in groups if group not in near] + [_join([piece, *near])]
    return groups


def _seen(item, raw):
    """The part of a drawing that its clip lets see, as left, bottom, right and top. None for the frame of a text."""
    box, clip = list(item.get_bounds()), raw.FPDFPageObj_GetClipPath(item)
    for index in range(max(raw.FPDFClipPath_CountPaths(clip), 0) if clip else 0):
        points = []
        for segment in range(max(raw.FPDFClipPath_CountPathSegments(clip, index), 0)):
            x, y = ctypes.c_float(), ctypes.c_float()
            raw.FPDFPathSegment_GetPoint(raw.FPDFClipPath_GetPathSegment(clip, index, segment), x, y)
            points.append((x.value, y.value))
        if points:
            xs, ys = zip(*points)
            box = [max(box[0], min(xs)), max(box[1], min(ys)), min(box[2], max(xs)), min(box[3], max(ys))]
    if item.type == raw.FPDF_PAGEOBJ_PATH:
        fill, stroke, colour = ctypes.c_int(), ctypes.c_int(), [ctypes.c_uint() for _ in range(4)]
        raw.FPDFPath_GetDrawMode(item, fill, stroke)
        raw.FPDFPageObj_GetFillColor(item, *colour)
        if not stroke.value and not (fill.value and colour[3].value):
            return None
    return box


def pieces(page):
    """The lines of text and the drawings of a page."""
    import pypdfium2.raw as raw
    left, bottom, right, top = page.get_bbox()
    found = []
    for item in page.get_objects(max_depth=1):
        if item.type == raw.FPDF_PAGEOBJ_TEXT or not (box := _seen(item, raw)):
            continue
        kind = {raw.FPDF_PAGEOBJ_IMAGE: 'image', raw.FPDF_PAGEOBJ_PATH: 'path'}.get(item.type, 'group')
        box = [max(box[0], left) - left, top - min(box[3], top), min(box[2], right) - left, top - max(box[1], bottom)]
        if box[2] >= box[0] and box[3] >= box[1] and max(box[2] - box[0], box[3] - box[1]) > 1:
            found.append(Piece(box, kind, str(raw.FPDFImageObj_GetImageDataRaw(item, None, 0)) if kind == 'image' else ''))
    words, line, gap = page.get_textpage(), None, False
    for index in range(words.count_chars()):
        character = chr(raw.FPDFText_GetUnicode(words, index))
        if character.isspace() or character in '\0\ufffe\u00ad':
            gap = True
            continue
        x0, y0, x1, y1 = words.get_charbox(index, loose=True)
        box = Piece([x0 - left, top - y1, x1 - left, top - y0], 'text', character)
        if line and min(line[3], box[3]) - max(line[1], box[1]) > 0.5 * min(box.height, line.height) and -box.height < box[0] - line[2] < 1.3 * box.height:
            line[:] = _join([line, box])
            line.text += ' ' * gap + character
        else:
            line = box
            found.append(line)
        gap = False
    return found


def _mark(piece):
    """What makes a piece the same on two slides: its place and, for a text, its words without the numbers."""
    if piece.kind == 'text':
        return 'text', re.sub(r'\d+', '#', piece.text), *(round(value / 3) for value in piece[:2])
    return piece.kind, piece.text, *(round(value / 3) for value in piece)


def deck(pages):
    """What the template of this deck draws on its slides, and the height of the lines of plain text."""
    seen, sizes = {}, Counter()
    for number, page in enumerate(pages):
        for piece in page:
            seen.setdefault(_mark(piece), set()).add(number)
            if piece.kind == 'image':
                seen.setdefault(piece.text, set()).add(number)  # A logo is on most slides, not always in the same place.
            if piece.kind == 'text' and len(piece.text.split()) > 3:
                sizes[round(piece.height)] += len(piece.text)
    repeated = set()
    for mark, numbers in seen.items():  # The same chart on some slides in a row is a chart that grows.
        in_a_row = max(numbers) - min(numbers) < len(numbers) < min(10, len(pages) / 2)
        share = 0.5 if isinstance(mark, str) else 0.15 if mark[0] == 'text' else 0
        if len(numbers) >= max(3, share * len(pages)) and not in_a_row:
            repeated.add(mark)
    ordered = sorted(sizes.elements())
    return repeated, ordered[len(ordered) // 2] if ordered else 0


class _Slide:
    """The pieces of a slide, divided step by step between the slide and its figure."""

    def __init__(self, found, size, repeated, body):
        self.width, self.height = size
        self.unit, self.body = max(size) / 100, body
        self.lines = [piece for piece in found if piece.kind == 'text']
        self.drawings = [piece for piece in found if piece.kind != 'text' and not (
            piece.width > 0.97 * self.width and piece.height > 0.97 * self.height)]
        if len(self.drawings) > MANY:
            raise Doubt('too many drawings')
        numbers = [line for line in self.lines if self.margin(line) and re.fullmatch(r'\W*\d{1,3}\W*', line.text)]
        if len(numbers) > 2:
            raise Doubt('the numbers of an axis at the margin')
        self.template = [line for line in self.lines if line in numbers or self.margin(line) and _mark(line) in repeated]
        self.lines = [line for line in self.lines if line not in self.template]
        self.bullets = [line for line in self.lines if BULLET.match(line.text)]
        self.lists = [line for line in self.lines if line in self.bullets or any(
            self.alike(line, other) and -2 < line[0] - other[0] < 3 * line.height and 0 < line[1] - other[1] < 6 * line.height
            for other in self.bullets)]
        self.leave_template(repeated)
        self.title = self.find_title()
        self.prose = self.find_prose()

    def margin(self, box):
        return box[1] > 0.87 * self.height or box[3] < 0.12 * self.height or box[0] > 0.93 * self.width or box[2] < 0.07 * self.width

    def border(self, box):
        return box[0] < 1 or box[1] < 1 or box[2] > self.width - 1 or box[3] > self.height - 1

    def wider(self, box, by):
        return [max(box[0] - by, 0), max(box[1] - by, 0), min(box[2] + by, self.width), min(box[3] + by, self.height)]

    @staticmethod
    def alike(line, other):
        return abs(other.height - line.height) < 0.15 * line.height

    @staticmethod
    def over(line, groups):
        return any(_inside(line, group, 0.3 * line.height) for group in groups)

    def leave_template(self, repeated):
        """Bars, logos, the line under some words and the colour of a marker are not of the figure."""
        borders = [piece for piece in self.drawings if piece.kind == 'path' and self.border(piece) and not any(
            _inside(line, piece) for line in self.lines if line not in self.lists and (line.height < 1.5 * self.body or piece[1] > 0.3 * self.height
                and piece.width < 0.9 * self.width and piece.height < 0.9 * self.height))]
        for piece in self.drawings:
            again = _mark(piece) in repeated or piece.text in repeated
            if piece.kind == 'image' and (piece.height > 0.97 * self.height and (piece[0] < 1 or piece[2] > self.width - 1)
                                          or piece.width > 0.97 * self.width and (piece[1] < 1 or piece[3] > self.height - 1)):
                raise Doubt('a picture of the background')
            if again and piece.kind == 'image':
                if not self.margin(piece) and piece.area > 0.04 * self.width * self.height:
                    raise Doubt('a picture of the template')
                piece.kind = 'logo' if piece.text in repeated else 'image' if self.margin(piece) else 'icon'
            if (again and (piece.kind in {'image', 'logo', 'icon'} or self.margin(piece) or min(piece.width, piece.height) < 0.4 * self.unit)
                    or piece.kind == 'path' and any(_inside(piece, other, self.unit) for other in borders)):
                self.template.append(piece)
            elif piece.kind == 'path' and (marks := [line for line in self.lines if piece.height < 1.6 * line.height
                    and piece[0] > line[0] - line.height / 2 and piece[2] < line[2] + line.height / 2 and _apart(piece, line) < 0.2 * line.height]):
                self.template.append(piece)
                piece.marks = marks
        self.drawings = [piece for piece in self.drawings if piece not in self.template]
        for piece in [piece for piece in self.template if piece.kind in {'path', 'group', 'image'}]:
            if any(_apart(piece, other) < -1 for other in self.drawings):  # Without it the figure would have a hole.
                if self.border(piece) and min(piece.width, piece.height) > self.unit:
                    raise Doubt('over the template')
                self.template.remove(piece)
                self.drawings.append(piece)

    def find_title(self):
        """The largest words at the top, the line under them in smaller letters, and any words as large in the slide."""
        title, groups = [], _groups(self.drawings, 1.5 * self.unit)
        paths = _groups([piece for piece in self.drawings if piece.kind == 'path'], 1.5 * self.unit)
        free = sorted((line for line in self.lines if not self.over(line, paths)), key=lambda line: line[1])
        largest = max((line.height for line in free), default=0)
        if high := [line for line in free if line[3] < 0.25 * self.height]:
            first = next(line for line in high if line.height > 0.9 * max(other.height for other in high))
            if not self.over(first, groups) or first.height > max(1.1 * self.body, 0.9 * largest):
                title = [line for line in self.lines if line[3] < 0.3 * self.height and 0.9 * first.height < line.height < 1.1 * first.height
                         and line[1] < first[1] + 3.5 * first.height]
        for line in free:
            if len(line.text.split()) > 2 and not self.over(line, groups) and any(
                    line.height > 0.7 * other.height and abs(line[0] - other[0]) < other.height / 2
                    and abs(line[1] - other[3]) < other.height / 2 for other in title):
                title.append(line)
        if largest > 1.3 * self.body:
            title += [line for line in free if line.height > 0.9 * largest and line not in title]
        for piece in list(self.drawings):  # The line drawn under it.
            if (piece.height < 2 * self.unit < piece.width / 4 and any(_apart(piece, line) < line.height for line in title)
                    and not any(_apart(piece, other) < self.unit and not _inside(other, piece, self.unit) for other in self.drawings)):
                self.drawings.remove(piece)
                self.template.append(piece)
        return title

    def find_prose(self):
        """Lists and paragraphs. The words over a drawing, or just under it, are its labels."""
        self.groups = _groups(self.drawings, 1.5 * self.unit)
        others = sorted((line for line in self.lines if line not in self.title and not self.over(line, self.groups)), key=lambda line: line[1])
        if sum(line not in others and line not in self.title for line in self.bullets) > 2:
            raise Doubt('a list in the figure')
        under, prose = [], []
        for line in others:
            if line not in self.lists and (SOURCE.match(line.text) or any(
                    line[1] > box[3] - line.height / 2 and _apart(line, box) < (1.5 * self.unit if box in self.groups else line.height / 2)
                    for box in (*self.groups, *under))):
                under.append(line)
        for line in others:
            block = [other for other in others if self.alike(line, other)
                     and abs(other[0] - line[0]) < 2.5 * line.height and abs(other[1] - line[1]) < 12 * line.height]
            words = sum(len(other.text.split()) for other in block) / len(block)
            near = any(_apart(line, piece) < 1.5 * self.unit for piece in self.drawings)
            if line in self.lists or line not in under and (
                    line.height > 0.75 * self.body and (len(block) > 2 or words > 9) or len(block) > 2 and words >= 3 and not near):
                prose.append(line)
        if any(_apart(line, piece) < 2.5 * self.unit and min(line[3], piece[3]) - max(line[1], piece[1]) > -line.height / 2
               for line in prose for piece in self.drawings if piece.kind == 'path'):
            raise Doubt('a list beside the drawing')
        heads = [line for line in self.bullets if line in prose and all(line[1] < group[1] for group in self.groups)]
        if len(self.groups) > 1 and any(abs(line[1] - other[1]) < line.height / 2 and line[2] < other[0] for line in heads for other in heads):
            raise Doubt('a heading over each drawing')
        return prose


def place(found, size, repeated, body, picture):
    """The box of the figure of a slide, in points, what to erase in it and the colour of the ground."""
    from PIL import Image, ImageChops, ImageDraw
    slide = _Slide(found, size, repeated, body)
    text = [*slide.title, *slide.prose]
    kept = [line for line in slide.lines if line not in text]
    template = [piece for piece in slide.template if not any(line in kept for line in piece.marks)]
    if any(_apart(piece, line) < -1 for piece in template if piece.kind != 'text' for line in kept):
        raise Doubt('a label over the template')
    out = [slide.wider(piece, 1) for piece in (*template, *text)]
    small = picture.convert('RGB').resize([round(value) for value in size])
    sample = small.resize((small.width // 4, small.height // 4), Image.Resampling.NEAREST)
    ground = max(sample.getcolors(sample.width * sample.height))[1]
    draw = ImageDraw.Draw(small)
    for box in out:
        draw.rectangle([round(value) for value in (box[0], box[1], box[2] - 1, box[3] - 1)], fill=ground)
    red, green, blue = ImageChops.difference(small, Image.new('RGB', small.size, ground)).split()
    ink = ImageChops.lighter(ImageChops.lighter(red, green), blue).point(lambda value: 255 if value > 20 else 0)
    if not slide.drawings or not ink.getbbox():
        raise Doubt('no drawing')
    if any(ink.crop([round(value) for value in slide.wider(piece, 2)]).getbbox() for piece in (*template, *text) if piece.kind in {'text', 'logo', 'icon'}):
        raise Doubt('something touches the text')
    figure = Piece(ink.getbbox())
    if any(_apart(piece, figure) < 0 for piece in (*text, *(piece for piece in template if piece.kind == 'icon'))):
        raise Doubt('text in the figure')
    if not 0.1 < figure.area / (slide.width * slide.height) < 0.9:
        raise Doubt('almost nothing, or almost the whole slide')
    if sum(group.area for group in slide.groups) < 0.35 * figure.area:
        raise Doubt('mostly text')
    colours = sorted(count for count, _ in small.crop(figure).point(lambda value: value & 0xF0).getcolors(4096))
    if sum(colours[-3:]) < 0.55 * figure.area:
        raise Doubt('a photo')
    return slide.wider(figure, slide.unit), out, ground


def beside(image: Path, copy: Path | None = None) -> Path:
    """The name says of which picture it is the figure: a slide that has changed since then has no figure here."""
    return image.with_name(f'{image.stem}-{known_sha256(copy or image)[:16]}.figure.png')


def figure_of(image: Path, copy: Path | None = None) -> Path | None:
    """The figure alone of the picture of a slide, where it was certain when the slides were read."""
    try:
        figure = beside(image, copy)
        return figure if figure.is_file() else None
    except OSError:
        return None


def cut(page, placed, scale):
    """The figure as large as the slide was, at most twice, with as many points for each centimetre of paper."""
    from PIL import ImageDraw
    (left, top, right, bottom), out, ground = placed
    width, height = page.get_size()
    scale *= max(1, min(2, width / (right - left), 1.3 * height / (bottom - top)))
    picture = page.render(scale=scale, crop=(left, height - bottom, width - right, top)).to_pil().convert('RGB')
    draw = ImageDraw.Draw(picture)
    for box in out:
        if _apart(box, placed[0]) < 0:
            draw.rectangle([round((box[0] - left) * scale), round((box[1] - top) * scale),
                            round((box[2] - left) * scale), round((box[3] - top) * scale)], fill=ground)
    return picture


def save_figures(document, visuals, scale) -> None:
    """Beside the picture of each slide, the one of its figure alone. Nothing here can stop the reading of the slides."""
    wanted = [visual for visual in visuals if visual['image_path']]
    try:
        found = [pieces(page) for page in document] if wanted else []
        repeated, body = deck(found)
    except Exception:
        return
    for visual in wanted:
        try:
            page = document[visual['page'] - 1]
            left, bottom, right, top = page.get_bbox()
            if page.get_rotation() or max(abs(right - left - page.get_width()), abs(top - bottom - page.get_height())) > 1:
                continue
            placed = place(found[visual['page'] - 1], page.get_size(), repeated, body, page.render(scale=1).to_pil())
            cut(page, placed, scale(*page.get_size())).save(beside(Path(visual['image_path'])))
        except Exception:  # In doubt, or a page that cannot be measured: the whole slide.
            continue
