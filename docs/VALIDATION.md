# What was tried, and what was not

A passing test, a real request, a page seen in Microsoft Word and a real classroom are four different
proofs. This page says which one each part of 0.5.4 has. The records of earlier versions are in
`docs/VALIDATION.md` of tag `v0.4.1`.

| Part | Tried | Not tried |
| --- | --- | --- |
| Writing a lesson | One real lecture of 18,000 words with Gemini 4 Hydrogen, GPT Luna and GPT Terra; three real lessons one after the other; other long lectures replayed from saved answers. The instructions of the notes, the same since 0.5.1: tried on nine real lectures of four courses with GPT-6.1 Terra and Gemini 4 Hydrogen, their last text on four of them, one per course; each read blind beside transcript and slides by another model; 1 to 3 minutes a lecture | A student who reads the notes and says what is missing. How much two runs of the same lecture differ. Claude with these instructions. The ten minutes are a target, not an average |
| Stops and resumes | A job stopped at each of its two hundred or so writes to disk, with a fake agent; full disk, lost network, crash, restart | Every way a real agent can fail |
| The course Word | Automatic tests on synthetic documents, rendered with LibreOffice; two courses of 25 lessons with a student who writes in them, in random order: no edit lost, every undo gives back the same file | A complete review of the pages in Microsoft Word |
| Figures without the rest of the slide | About 800 crops from 50 decks that the rule had not been written on, looked at one by one: four were wrong, and are fixed. Three real lectures written with it | Every kind of slide: a rare wrong crop is still possible. The caption names the slide |
| Calendar | 164 public calendars written by other programs, read by 0.5.0 and by this version: no event lost, 12 calendars more are read. The habits of real timetables, one test each | A real university timetable for a whole semester |
| Recorders | The same cases on Mac, Linux and Windows with a fake microphone and a fake clock: moved, interrupted and stopped lessons, conflicts, last year's files, a full disk. On computers of GitHub with a virtual microphone, comparing what is saved with what was played: the recorder killed in the middle of a lesson on the Mac and on Windows, the power cut on the Mac from copies of its disk, a processor busy with other work on Windows and Linux | The same with a real microphone, a real sleep, a computer that is really switched off and a disk that is really full; a whole lecture |
| New in 0.5.4: lessons of the calendar, installing an assistant, course settings, Feedback | Automatic tests; every new screen photographed with made-up data on computers of GitHub and looked at; the report service tried with one made-up report. What a first tester met with 0.5.3 on a real Windows computer is what these changes answer | The new screens on a real Windows or Linux computer; the install lines run by a person; a report sent from the installed app; a real calendar |
| Contract with the app | Every method that needs no agent, recorder or network, called by the app's own client on the real server | |
| Mac app | Used in its real window on real data; its window closed, opened again and quit on a Mac of GitHub | Many different Macs; recording a whole lecture in a classroom with this version |
| Linux | The `.deb` and the AppImage used from the first launch to the Word on an Ubuntu 24.04 computer of GitHub, with a virtual microphone and a script in place of the agent. The first setup alone, with a transcription and a Word, in Ubuntu 22.04, Debian 12 and Fedora containers without LibreOffice. See [LINUX.md](LINUX.md) | A real computer: microphone, suspend, GNOME or KDE session; the window and the recorder on another distribution |
| Windows | Builds and tests in CI; the real Codex and Claude Code of npm found and started, without a request; the installed app used from the first launch to the Word on a Windows Server 2025 computer of GitHub, with a script in place of the agent; with 0.5.3, from the first launch to the page of a course on one real Windows computer, by a first tester; with a virtual microphone, a recording from Today and a lesson of the timetable with the window closed, both transcribed and in the Word (`installed-app-windows.yml`) | Windows 11, SmartScreen, a real microphone and its permission, a whole lecture, Microsoft Word, and everything in [windows/PARITY.md](../windows/PARITY.md) that needs a real computer |
| Audio in the Windows installer, whose FFmpeg has no GPL part | On a Windows computer of GitHub: a recording of each of the 25 types that MyNotes accepts, made by the PyAV of PyPI and read by this one. Another 33 files, among them AMR, AC-3, DTS, WMA Voice and videos in H.264, HEVC, VP9 and AV1, read by both with the same samples, at most one step of 65,536 apart. A reading of 7 minutes exported to M4A by both: as large and as close to the original | Recordings of real phones and recorders with this version |
| Assistant in the chat | The limits of Claude Code and Codex, from their options and from `codex sandbox` | Codex and Antigravity held inside the workspace during a real reply; the files that Claude Code and Antigravity are told not to read, during a real reply |

## Before a release

```sh
uv run pytest
uv run python scripts/check_public_tree.py
uv run python scripts/validate_word_pipeline.py /tmp/mynotes-word-check
uv run python scripts/build_dmg.py
```

Then, on the DMG that will be published and not on another build:

1. Install it on a Mac account that never had MyNotes, and over a 0.4.x with courses.
2. Record a short test and listen to it.
3. Write one real lesson with each agent that is declared, and note minutes and requests.
4. Open the Word in Microsoft Word and read it all beside the slides.
5. Edit it by hand, write the next lesson, undo.

Write here what was done, with the commit. Leave out names, courses and private paths.
