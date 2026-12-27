"""Make what the wizard of the Windows installer shows: its background in every size, the font of its titles, the licenses.

The drawing is the window of the app (desktop/docs/DESIGN-TOKENS.md): the sidebar with the logo, and a page with a
voice that becomes notes, under the coral bookmark. Everything is drawn here or comes from the files of the app.
"""
from __future__ import annotations

import argparse
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
LOGO = ROOT / "setup/Resources/MyNotesLogo.png"
FONTS = ROOT / "desktop/src/assets/fonts"
# The inside of the wizard at 100, 125, 150, 175, 200, 225 and 250%, from the help of Inno Setup (WizardBackImageFile).
SIZES = ((596, 432), (796, 576), (994, 720), (1193, 864), (1272, 922), (1471, 1066), (1630, 1148))
SIDEBAR = 188  # Of the 596 of the smallest size. MyNotes.iss puts its words to the right of it.
# From desktop/src/design/tokens.css.
LIGHT = {"canvas": "#FCFBF5", "sidebar": "#F4F2E7", "card": "#FFFFFC", "line": "#DEDCD2", "ink": "#1B1A17",
         "soft": "#D3D0C4", "highlight": "#F0D7FF", "coral": "#F47B62"}
DARK = {"canvas": "#171614", "sidebar": "#12110F", "card": "#201F1C", "line": "#33312D", "ink": "#F2EFE6",
        "soft": "#4A4741", "highlight": "#5B4A6B", "coral": "#F47B62"}
FINE = 4  # Every shape is drawn this many times larger, then made smaller: its edges come out smooth.


def voice(position: float) -> float:
    """How loud the voice is, from 0 to 1, along the page."""
    words = abs(math.sin(position * 9.4 + 0.5)) * 0.6 + abs(math.sin(position * 23.0)) * 0.4
    return 0.14 + 0.86 * words * math.sin(math.pi * min(1.0, position * 0.92 + 0.08)) ** 0.5


def logo(side: int) -> Image.Image:
    """The tile of the logo, without the faint dots that its file has outside the rounded corners."""
    picture = Image.open(LOGO).convert("RGBA").crop((35, 41, 989, 981))
    mask = Image.new("L", picture.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, picture.width - 1, picture.height - 1), radius=205, fill=255)
    picture.putalpha(mask)
    return picture.resize((side, side), Image.Resampling.LANCZOS)


def background(size: tuple[int, int], color: dict[str, str]) -> Image.Image:
    scale = min(size[0] / SIZES[0][0], size[1] / SIZES[0][1])
    unit = scale * FINE
    large = Image.new("RGB", (size[0] * FINE, size[1] * FINE), color["canvas"])
    draw = ImageDraw.Draw(large)

    def box(left: float, top: float, right: float, bottom: float, fill: str, radius: float = 0, outline: str | None = None) -> None:
        draw.rounded_rectangle([round(value * unit) for value in (left, top, right, bottom)], radius=radius * unit, fill=fill,
                               outline=outline, width=round(scale) * FINE)

    draw.rectangle((0, 0, round(SIDEBAR * unit), large.height), fill=color["sidebar"])
    draw.rectangle((round(SIDEBAR * scale - round(scale)) * FINE, 0, round(SIDEBAR * scale) * FINE - 1, large.height), fill=color["line"])

    # The page, low in the sidebar.
    left, right, width = 24, SIDEBAR - 25, SIDEBAR - 49
    top = size[1] / scale - 24 - 218
    box(left, top, right, top + 218, color["card"], 10, color["line"])
    ribbon = [(right - 29, top), (right - 15, top), (right - 15, top + 33), (right - 22, top + 26), (right - 29, top + 33)]
    draw.polygon([(x * unit, y * unit) for x, y in ribbon], fill=color["coral"])

    # The voice: every bar on whole pixels, so that at 100% they all look the same.
    inner, middle = left + 16, top + 78
    thick, gap = max(2, round(2.8 * scale)) / scale, max(2, round(2.2 * scale)) / scale
    bars = int((width - 32 + gap) / (thick + gap))
    start = round(inner * scale) / scale
    for bar in range(bars):
        half = 21 * voice(bar / (bars - 1))
        x = start + bar * (thick + gap)
        box(x, middle - half, x + thick, middle + half, color["ink"], thick / 2)

    # The notes.
    y = top + 122
    box(inner, y, inner + 58, y + 5, color["ink"], 2.5)
    for row, (length, marked) in enumerate(((107, False), (96, False), (72, True), (103, False), (48, False))):
        line = y + 18 + row * 13
        if marked:
            box(inner - 3, line - 4, inner + length + 3, line + 7, color["highlight"], 2.5)
        box(inner, line, inner + length, line + 3, color["ink"] if marked else color["soft"], 1.5)

    picture = large.resize(size, Image.Resampling.LANCZOS)
    tile = logo(round(28 * scale))
    corner = (round(24 * scale), round(24 * scale))
    picture.paste(tile, corner, tile)
    name = ImageFont.truetype(str(FONTS / "figtree/Figtree-Variable.woff2"), round(15 * scale))
    name.set_variation_by_axes([600])
    ImageDraw.Draw(picture).text((corner[0] + tile.width + round(10 * scale), corner[1] + tile.height / 2), "MyNotes",
                                 font=name, fill=color["ink"], anchor="lm")
    return picture


def title_font(target: Path) -> None:
    """EB Garamond of the app, in the format that Windows itself reads."""
    from fontTools.ttLib import TTFont
    font = TTFont(FONTS / "eb-garamond/EBGaramond-Medium.woff2")
    font.flavor = None
    font.save(target)


def licenses(target: Path) -> None:
    """The license of MyNotes and of what it carries, in one file that Notepad opens."""
    words = "\n\n\n".join((ROOT / name).read_text(encoding="utf-8") for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"))
    target.write_text(words, encoding="utf-8-sig", newline="\r\n")


def make(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    for theme, color in (("light", LIGHT), ("dark", DARK)):
        for size in SIZES:
            background(size, color).save(folder / f"{theme}-{size[0]}.png", optimize=True)
    title_font(folder / "EBGaramond-Medium.ttf")
    licenses(folder / "licenses.txt")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    make(parser.parse_args().folder)
