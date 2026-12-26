# MyNotes

MyNotes turns your lectures into Word notes to study from. Record a lecture, or add the
audio, transcript, slides and handwritten notes you already have: MyNotes transcribes on your
computer, asks the AI assistant you already pay for to write the notes, and adds them to the course
Word, one per course, with editable equations and your own edits kept.

English | [Italiano](README.it.md)

## Install it on a Mac

You need a Mac with Apple Silicon (M1 or newer), macOS 14 or later, about 5 GB of free space,
and one of these assistants with its own subscription: **Codex**, **Antigravity** or
**Claude Code** (a free Claude account does not include it).

1. Download the `.dmg` of the latest version from [Releases](https://github.com/gabrizanni/mynotes/releases).
2. Open it and drag **MyNotes** into **Applications**.
3. Open it. The first time macOS blocks it, because the app is not notarized by Apple: go to
   **System Settings → Privacy & Security → Open Anyway**.
4. Answer a few questions while MyNotes downloads and prepares everything else by itself.

Coming from an earlier version? Do the same three steps, then press **Update now**: courses, recordings and
Word files stay where they are. [Installation, update and problems](docs/INSTALL.md)

## Use it

1. Add a course and, if you have one, the folder with its slides.
2. Record the lecture, or add an audio file or a transcript (TXT, MD, DOCX, PDF, SRT, VTT).
3. Press **Generate notes**. You see the sources and how many requests it will use before it starts.
4. Open the Word. You can edit it: MyNotes keeps your edits, and every update can be undone.

A lesson is meant to take about ten minutes and stops at twenty. Several lessons asked together
are written one at a time, and each one knows the notes of those before it. If something stops
halfway, what was paid for is kept, and MyNotes says what going on costs.

The complete guide, in English and Italian, is [docs/Guida.html](docs/Guida.html): it is also in
the DMG and works offline. The notes can be wrong: check them against the slides.

## Your data

Audio never leaves your computer. To write the notes, the transcript, the selected slides and
the relevant images go to the assistant you chose, under its terms. MyNotes has no account and
never sees your password. With **Feedback** you can write to the person who makes it: the report
leaves only when you press Send, after you have seen all of it. [Privacy](docs/PRIVACY.md)

## Other systems

The same app, still being checked on real computers. In [Releases](https://github.com/gabrizanni/mynotes/releases) download the file that ends with:

- **Windows 11** (Intel or AMD): `.exe`. [How to install it](docs/INSTALL.md#windows) · [Acceptance list](windows/PARITY.md)
- **Linux** (Intel or AMD): `.deb` for Ubuntu and Debian, `.AppImage` for the others. [How to install it](docs/INSTALL.md#linux) · [Details](docs/LINUX.md)

## For developers

One Python engine (`src/mynotes`) does the work; the app in `desktop/` (Tauri 2, React) talks to
it through `mynotes serve`. Start from [CONTRIBUTING.md](CONTRIBUTING.md), which lists the other
documents.

## Use it at your own risk

MyNotes is a free, open-source personal project (MIT), still a pre-release, provided as is: it can be
wrong and can lose data, so keep a copy of what matters. Who uses it is responsible for having the
right to record and for the copyright of lectures and materials. Nothing here limits a liability that
the law does not allow to exclude. MyNotes is not affiliated with or endorsed by OpenAI, Google,
Anthropic, Apple or Microsoft; product names are trademarks of their owners.

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [What's new](docs/UPDATES.md)
