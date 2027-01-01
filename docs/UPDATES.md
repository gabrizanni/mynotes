# Release notes

What changed for who studies with MyNotes. How to install or update is in [INSTALL.md](INSTALL.md).

## 0.5.8 · Setting up on a Mac no longer gets stuck

Mac

- **macOS no longer stops the parts of MyNotes during setup.** The program that transcribes, and the recorder, kept the
  mark of the download in their copies, and macOS blocked them although you had opened MyNotes.
- **Opened from the downloaded file?** MyNotes says so and asks you to drag it into Applications first. The window of
  the download now shows that with an arrow.
- **A second way to install, from Terminal**, with no messages from macOS. See [INSTALL.md](INSTALL.md).
- The Mac stays awake while MyNotes sets itself up.

Mac and Linux

- **LibreOffice arrives much faster.** It was asked first to a server far away; now to the official one, which sends
  you to a server near you, with two others if it fails.
- **You see what is happening:** the megabytes downloaded, then what is being installed and tested. The first test of
  the transcription can take several minutes.
- **A network that drops no longer stops everything:** MyNotes tries again by itself.

## 0.5.7 · MyNotes tells you when a new version is out

- **A notice at the top of the window** and one system notification when a new version is published, with **Update**.
  On Windows and Mac MyNotes downloads it, checks it and opens it by itself; on Linux it opens the page of the
  release, where you pick the package. Your courses, recordings and Word files stay.
- **Later** brings the reminder back after a day, then three, then every week. **Skip this version** stops it.
- **Settings → General** shows your version, has **Check for updates** and can turn the notices off.
- To check for new versions MyNotes asks GitHub; nothing of yours is sent.

Versions before 0.5.7 do not say that a new one is out: this once, download it and install it over the old one.

## 0.5.6 · A lighter Windows installer that starts on every PC

Windows

- **Transcription also starts on a new PC.** Some computers miss a part of Windows that other programs usually bring, the
  Microsoft C++ runtime: there MyNotes recorded but transcribed nothing. The installer now carries it.
- **The installer is about 110 MB, no longer 630.** The rest, about 2 GB, arrives the first time you open MyNotes: the
  speech model and, if the computer has no LibreOffice that works, the one that checks your Word files. You need the
  internet and about 5 GB of free space.
- **A new installer**, in the look of the app, light or dark, in English or Italian as Windows is. It says what it installs
  and what is downloaded later, and can put an icon on the desktop.
- If MyNotes is open, the installer offers to close it. If it is recording, transcribing, writing notes or downloading, it
  says so and lets you try again.
- Uninstalling says what goes away and what stays: courses, recordings and Word files stay.

Licenses

- The Windows installer no longer carries x264 and x265: its FFmpeg is built without GPL parts.

## 0.5.5 · Search your calendar, and let the assistant propose the lessons

- **Search the calendar** (Settings, Calendars, and first setup): type a word of the title, see which events have it,
  choose the course and record them. The start of a word is enough. It also counts for events that arrive later, and you
  can remove it. A name you marked as not a lesson stays out.
- **The assistant reads the names of your calendar events**, never the link, when you ask about them. It proposes what
  to record with a button; nothing changes until you press it. Those names, personal ones included, then reach the
  company of the assistant you chose: see [PRIVACY.md](PRIVACY.md).
- The assistant answers in one language and says to connect the calendar first.

Licenses and notices

- A new Word says in its footer that AI wrote it and can be wrong.
- With Codex, a faint line under the chat says that it can read your files and delete those of MyNotes without asking.
- Before turning on automatic recording, MyNotes says that it adds a task that starts when you sign in; INSTALL says
  how to uninstall.
- The Windows installer carries FFmpeg with x264 and x265 (GPL), inside PyAV: the license texts are installed with it
  and the source archive is attached to the release.

## 0.5.4 · Clearer for who starts, and only lessons are recorded

Calendar

- **Only the lessons of your courses are recorded.** Before, a calendar that also had personal appointments made the
  microphone record them too. A calendar connected before is left as it was: MyNotes asks what to do with the events that
  have no course. Check it, if you connected a calendar with more than your classes.
- After you connect a calendar you see which titles are recorded and which are not, with their dates, and you can change
  each one.

Start

- Installing the assistant: MyNotes shows the line to copy for your computer and says that it is the program for the
  Terminal, not the app or the website. It looks again by itself when you are done.
- Windows: Codex installed with its own installer is found, also without closing MyNotes.

Courses

- ⋯ next to the name of a course opens its settings, its Word and its folder.
- A course that you rename keeps its lessons in the calendar.

Assistant and feedback

- The assistant names screens that exist and offers a button to open them.
- Claude Code and Antigravity in the panel are told not to open the files with your calendar links.
- **Feedback**, on every screen, sends a problem or an idea to who makes MyNotes. Nothing leaves until you press Send,
  and you see all of it first ([Privacy](PRIVACY.md)).

## 0.5.3 · Ready by itself on every computer

- Windows: Codex and Claude Code installed with npm are found, as on the other systems. Before, MyNotes asked to install
  them again from their site.
- Linux: when the computer has no LibreOffice, MyNotes downloads its own (213 MB) and nobody has to install it, as on the
  Mac. The one of the computer is used when there is one.
- Linux: the first start also gets the Python that it needs. On Ubuntu 22.04 it stopped and asked for a newer one.

## 0.5.2 · Your Word stays yours, also in how it looks

Word
- The look that you gave to a paragraph or a table stays when MyNotes writes it again: the space between the lines, the
  borders, the widths of the columns, a bold or a highlight on a word that is still there. If the new text has no place
  for a space or a width, it comes out all the same and MyNotes tells you.
- When OneDrive or iCloud brings back an older copy of the Word, MyNotes says which lessons are gone and keeps its last
  version in the history before it writes. If the Word is open during an update, it tells you what to do in that window.
- A Word saved by LibreOffice, also through its own format, is updated as usual with your notes and your look.
- An update keeps the permissions of the file, its tags and its comment in the Finder.
- Two updates that end at the same moment, and two lessons dragged one inside the other, are both handled.

Notes
- When the disk is full, an answer that you have paid for is not lost: MyNotes takes its space before asking, and picks
  up the saved answer without asking again. It also always says that the disk is full, also in the words of
  Windows, never that a file is damaged.
- After a lesson changes number, a new lesson with the old number is written from its own recording, and the one that
  moved is heard under its new number, whatever the name of the file says.
- If most of a lecture is in another language than the one of its course, MyNotes warns you sooner, before the notes.

App
- An audio added to a lesson that already has its notes no longer waits in silence: the lesson says that it is not in
  the notes yet, and offers to transcribe it.
- The final notice names only the lessons that are really in the Word.
- **Check files again** names the texts that you put in the folder by hand and that need **Import**.
- **Record now** is in Today also while a lecture waits for its notes.
- Settings does not ask again about a microphone test that you have already confirmed.

Mac
- Closing the window leaves MyNotes in the Dock, so the recordings in line are transcribed and "Notes ready" arrives, as on
  the other two. To quit, press ⌘Q: do it also before you replace the app with a newer one.
- A sudden power cut while recording costs some ten seconds, not up to five minutes.
- The menu of the microphone is now in Italian.

Windows
- A recording no longer loses pieces of a lesson while the processor is busy, as with a transcription: 3 seconds of 355 were
  missing in a test, now none. A voice on one channel only is no longer halved.
- An hour of recording takes 350 MB of space instead of 1.4 GB.
- With the window closed, a silent notification says when a recording starts, ends or goes wrong. A microphone unplugged and
  a full disk are told as such.
- The first setup downloads the speech model (1.6 GB) by itself while you go on. If it does not arrive, Today says it and has
  one button to go on from where it was.
- A new course no longer tells the voices apart, as on the other systems. It made each request for the notes over three times
  longer, and if it failed the transcript was lost. Where it is on, it now costs little and never stops a lesson.
- The installer speaks Italian too.

Linux
- The AppImage plays the recordings of MyNotes, and an update keeps the tags of the Word.
- The courses go in the Documents folder of the computer also when it has another name, such as Documenti.
- A notice says when a recording cannot start, is not saved or was missed.

Windows and Linux
- One wrong time in a transcript no longer loses all of it, and a passage repeated by the recognizer is marked as uncertain, as
  on the Mac.

## 0.5.1 · Deeper notes, and the app tried on Windows and Linux

Notes
- The notes explain more: for each concept what it is, why it works, when it applies and what follows from it, with the
  examples and every step of the calculations. They say each thing once: a concept that comes back only gets what is new.
- They teach the subject instead of telling the lecture, and give no reason that the sources do not have.
- The final questions ask you to work something out; none can be answered with yes or no.
- An answer of Gemini with one forgotten bracket is read all the same: it was thrown away, and had been paid for.
- When the lecture is in another language, terms and tables are in the language of your notes.
- GPT-6.1 Terra wrote short notes because Codex gave it the instructions of a programmer: MyNotes now gives it its own.
  Compared blind on lectures of four courses with the instructions of 0.5.0, its notes are deeper, with fewer errors.
  Gemini 4 Hydrogen covers more and still adds a cause of its own now and then: read it against the slides.
- A new course has its recap in the language of its notes. A course you already have keeps its choice.

Slides
- Text boxes that contain a formula, and SmartArt, are read: in 11 of 33 real decks some words were lost, in one a third.
- Slides of several lessons (`L5-6`, `L13-L15`, `Lezioni 5-6`) reach each of them; `Lezione 2-10-2026` is a date.

Word
- Figures show the graph, the diagram or the table without the rest of the slide, when its place is certain: titles,
  lists and logos stay out. In any doubt you get the whole slide, as before.
- What you wrote stays with its lesson, also when the lessons are renumbered, when you write a lesson again from the
  command line, and when all you changed is a style, a picture or a comment.
- A tracked change that you have not accepted or refused yet is never settled by an update: the new version goes in the
  Word of that lesson. An update no longer drops a word that nobody removed.
- A calculation in money (`$100-84=$ Rs. 16`) leaves no loose signs, and a sentence that opens with a technical term
  opens with a capital.

Calendar
- A calendar can be connected from Settings: in 0.5.0 it was always refused there.
- Outlook, Exchange and Teams calendars are read, and MyNotes says which events it left out and why.
- Timetables that repeat a number, give one identity to all the lessons or a new one at every download, put the room on a
  second line, or come back empty for a day no longer stop the recordings. The last day of the semester counts.
- The same lesson in two calendars is recorded once. Two different courses at the same time still wait for your choice.
- When the university moves or renumbers a lesson, MyNotes follows it. What you changed or recorded stays as it is.

Recording and courses
- The recorder, the microphone test and Record now work also without a calendar.
- The record shortcut and the icon near the clock really record. The shortcut stops what you started by hand, never a
  lesson of the timetable. On the Mac it is ⌥⇧⌘R: without ⌘ those keys write a letter on some keyboards.
- A lesson that is stopped, or recorded in an empty room, and then moved to another day is recorded on that day.
- When the computer sleeps or the microphone drops, both parts of the lesson are saved, also if the timetable changed in
  the meantime. Last year's file with the same name no longer stands for this year's lesson. Audio that an earlier version
  left aside is saved at the first start, as new files.
- A lesson stopped by mistake can be started again while it lasts. The menu of the Mac never starts tomorrow's lesson.
- "Record now" says when a lesson is about to start by itself.
- When the disk is full, the recorder keeps the audio and saves it as soon as there is room.
- A lesson of the timetable can be transcribed as soon as it ends.
- On Windows and Linux a recording stopped in the middle of a sentence keeps its transcript: it was refused as a whole.
- MyNotes opened again right after quitting shows its window.
- A microphone test that fails says why at once.
- If the Word you link to a course is open in Word or LibreOffice, MyNotes says so at once: close it before notes are added.
- A recording that is only a link to another file (an alias, a symbolic link) is still not read, but the Library now names it and says what to do.
- Today says when a transcription failed, and why.
- When a lesson was recorded more than once, the last attempt counts: one that worked is no longer shown as failed.
- A lesson whose audio is still being saved says so, and is not called missed.

Windows and Linux, used from the first launch to the Word on computers that never had MyNotes
- Windows: the course folders are in the Documents that Explorer shows, also when OneDrive keeps them; the first launch
  says that the speech model is still to download, and one that was downloaded is no longer "not installed".
- Linux: recordings play in the app, Ubuntu 24.04 can record, and the app says when LibreOffice is missing. The AppImage
  opens a lesson that has a recording, the Word and the links; it has no decoder for the recordings of MyNotes: to
  listen to them take the `.deb`.
- Both: closing the window leaves MyNotes near the clock, and the window fits a small screen.
- Nobody has used them yet on a real Windows or Linux computer, with its own microphone, in a classroom.

## 0.5.0 · A Word for every lesson, one app for the Mac

Notes
- A saved answer with usable text always becomes a Word. Slide records, missing
  figures, layout, irregular tables and formulas that Word cannot build no longer
  stop a delivery: they are repaired, or become a comment in the Word and a point
  in the final list (`COMPLETED_WITH_WARNINGS`). Only an answer without text, a
  Word that cannot be opened and a risk for existing work still stop it.
- Every word of the answer reaches the Word or a named point.
- `--resume` starts again from the saved answer, without a new paid request, for
  the current contract. Jobs of earlier contracts keep their original rules.
- Personal edits in the course Word stay. The new notes of those lessons are in
  the lesson's own Word (`PARTIALLY_PUBLISHED`, exit code 0).
- A course folder that was moved, renamed or taken to another disk: choose it again
  and the course finds its Word there, with your edits, undo and the lessons that
  were waiting for it. A copy never takes the place of the Word in use, and the
  folder of another course is refused by name.
- A remark written by hand in the course Word is no longer lost after a new
  computer, a workspace made again or a damaged record. MyNotes replaces only text
  it can prove it wrote; a lesson it finds already in the Word stays as it is. The
  list shows it as present, and the plan says what will happen before you pay.
- Two lessons with the same lecture, transcribed twice, are named before you pay for
  both.
- Notes in Italian have Italian labels.
- The model returns only the lesson; MyNotes works out page owners, coverage and
  figure registers from its citations. On one real 18,000-word lecture Gemini 4
  Hydrogen Medium wrote the same amount of notes with 42% fewer output tokens, in
  76 seconds instead of 107; GPT-6.1 Terra Medium wrote 55% more words with 21%
  fewer tokens. One run each: a direction, not a benchmark.
- Slides that no passage cites stay available for the next lesson.
- Several lessons are written one at a time, and each knows the notes of the ones
  before it: it builds on them and does not explain the same things again. The Word
  grows after each. If one stops (quota, network, the computer), the earlier ones are
  already in the Word and one «Riprendi» writes all the rest. Nothing is paid twice.
- A lesson has at most 20 minutes, then it stops and says so. Sleep does not count.
- Notes that were paid for before you replaced the text reach the Word at no cost, and
  say that they are older than your correction. They used to be paid for again.
- A lesson without a text no longer holds back the others of the same request.
- Figures opened by Codex 0.179 are recognised.
- A transcript or audio file named from the current folder is saved with its full
  path. It used to be reported as changed right after being imported.
- Gemini 4 Hydrogen High is the default for Agy, which no longer offers Gemini
  3.8 Flash. It writes more complete notes than Medium: about two minutes a lesson
  instead of a little over one, and about 1.6 times the output tokens. An account
  without it gets Medium. A model you saved stays: to change it, open Settings. One
  that Agy has dropped stops before any request and asks for another.
- Long lessons no longer fail with Claude: the request travels on standard input
  instead of the command line.
- A request that stopped before writing anything can start again. It is no longer
  treated as already paid.
- Codex and Claude write notes without the user's own configuration, plugins and
  MCP servers. Agy has no switch for its MCP servers: on Mac and Linux those that
  start with a launcher such as `npx` are now skipped, for lessons and for the
  assistant panel, so one that hangs no longer holds them for minutes. Whatever
  still starts cannot be used: while it writes
  notes, Agy can only read; servers, commands, file edits and web pages are denied.
- A new lesson is converted to PDF once for its layout checks, not up to three times.
- More math symbols become native Word equations, and a figure caption never
  shows the model's internal notes.
- An answer that covers only the beginning of the lesson no longer takes the place of
  the complete notes. You read how far it goes and what is missing; the Word keeps the
  version it had, and the part is in the lesson's own Word. If there was nothing yet
  you get the part, marked as such. MyNotes never asks again without you.
- A LibreOffice that crashes no longer holds the Word back: you get it, with the note
  that its layout was not checked.
- With two windows open, each shows the jobs of the other and can stop them.
- A damaged or very old list of what a lesson was read from no longer closes the library or
  the plan. A finished lesson stays as it is, unless its text says something else today.
- A job stopped at any point, by you, a crash, a full disk or a restart, says why it stopped,
  whether the answer is saved and what going on costs. If the answer had arrived, resuming is
  free: tried by stopping it at each of its two hundred or so writes to disk.
- "Interrompi" also stops the agent, and so does a crash of the job: it could go on spending
  by itself. Closing the app does not stop a job: it goes on, and the app finds it again.
- An update that cannot be undone says why: there is none, or you edited the Word since.

Recordings
- An import that was interrupted no longer leaves a hidden copy of the recording, up to
  hundreds of MB: it goes away at the next import, or when the app opens. The same for
  a stopped transcription, a stopped reading of the slides and a Word being saved.
- A recording that is incomplete or damaged is recognised when you choose it, and an
  empty one says that waiting is useless. When a transcription fails you read one
  sentence that says what to do, no longer the message of the engine.
- After a power cut a transcription is shown as interrupted and tries again from
  what the engine had written. It no longer stays "in progress" because another
  program has taken its process number, and "Interrompi" never touches that program.
- When MyNotes stops, the speech engine stops too.
- Recordings from a dictaphone with the wrong date are no longer "still being copied"
  until that day comes.
- A recordings folder on a disk without hard links, such as a USB stick, works, and a
  file that is already there is never replaced.
- There, and between two disks, transcripts can be renamed, given to another course and
  taken along when you change the collection folder. It used to stop halfway.
- When the text of a transcription cannot be saved in the collection, you read which folder
  refuses it. "Completa il salvataggio" saves it without transcribing again.

Lessons and calendar
- A first number, a course chosen for an imported recording and a date edited
  from the lesson are now kept. The recorder follows the edited time.
- A removed lesson gives its number back: a new lesson with the same number can
  be transcribed and written, and never uses the removed one's text.

Recorder
- A recording that failed says why, with the way out, on its lesson, in the calendar and in
  Today; a cause MyNotes does not recognise is said to be unknown. "Recover saved audio"
  says how it ended.
- The installed service says whose recorder it is, on macOS and Linux. Another
  installation neither stops nor replaces it, and a workspace that was moved or
  deleted no longer blocks it, on Windows too.
- The installer reports which recorder components it left alone.
- An audio file you choose right after downloading it is imported and can be
  transcribed at once: MyNotes waits a few seconds itself, and refuses only a file
  that is still being written. It used to ask you to wait and try again for 90 seconds.

Apps
- One app, **MyNotes** (`desktop/`), does everything with buttons and without a Terminal:
  courses, calendar, recordings, transcripts beside the audio, notes, and the history of the
  course Word. English and Italian. It takes the place of the Mac app of 0.4,
  also in **Applications**: the name is the same. If the old one is in another folder, MyNotes says
  so and shows it: only you move it to the Trash.
- The DMG carries the whole engine. On the first start the app installs what is missing; over a
  0.4 it names the two versions and updates with one button. Courses, recordings, Word files and
  the chosen agent stay as they are, and a recording is never stopped.
- The same app runs on Linux from a source checkout. It has no published Linux or Windows
  installer yet.
- Two open apps cannot overwrite each other's course settings: the second save is
  refused and asks to reload.
- Every app sees which lessons are already in the course Word, with the date and the
  file, even when the notes were written, undone or restored by the other app or from
  the terminal. "No notes yet" no longer invites you to write the same lesson twice.
- The notes find the transcript of an imported recording even if no collection folder was
  ever chosen. They used to ask for a transcript that MyNotes had just written.
- A library of 75 recorded lessons is read in a quarter of the time (153 to 36 ms on one
  Mac): the same records were opened again for every recording.
- The check of an agent also says when it last answered, for notes or in the assistant
  panel. Antigravity cannot tell whether it is signed in: this is what MyNotes knows.
- A lesson written from a text file is in the library like the others. It was only in the
  course Word, so whoever started from a transcript could not find it again in the apps.
- Undoing the first update of an existing Word keeps the lessons it already had, and an
  undo no longer gives today's date to the lessons it did not touch.
- A course Word that was only opened and saved is no longer taken for one you edited.
  Word rewrites the file at every save, so new versions of a lesson stopped entering
  the course Word. Text, formatting, pictures, formulas and comments still count.
- When the course Word was moved or deleted, the lesson still has its own Word
  (`COURSE_WORD_MISSING`). Put the file back and resume to add it.
- An update that stopped halfway is put right by the next run, and its text is no
  longer taken for your edits.
- Asking again for lessons that already have a newer version opens that version
  instead of failing.
- Resuming finds the answer already paid even if earlier lessons, slide links or
  files changed since. Passages that came from a source with other text lose that
  reference, and the list of points says so. A job that was started and left no
  answer is never written again by itself.
- Slides or recordings that were moved do not stop a lesson: their text and images
  were already read. Lessons whose recordings were rearranged are prepared again
  before the model is called.
- Earlier lessons whose Word or files changed no longer block the next lesson.
- A slide image that changes while the notes are written becomes a point to check.
- A passage the model repeats word for word appears once.
- A single-lesson Word you changed stays yours and stays the one the app opens. If a
  new version is made, MyNotes says where yours is.
- No assistant panel can use the user's own MCP servers. Codex keeps them only when
  no model is chosen in MyNotes.

Any pieces, in any order
- Choosing the collection folder after transcribing no longer hides the transcripts that
  were already there. Notes start from them, and their TXT copies are written in the new
  folder. The lesson used to say "Transcribed" and then ask for a transcript.
- Changing the collection folder moves the transcribed recordings and the TXT too, and the
  lessons keep their course, number and notes. They used to come back as new lessons
  without a number, even after returning to the first folder.
- A collection renamed in the Finder, or on a disk that is not connected, no longer blocks
  the app for ever: choose its new place and the lessons are the same as before.
- A folder that MyNotes cannot write to is refused before anything is moved.
- A transcript you already have can be given to a lesson from any folder: TXT, DOCX, PDF
  with text, SRT or VTT, in any common encoding. MyNotes keeps a copy in the collection
  and leaves your file where it is. A collection folder does not have to exist yet.
- A TXT dropped in the collection folder itself is in the library. It used to be ignored,
  although the app said that added files appear there. In a course folder, a name such as
  `Lezione 4.txt` also gives the lesson its number.
- When a second transcript arrives for a lesson, MyNotes says so and asks which one to
  use. It used to go on with the old text, or to replace the notes, without a word.
- "Use for the notes" now decides the text of the notes even when a lesson has several.
- A transcript corrected by hand after the notes is the one the next notes use, also when
  it came from a recording.
- Deleting an audio after its transcription no longer takes the transcription away: you can
  read it, search it and write the notes. This also brings back texts made by earlier
  versions whose audio is already gone.
- Slides added after the notes are used: ask for that lesson again and MyNotes says which
  files are new or changed before it writes. They used to be ignored for ever, even when
  writing from scratch, and the lesson was called ready although nothing had changed.
- A finished lesson is not written, and paid for, again because a slide file was renamed
  or deleted, or because the course notebook has a new page about another lesson.
- Adding a transcript called “Lezione 1” to lesson 3 no longer moves everything lesson 1
  had into lesson 3. The lesson you choose wins over the number in the name of the file,
  and no other lesson changes, for audio files too.
- The list of lessons says when the notes in the Word are older than your corrections, or
  were written from a text that you then moved to another lesson. They used to look fine.
- Correcting a word of the transcript while the agent writes no longer throws the answer
  away: the notes go in the Word, and the lesson says that they come before the correction.
- Title, course, number and date of a lesson can be changed while its audio is being
  transcribed: the text finds the right lesson when it is ready. Only moving, renaming
  or removing that audio waits, and the message says why.
- A time zone or a date typed wrong is explained, and nothing changes.
- A slide deck, PDF or notebook that is damaged, empty or locked by a password no longer
  stops the lesson: the notes are written without it and name it. The same for a folder on
  a disk that is away. A file that breaks after the notes never makes a lesson paid again.
- Text materials and transcripts in UTF-16 or in an old Windows encoding are read, also
  in the transcript view.
- A notebook that comes back to the same lesson further on gives all its parts.
- Renaming a course to the name of another one, or changing the code of a course that has
  lessons, is refused.
- An empty slide, or one with only a picture when LibreOffice is missing, no longer stops
  the notes: the lesson is written, and it says which pictures could not be seen.
- A lesson recorded or saved in two parts can be joined: both recordings can be
  transcribed, and the lesson offers one text with the parts in order, for one request.
  Notes that use only one of the parts say which one is left out, before they start.
- Two copies of the same transcript no longer ask which one to use.
- A lesson that was never written changes number with nothing to confirm. One that has
  notes says which number it had; its section leaves the Word when the new one is
  written, unless you edited it, and the request is announced before it starts.
- Renaming or moving a transcript, saving it with another program or confirming it again
  never writes the lesson, and spends a request, a second time: only its words count.
- Underlining the slides, or a cloud folder saving them again, does not write the lesson
  again either: MyNotes compares the words of each page. If it cannot tell, as with a scan,
  it keeps your notes, says so and leaves the choice to you.
- The list of sources before writing names the slides even if the transcript is missing.
- Adding a course with a name you already have changes nothing and says so. From the first
  setup and the terminal it used to overwrite the language, style and folders of the
  real course.
- A new course can be told which language is spoken in class (`course add
  --lesson-language`), for the transcription and the notes. If only the language of the
  notes is given, the lessons are taken to be in it. Every course created by the apps
  used to be English.

Not certified: Windows and Linux recording on real computers, and Codex or
Antigravity confined to the workspace. One real 18,000-word lecture was written
with Hydrogen, Luna and Terra; other long lectures were only replayed from saved
answers. Interrupted topic-by-topic jobs of 0.4.1 need a new request.

## Go back to an earlier version

The versions installed before stay on the Mac until you remove them. From a source checkout:

```sh
zsh scripts/install-mynotes.sh --list-versions
zsh scripts/install-mynotes.sh --rollback VERSION
```

Courses, preferences and Word files are not touched. This changes the engine only: an app that needs
a newer one will offer to update it again.

## Earlier versions

- **0.4.1** Separate models for chat and notes; Codex writes a lesson in one pass and its saved
  answers can be delivered again without a request.
- **0.4.0** The three agents start with the same instructions and the same greeting.
- **0.3** Library, lesson management, week and month calendar, collection trash, model catalog.
- **0.2** First public previews: Capture, local transcription and its queue, one Word per course with
  backup and undo.

The full notes of those versions are in `docs/UPDATES.md` of tag `v0.4.1`.
