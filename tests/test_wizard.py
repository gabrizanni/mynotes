"""The window of the Windows installer: its pictures and its script agree."""
import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "windows/setup"))
import wizard  # noqa: E402

SCRIPT = (ROOT / "windows/setup/MyNotes.iss").read_text(encoding="utf-8-sig")


@pytest.mark.parametrize("colors, setting", [(wizard.LIGHT, "WizardBackColor"), (wizard.DARK, "WizardBackColorDynamicDark")])
def test_the_picture_ends_in_the_color_of_the_window(colors, setting):
    for size in (wizard.SIZES[0], wizard.SIZES[2]):
        picture = wizard.background(size, colors)
        assert picture.size == size
        assert "#%02x%02x%02x" % picture.getpixel((size[0] - 1, size[1] // 2)) == colors["canvas"].lower()
        assert "#%02x%02x%02x" % picture.getpixel((2, 2)) == colors["sidebar"].lower()
    assert re.search(rf"^{setting}=(.+)$", SCRIPT, re.MULTILINE).group(1) == colors["canvas"].lower()


def test_the_words_start_after_the_sidebar():
    start, width = map(int, re.findall(r"WizardForm\.ClientWidth \* (\d+) div 596", SCRIPT))
    assert wizard.SIDEBAR + 24 <= start and start + width <= 596 - 24


def test_the_licenses_that_the_installer_opens_are_all_of_them(tmp_path):
    wizard.licenses(tmp_path / "licenses.txt")
    words = (tmp_path / "licenses.txt").read_text(encoding="utf-8-sig")
    assert "MIT License" in words and "Microsoft Visual C++ runtime" in words and "PyAV" in words
