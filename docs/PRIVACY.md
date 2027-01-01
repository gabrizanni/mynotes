# Privacy

**On your computer, always:** audio, transcription, the files of your notebook, the Word files,
calendar links and settings. MyNotes has no account and no statistics. It has one small service, which
only receives the reports you choose to send. What your assistant reads is the other exception, below.

**Sent to the assistant you chose, only when you ask for notes or write in its chat:** the transcript,
the selected slides, the pages of your notebook about that lesson (all of it, if it has no headings
such as "Lesson 3"), the relevant images, the notes of the earlier lessons of the course, the name of
the course with its modules and teachers, and what you wrote about the course, your studies and your
preferences. In the chat, also what you write and the files the assistant opens to answer. Among these, when you ask about your
calendar, the names of the events to come and the date of the next one of each, personal ones included,
never the calendar link. Your
account, its terms, its retention rules and its possible costs apply. MyNotes is therefore not an
offline AI.

**The assistant in the chat can do more than write, and what it reads goes to its company.** Claude
Code can only read files and run `mynotes` commands. Antigravity can only read and answer. Codex can
also run other commands in the MyNotes folder, deleting files included: the app warns you. Claude Code
and Antigravity are told not to open the files with your calendar links, nor the usual folders of keys
and sign-ins; for Antigravity this has not yet been tried in a real reply. **Codex has no such block: it
can read any file that you can, your calendar links included.** `mynotes chat` in a terminal works with
that program's own permissions. The exact limits are in [SERVE.md](SERVE.md#what-the-agent-can-do).

**Sent to the person who makes MyNotes, only when you press Send in Feedback:** your words, your email
if you write it to get an answer and, unless you turn them off, some technical data:

- the versions of MyNotes and of the system, the language and the name of the page you were on;
- the state of the checks, of the recorder and of the microphone, and the assistant and models chosen;
- the codes of the work that failed in the last 14 days, and the last errors of the window.

Never audio, transcripts, notes, names of courses or lessons, calendar links, folders or your user
name: MyNotes looks for them in the technical data and, if one is there, does not send them. The
window shows exactly what leaves, character by character. Your own words are sent as you wrote them.

The report goes over an encrypted connection to a service on Vercel, which keeps it as a private file
and can send a copy by email to the maintainer through Resend. MyNotes does not save your IP address
with it; Vercel sees it, as any site does. Without a connection the report stays on your computer, in
the `feedback` folder of MyNotes, until you press Try again or delete it. A report is kept until the
maintainer deletes it. **To have yours deleted**, send another one with the code you were shown. The code
of the service is in [feedback/](../feedback/README.md).

**Other connections:** the components downloaded by setup (Python and its packages, the speech model,
LibreOffice) and the calendars you connect. On Windows the speech model comes from huggingface.co, and
LibreOffice, only if the PC has none that works, from The Document Foundation: `download.documentfoundation.org`,
which passes you to one of its mirrors, or `downloadarchive.documentfoundation.org`. On Mac and Linux LibreOffice
comes from the same two addresses and, if the first one fails or is slow, from the mirror of the University of
Erlangen-Nuremberg (`ftp.fau.de`). They all see your IP address, as any site does, and nothing of yours is sent. A calendar link can contain a private key: do not publish
it. **Copy report** in the settings leaves out personal folders and calendar links.

**New versions.** When it opens, and every few hours while it stays open, MyNotes asks GitHub
(`api.github.com`) which is the latest version. GitHub sees your IP address and that MyNotes is asking; nothing of
yours is sent, and the person who makes MyNotes is told nothing. You can turn this off in **Settings → General**;
**Check for updates** there asks only when you press it. A new version is downloaded from GitHub only when you ask.

**Passwords.** You sign in with the assistant's own program. MyNotes never sees the password and
stores no keys.

**Where things are.** Recordings, materials and Word files are in `~/Documents/MyNotes` or in the
folders you chose; connecting a folder moves nothing. Settings, transcripts being worked on, saved
answers and logs are in `~/Library/Application Support/MyNotes` (on Linux `~/.local/share/mynotes`).
Recordings are kept until you delete them.

**This repository** contains only code, generic documents and made-up examples. A script checks every
public file before a release.
