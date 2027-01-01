# The window of the disk image, read by dmgbuild (see scripts/build_dmg.py): MyNotes on the left, Applications on the
# right and an arrow between them, so that nobody opens the app from inside the disk. dmgbuild writes it without Finder.
staging = defines["staging"]  # noqa: F821, dmgbuild gives it
format = "UDZO"
files = [(f"{staging}/{name}", name) for name in ("MyNotes.app", "docs", "Leggimi.html")]
symlinks = {"Applications": "/Applications"}
background = "builtin-arrow"
default_view = "icon-view"
window_rect = ((200, 200), (640, 420))
icon_size = 96
text_size = 13
icon_locations = {"MyNotes.app": (140, 120), "Applications": (500, 120), "Leggimi.html": (220, 310), "docs": (420, 310)}
