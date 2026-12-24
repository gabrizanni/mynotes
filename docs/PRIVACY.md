# Privacy

**On your computer, always:** audio, transcription, your notebook, the Word files, courses, calendar
links and settings. MyNotes has no account, no server and no statistics.

**Sent to the assistant you chose, only when you ask for notes or write in its chat:** the transcript,
the selected slides and pages of your notebook about that lesson, the relevant images, the notes of
the earlier lessons of the course and what you told MyNotes about your studies and preferences. Your
account, its terms, its retention rules and its possible costs apply. MyNotes is therefore not an
offline AI.

**The assistant in the chat can do more than write.** Claude Code can only read files and run
`mynotes` commands. Codex and Antigravity can also run other commands: the app warns you. The exact
limits are in [SERVE.md](SERVE.md#what-the-agent-can-do).

**Other connections:** the components downloaded by setup (Python and its packages, the speech model,
LibreOffice) and the calendars you connect. A calendar link can contain a private key: do not publish
it. **Copy report** in the settings leaves out personal folders and calendar links.

**Passwords.** You sign in with the assistant's own program. MyNotes never sees the password and
stores no keys.

**Where things are.** Recordings, materials and Word files are in `~/Documents/MyNotes` or in the
folders you chose; connecting a folder moves nothing. Settings, transcripts being worked on, saved
answers and logs are in `~/Library/Application Support/MyNotes` (on Linux `~/.local/share/mynotes`).
Recordings are kept until you delete them.

**This repository** contains only code, generic documents and made-up examples. A script checks every
public file before a release.
