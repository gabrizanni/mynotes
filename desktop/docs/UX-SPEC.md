# MyNotes app: UX spec (Tauri 2 + React)

**Core decisions:**
- The UI is one calm window, plus a floating recorder capsule and a tray icon.
- Pages use a pale cream Paper canvas with warm ink, close to Wispr Flow. Each screen has one lavender primary button with an ink label (13.15:1). Coral appears only as the bookmark ornament; the MyNotes blue is kept for links and the logo tile.
- Onboarding asks its questions while about 1 GB downloads. The first value, a sample of your note style rendered in Word, arrives in about 3.5 minutes.
- Every backend status gets one human label and one fix.

## 1. Information architecture

| Sidebar (⌘/Ctrl 1–5) | Route | Contents |
|---|---|---|
| Today / Oggi | `/today` | Next-lesson hero, "Needs you", today's lessons, Finish-setup card |
| Calendar / Calendario | `/calendar?view=week\|month&d=` | Grid, lesson popover, Schedule lesson |
| Courses / Corsi (courses nested) | `/courses/:code/{lessons\|notes\|style\|profile\|files}` | Course workspace |
| Library / Raccolta | `/library?course=&q=&unassigned=1` | All audio and transcripts, import, unassigned, hidden |
| Activity / Attività | `/activity` | Transcription queue and notes jobs |

- **Sidebar bottom:** a recorder status row ("Next: Statistics 10:15"), Assistant (⌘J opens a right panel), and Settings.
- **Settings:** `/settings/{assistant|transcription|recording|calendars|general|profile|diagnostics}`.
- **Other routes:** `/lessons/:id` (a split view inside Library at ≥1100 px) and `/welcome/:step`.

## 2. Onboarding (target: 3½ minutes to first value)

**Rules**
- **Install in the background:** the install starts when the assistant is picked (`setup_runtime.py --provider X --progress-file`). A header pill shows "Setting up · 62%". Expanded, it shows the stage title, "LibreOffice 212 / 300 MB" and "Last data 4 s ago".
  - After 60 s with no data while downloading: "Waiting for network. Downloads resume on their own." Never while unpacking, installing or testing, which say nothing for minutes.
  - On `failed`: "Setup paused: {error}. [Retry]" (the install resumes where it stopped).
- **Draft, then save:** answers are kept in a local draft and saved in order once the `mynotes` command is available. If the user is faster than the download, an interstitial reads "Almost there, finishing downloads" with a live checklist.
- **Resume:** on launch, open the first incomplete required step (1, 2, 4, 6, 7, 8, 9). Completion is read from `config show --json` (`onboarding.completed_groups`), `doctor --json` and the app's own `onboarding.json`. Skipped optional steps become Today's "Finish setup" card.
- **Header:** three labeled segments, "Setup · Your course · Recording". Back always works.

| # | Title EN / IT | Inputs → backend | Primary / secondary | Skip? |
|---|---|---|---|---|
| 1 | **Your lectures, turned into study notes.** / **Le tue lezioni, trasformate in appunti.** Body: "Record, transcribe on this computer, and get one Word file per course that grows lesson by lesson." / "Registra, trascrivi su questo computer e ottieni un Word per corso che cresce lezione dopo lezione." | Language EN/IT (defaults to the OS language) → `preferences --language` | Get started / Inizia | No |
| 2 | **Choose your AI assistant** / **Scegli il tuo assistente AI** | Three cards: Claude Code, Codex, Antigravity, each with "Uses your Anthropic / OpenAI / Google account". Choosing one starts the install. | Continue / "Which should I pick?" | No |
| 3 | **Sign in to Claude Code** / **Accedi a Claude Code**. "We'll open your browser. Come back when you're done." | Spawn `claude auth login` / `codex login` / `agy`. Poll every 3 s for up to 5 min (`doctor --json --provider`, `checks.agent.status`). | Sign in / Do this later | Yes |
| 4 | **What stays on this computer** / **Cosa resta sul tuo computer** | Two columns. *On this computer:* recordings, transcription, notebook, settings. *Sent to {provider} when you generate notes:* transcript, selected slides, relevant images. "{Provider}'s terms and possible usage costs apply. MyNotes has no account and never sees your password." | I understand / Ho capito | No |
| 5 | **What do you study?** / **Cosa studi?** | Textarea plus optional goal chips (exam / understanding / exercises / work / personal) → `profile --background TEXT`, or `--skip` | Continue / Skip | Yes |
| 6 | **Add your first course** / **Aggiungi il tuo primo corso** | Name*, the only answer needed; lecture language; notes language; type (Theory / Exercises / Case studies / Programming / Mixed → `kind`); a large box, **"What is the course like?"** (how the lecturer teaches, what counts, what is hard → `--context-answer`). Closed until asked for: hard topics (tags) and, last, exam format (with a "Don't know yet" chip). → `course add --name --notes-language --settings-json {kind,languages,assessment,difficult_topics,preferences} [--context-answer]` | Continue / Back | No |
| 7 | **How should your notes read?** / **Come vuoi i tuoi appunti?** | Detail: Concise / Clear / Detailed. Layout: Prose / Balanced / Lists. **"In your own words"** (up to 2,000 characters → `preferences.note_instructions`; emptied, the engine forgets it). Images: None / Essential / Explained, plus a "max per lesson" stepper. Recap on/off with its language. Review questions 1–5. A live preview card sits on the right. Saved via `--settings-json style` or `style edit --course`. | Use this style / Open sample in Word (`style preview --course`) | No (defaults are fine) |
| 8 | **Where are your course files?** / **Dove sono i file del corso?** | What MyNotes *reads*. Slides and readings: drop zone or "Choose folder", or none. Recordings: "MyNotes records them" or "I already have them in a folder", any folder, also one with several courses (`recordings_found` says whose they are). The student's own notes from class: none for now, or a file. Asked with `course link CODE PATH --dry-run --json`; nothing is linked here. | Continue | No (defaults are fine) |
| 9 | **Where do the notes go?** / **Dove vanno gli appunti?** | Where MyNotes *writes*. "A new Word", with its name and its folder, or "A Word I already have": the lessons are added at its end. Then when: "Add them to the Word right away" or "Let me read them first" (`--publication-mode review`). Every choice of the two pages goes in one `course link`, and none is made when nothing was chosen. Whatever the engine asks (`NEEDS_SELECTION`) has its answer on one of the two pages. | Continue | No (defaults are fine) |
| 10 | **Add your class schedule** / **Aggiungi l'orario delle lezioni** | Tabs: Calendar link (HTTPS/webcal), Google Calendar (paste the link, plus a 3-step "find your private iCal address" guide). Period and timezone. Runs `capture configure`, then `capture connect --file` (`importMode: courses`), then `capture dashboard --json`. "Connect calendar" says what it does. Then it shows what is recorded and what is not, as in Settings (Calendars below), and one line for the events left out, with the reasons a click away. No rule is sent for the course: the engine finds it by its name. When no event has the name of a course, it says that nothing is recorded and has the student choose which names are lessons, before going on. | Looks right (Go on without recording) / Remove calendar, asked first (`capture unsubscribe`) | Yes |
| 11 | **Let MyNotes hear your lectures** / **Fai ascoltare le lezioni a MyNotes**. "Audio stays on this computer. Next, macOS asks to allow *MyNotes Capture*, which is our recorder. Choose Allow." | Recorder on with schedule paused (`capture enable`, `capture pause`), then `capture test`, then a timer and an in-app player. "Do you hear yourself clearly?" | **Yes, I hear it** (`capture confirm-test --audio PATH --audible-confirmed`) / Change microphone (opens OS input settings) · Try again | Yes |
| 12 | **Record scheduled lessons automatically?** Off by default. "Your computer must be awake, lid open." Shortcut test: "Press ⌥⇧⌘R" (Alt+Shift+R on Windows and Linux). The step is checked once the press is detected. | `capture resume` turns it on; leaving it off keeps `pause` | Turn on / Not now | Yes |
| 13 | **Make your first notes** / **Crea i tuoi primi appunti** | "I have a recording or transcript": drop it → `transcription-queue import-audio`, or `prepare --transcript`, then Generate (runs in the background). "After my next lesson": finish. | Generate / Finish | Yes |
| 14 | **You're ready.** / **Tutto pronto.** A summary, with skipped steps listed as "Finish later". | none | Open MyNotes | n/a |

**After the first setup**
- The steps on another day write nothing about a course by themselves: they ask which course to go on with, or lead to "Add course".
- **A first transcript:** the number read from the file name ("Lezione 4 scorte.txt") is proposed and can be corrected.

**Errors**
- **Sign-in states:** `missing` → "Claude Code isn't installed. [Open install guide] then [Check again]". `incompatible` → "Update Claude Code to continue. [Open update guide]". `unverified` (Antigravity has no status check) → "Finish sign-in in Antigravity, then [I've signed in]". `ready` → a check mark and auto-advance after 800 ms.
- **Calendar codes** from `capture_links` map one-to-one. For example, `GOOGLE_FEED_UNAVAILABLE` → "Google won't share this calendar publicly. [Paste your private iCal address]".
- **Mic denied:** "Microphone is off for MyNotes Capture. [Open Privacy settings]".
- **Mic test:** it counts as heard once it sounds. One that never started, or that this computer cannot play, says so and is made again; an earlier test never stands in for it.

## 3. Main screens

**When MyNotes cannot work.** With settings it cannot use, or without its work folder, every engine method answers the same refusal (`error.data.code`, docs/SERVE.md). One dialog over the whole window, which cannot be dismissed, says why in the engine's words and offers the way out: put the settings back, start with new ones, try again, or make a new work folder after a second question. It goes away by itself when the disk or the folder is back; the page under it stays as it was. No page shows its own version of this.

**Shell**
- Sidebar is 232 px wide on `bg.sunken`. The window opens at 1200×800, minimum 960×640.
- The Assistant panel docks on the right, 360 to 400 px wide with the window, and never covers part of a page: pages lay themselves out in the width they have left (`@container page`), not in the window's. Under 1240 px the sidebar keeps only its icons while the panel is open. Under 824 px (small window with enlarged text) the panel takes the place of the page, until it is closed or the student goes to another page.
- Closing the window leaves the app in the tray, on a Mac in the Dock. Quitting during a job asks: "A notes job is running. Quit anyway? Progress is saved."

**Today**
- **Hero:** a light feature panel (deeper cream, hairline, coral bookmark) showing the next lesson, its time, course and recorder chip, plus **one** primary action chosen in this order: live recording (Stop), a recording that waits for its microphone (Stop, "Waiting for the microphone"; a denied permission comes first), blocking error (Fix), `AWAITING_APPROVAL` (Review), a transcribed lesson without notes (Generate notes), the newest lesson when it is only recorded (Transcribe and create the notes), otherwise Record now.
- **In progress:** right below the hero, while something is being transcribed or written: the same line and bar as Activity (`features/live`), with the lesson as a link. A queue in pause says so here.
- **Below it:** "Needs you" (up to 5 rows, "See all" goes to Activity), a timeline of today's lessons, and the Finish-setup card.
- **Empty state:** "No lessons today. [Import a recording]".

**Courses**
- **Add course:** the pages 6 to 9 of the first setup by themselves, in a window of their own (`#/courses/new/<page>`) with their names on top. Only the name is needed: languages and style start from the course added last, the recordings from the folder the other courses use, and the page says so.
  - The course is added once, after its style. Before, "Cancel" adds nothing and asks first if something is written; from then on it reads "Finish later". A draft left halfway is found again; it is never the one of the first setup.
  - It ends on the page of the course, or where it was asked from, with the new course chosen and the rest as it was left: a recording or the files being sorted in Library, a lesson in Calendar, a name among what a calendar records, or a search in one; the last three propose their title as its name.
  - A name that is there already, also when the engine answers `EXISTS`, leads to that course; nothing is written over it.
- **List:** cards showing name, next lesson and "Notes updated 2 days ago · Lesson 6".
- **A course:** its page has Lessons and Notes. The ⋯ beside its name, on the page and in the sidebar, has "Course settings", "Open the Word" and "Open the folder" (the last two only while they are there). The settings are a section of their own, with General, Style, Profile, Files and "Back to the course".
- **Lessons tab:** a table with lesson number, date, and recording / transcript / notes chips. Multi-select leads to "Generate notes for 3 lessons"; lessons without a number or with files still to confirm are left out, and the page says so. Each row opens its own lesson by registry id, so two lessons with one number stay apart.
- **Notes tab, course Word card:** Open in Word, Show in folder, History, Undo last update.
  - History is a drawer listing `history CODE`. Each copy opens to be read (`restore ID --copy`: a file apart, never the saved copy itself); Restore runs `restore ID` after a confirmation.
  - Undo ("Undo this update…", never just "Cancel") asks first: the Word goes back to how it was, today's Word stays in History, putting the notes back costs nothing, and a Word that held nothing else leaves the folder. It runs `undo CODE`. Afterwards every page says so, with "Put back in the Word".
  - A Word that was deleted or moved: when the engine can (`can_restore_word`), "Put the Word back…" (`course.restoreWord`) wherever the Word would open. Writing the notes again is never offered for this.
- **Notes tab, notebook card:** Open notebook, plus a NOTA AI tip.
- **Style tab:** the step-7 controls plus "Reset to defaults" (`style edit --reset`). With changes not saved, the sample button reads "Save and open sample in Word". Leaving with changes not saved asks: save, leave without saving, or stay.
- **General tab:** the name of the course, the words that recognize it in the calendar (`aliases`), and when new notes go in the Word. A new name leaves code, folders and Word as they are; the engine adds the old one to the words, and the calendar is read again.
- **Profile tab:** the step-6 form but for the name, saved via `course edit CODE --file`.
- **A course changed elsewhere:** every `course.edit` sends the revision it read (`expectedRevision`). A refused save keeps what was typed, shows the new answers in the other fields and asks to save again; an answer changed in both places is named, with "Use the other version".
- **Files tab:** linked folders (Change / Reveal) with a drag-and-drop re-link preview, and per-lesson attachments (`lesson_sources`: by lesson number, `materials` and `personal_notes`). When the folder has more than one notebook or notes folder the preview asks which, and Connect sends the answer; "Folder connected" appears only for `LINKED`.

**Lesson detail**
- **Header:** course · Lesson 3 · date, status chips, and a ⋯ menu (Edit lesson, Add audio or transcript, Remove or Delete). Edit changes the title, the day, the start time, the course and the number, also after they were given.
- **Main column, audio player:** play, ±15 s, speed 1×/1.5×/2×, and keys Space/←/→. Alternative recordings are listed with "Use for transcription".
- **Main column, transcript:** ⌘F search with match count and ↑/↓, timestamps that seek the audio, and "Open full TXT".
- **Right rail (320 px):** a Notes card (Generate notes button or job status), "Materials found" (the slides and files gathered for the lesson), and recording metadata. With notes in the Word one line says when they were added and how many things there are to check in this lesson; Open in Word is the primary action, then "See what to check" and "Write from scratch…". While the notes are being written it shows the same live line as Activity.
- **One state:** what the engine says is in the Word stays said, whatever a later attempt did. An attempt whose reason is over (the transcript came since) is not shown.
- **Delete:** only a lesson added by hand with no files and no notes (`inventory`, then `delete`). Any other is removed, that is hidden.
- **Removed:** "Remove lesson" offers Undo in its notice, which also says where to find it later; a lesson with the same number can be made again. Opened, a removed lesson says so and offers "Restore lesson" instead of edits. If its number is taken, the message says to remove that lesson first and opens it.
- **File names:** saving asks which files to rename only when the title or the number changed.
- **Only recorded:** "Transcribe and create the notes" (`lesson.process`: one job, one request, through the same sheet, which says that the audio is transcribed first and stays here) and "Transcribe only". Where the engine would not write the notes (no number, notes already in the Word, audio that can't be transcribed) only the transcription is offered.
- **States:** no audio → drop zone for audio or text, and the slides alone are said not to be enough; before the lesson takes place the page says so, and while it is being recorded no file is asked for. Transcribing → the live line of Activity, never a percentage. Multiple sources → "Choose which recording to transcribe": "Use this recording" leads to the choice above. Audio only in the cloud → "Download" in place of the player (`library.download`). Audio file missing → its name and "Find the file" (`library.relink`); a file that is another audio, or outside the recordings folder, is refused with its reason, and a copy of it can be added; the transcript of an audio found again counts at once. Every recording left out → "Use again" in place of Transcribe. A refused transcription says why in the engine's words, with the way out. A TXT the engine can't name (no lesson number, or a shared one) → "Open full TXT" and "Add the number".
- **Cancelled or not recorded:** the page says that MyNotes does not transcribe the lesson meanwhile, and one button takes the mark back ("It took place", "It was recorded"). A lesson without audio gets either mark from the ⋯ menu, with Undo in the notice. "Missed" is only for a past lesson with neither audio nor text.
- **Lesson transcripts (⋯ menu):** which text the notes are written from, "Use this one", "Move…" to another lesson, and "Join them into one text" in the order they were said. The parts are kept.
- **Lesson audio (⋯ menu):** leave a recording out or use it again, move it to another lesson or back to the files to sort (the page shows first what goes with it: `move-audio` with a preview), or add one MyNotes already has. No file is moved or deleted. Two recordings that are parts of one lesson: "They are parts: transcribe all".
- **A recording that failed:** the page (over the ways to add an audio), the calendar popover and Today say why, in the engine's words (`failure` of the session); a cause the engine does not know is said to be unknown. "Recover saved audio" is offered only when something was saved, and says how it ended, not only that it began.
- **Files to confirm:** after a new number over existing files the engine writes no notes (`revision_required`). The page says which number it had and asks for the right transcript, or recording when there is no transcript (`review-sources`); Generate comes back after that. A lesson whose number another one had, still to confirm, links to that one.

**Calendar**
- Week view by default, with a now-line. Month view is also available.
- Blocks use neutral course tints. Conflicts show a dashed border, an icon and a label. In a narrow day the name of the course stays on one line and ends in an ellipsis; all of it is in the tooltip, in the details and for screen readers.
- A change that fails from the details of a lesson leaves them open, with the reason in them; so does a course that could not be given. A recorder that does not start again says so under its notice.
- Toolbar: Today, ‹ ›, view switch, Schedule lesson, Refresh. Without a calendar and without lessons only Schedule lesson is left, with one way to connect a calendar.
- **What is recorded:** the subtitle says that scheduled lessons record by themselves, and names the flags of the exceptions. What stops all of them (recorder off, stopped or paused, no microphone) is a notice over the grid that fixes it there. The details of a lesson say "Records by itself" or why not: at the same time as another one, same course and number, left out here, not a lesson of the courses, cancelled, gone from its calendar.
- **Conflicts:** the recorder takes neither lesson. "Record this one" leaves out the others at that time, that once; "Don't record" leaves this one out. Two lessons with one number can change it.
- **An event without a course** is recorded only where the student said that every event is, or that one alone ("Record just this once"). It stays in the grid with "Won't be recorded", and is neither in Today nor in Library. Its details give it a course there is, or lead to the pages of a new one, which propose the name of the lesson; by default all the lessons with that name go together, and the calendar gives the course to the next ones (`rule` of `capture.assign`). For a name whose words are in the name of other lessons, the rule is on the whole name (`exact`).
- **Asked over the grid, and in Today:** a calendar connected before only lessons were recorded goes on recording everything, and the student is asked whether its events without a course are lessons, with the two answers in the notice. When no calendar has the name of a course, the notice leads to its settings.
- A calendar that did not refresh is named over the grid, with the day of its last refresh and the way to its settings.
- The time zone is written only when a lesson shown was planned in another one.
- An edit saves only what was changed: a lesson with a new name still follows the time of its calendar. Local edits come with "Restore from calendar". A lesson added here can be deleted, or hidden when it has files or notes; one of the university's calendar can only be left out of the recordings.

**Library**
- Search and filters (course, Needs a course, Hidden). Hidden lists removed lessons, each with "Restore lesson".
- Lessons still to come go last, soonest first.
- Drag audio anywhere to import: `inspect-audio`, then pick a target per file, then `import-audio`. Files the engine can't take are listed by name, each with the reason, and the others go on. A copy that has begun can't be stopped: the dialog offers "Keep working" and a notice tells how it ended.
- On a wide window the first item opens by itself and stays open while newer files arrive.
- Without courses, an empty Library and a recording to sort offer "Add course" instead of an empty choice. With courses, a recording to sort offers it beside the list of them.
- **Next step:** the details have one main button, what the file needs now: course, number, audio, transcript, notes, Word. A lesson that is only recorded has the two buttons of its page: "Transcribe and create the notes", which opens the same sheet, and "Transcribe only". A lesson that is done, or being worked on, says so and links to its page.
- **Sort into courses:** with two or more files without a course a notice opens one window for all of them. One course at a time; MyNotes ticks those whose name looks like it and proposes the numbers; "Transcribe now" is off, and says how many it would start.
- "Added" is said only when the library then shows the files in that course. Why it was not stays beside the button until the next try.
- "Check files again" (`library.verify`) is in the ⋯ menu, with what it is for: MyNotes does it by itself when it opens.
- **A new course** is never made from its name alone: "Add course", here and in the calendar, opens its pages (`#/courses/new/…`) and comes back with the course chosen, and with the numbers, the ticks and the switches as they were left. Called off, nothing has changed.

**Activity**
- **Sections:** In progress / Ready to transcribe / To check / History, plus Notes jobs (from `batch-status`).
- **Controls:** Pause/Resume all, "At the same time: 1–4" (segmented), Transcribe all, Clear waiting.
- **Row actions:** Remove, Interrupt, Retry, Retry from scratch, Finish saving.
- **Paused banner:** "Paused · 3 waiting, 1 finishing".

**Settings**
- **Assistant:** assistant and model, thinking depth, a "Use a different assistant for notes" toggle, Refresh models, Sign in / Check again. Uses `preferences --show`, `--models-json --expected-revision` and `models --refresh --json`.
- **Transcription:** parallel jobs; on Windows, `install-speech-model` and `verify-transcription`. The first setup starts the first by itself; Today's **Finish setup** has its button while the model is missing. The same holds for LibreOffice (`install-word-renderer`), on a PC without one that works: its button is also in **Check setup**.
- **Recording:** recorder on/off, automatic schedule, margins, refresh interval, recordings folder, mic test (made, heard and confirmed there), "Recover saved audio", shortcut.
- **Calendars:** connected calendars and their actions, with the events left out and why. The same list as in the first setup (`features/calendar/CalendarTitles.tsx`): under "Recorded" and "Not recorded", each name with how many are still to come, when the next is and all the dates. "It's a lesson" asks for the course and records all those with that name, the next ones too; "Not a lesson" takes them back. Over the lists, a search (`CalendarSearch.tsx`, not for a `mapped` calendar): from three letters on, it shows the names that have the words in their title, or the beginning of the last one, with how many are still to come and the course they are in; one button gives them all the course chosen, the next ones too (`capture.addSearch`). The words saved are listed under it, each with "Remove". What the student already said of a name stays, "Not a lesson" too, and so does a course whose longer name has the same words: they are shown, and not counted on the button. The choice between only the lessons of the courses, as for a new calendar, and every event with a time is always there and counts at once.
- **General:** language, theme, folders.
- **About you:** edit the background answer.
- **Diagnostics:** `doctor` checks with Fix buttons, Verify Word, and **Copy report** (doctor JSON plus versions; home paths and calendar URLs redacted).

### Generate notes flow

1. **Sheet "Notes for Lesson 3 · Statistics":** a source checklist:
   - Transcript: ✓, from the lesson registry. `notes --plan-only` does not say whether there is one.
   - Slides and other files: the names in `sources` of `notes CODE --lessons 3 --plan-only --json`, or in `materials` of a lesson not read yet, or "None found". "Add files" selects the course's folder in the Finder and says how to name the file; the list is read again when the window comes back.
   - What the plan says of each lesson, never what the app remembers: one that is in the Word already is left out and named; one that is written again says why, with the files that changed; one whose slides could not be compared (`not_compared`) says so as information, with "Write from scratch".
   - Lessons without a transcript, or with two, do not hold back the others: "12 lessons ready, 3 without a transcript: 4, 11, 12", "Write the 12 that are ready", and for each of the others the way to complete it (Transcribe, Add audio or text, Choose the transcript).
   - Nothing starts by itself. A transcription asked for from here ends in a notice that says the notes can be created.
2. **Options:**
   - **Quality:** Standard (default) / Thorough (`approfondito`) / Full review (`revisione`), each with a one-line explanation. "Standard usually takes under 10 min."
   - **Review before updating Word:** a course-level toggle.
   - **"More":** extra instructions (`--instructions`), max images (`--image-limit`), focus on lecturer (`--speaker-focus professor`), other lessons for context.
   - **Footer:** "Sends the transcript and selected slides to Claude Code, model X. It uses one request of your subscription.", or that nothing is sent when the notes are saved already.
   - **Every further request asks first**, and names the assistant and the model that will really be used: the saved settings, read again at that moment.
3. **Run:** `notes CODE --lessons 3 --quality X --json`, reading stage lines from stderr. A stepper shows **Checking sources → (Transcribing the audio, for `lesson.process`) → Writing notes (GENERATING) → Formatting Word (BUILDING_WORD) → Updating the course Word (UPDATING_WORD) → Done**, with elapsed time per stage and no fake percentage. The sheet can be minimized; the job lives on in Activity and the Today hero. Stop kills the process; Resume runs `--resume BATCH`. Several lessons are written one at a time, one request each: the sheet says "Lesson 4, 2 of 5" and the Word is updated after each, so a stop keeps the lessons already written.
4. **Outcomes (problem + one fix):** a run that stopped says why in `stop`: its `message` is shown as it is in Italian, its `code` picks the words in English, `next` is the button and `cost` decides whether to ask first. The app deduces none of these.

| Status | Copy | Fix |
|---|---|---|
| COMPLETED | "Lesson 3 is in the course Word." | Open in Word (Undo appears in the toast) |
| COMPLETED_WITH_WARNINGS | "Added. 2 things to check.", and the list | Open in Word · Undo |
| the same, with `lesson_not_written` | "5 of 13 lessons written." and which are missing | Write the other 8… (asks first) |
| `incomplete` (notes that stop before the end) | the engine's reason; never "ready": the lesson's chip says "Notes incomplete" | Write from scratch… (those lessons only, asks first) · Open in Word |
| `stop: lesson_incomplete` | the course Word keeps the fuller notes of before, the part is in the lesson's own Word | Write from scratch… · Open the new notes |
| `reused`, nothing written | "Lesson 3 was already in the Word: nothing changed." | Open in Word · Write from scratch… |
| NEEDS_TRANSCRIPT | "Lesson 3 has no transcript yet." | Transcribe now (`transcribe STAT-L03`), or Add audio or text |
| `LESSON_HAS_TRANSCRIPT` | the engine's words: nothing was changed | Use the new file… (asks first) · Use the text it has |
| `AMBIGUOUS_TRANSCRIPT` | "Lesson 3 has more than one transcript." | Choose the transcript |
| PAUSED_QUOTA | "Claude Code's usage limit is reached. Progress is saved." | Resume |
| PAUSED_AUTH | "You're signed out of Codex." | Sign in (resumes after) |
| PAUSED_NETWORK / PAUSED_SLEEP | "Connection lost / computer slept. Progress is saved." | Resume |
| AWAITING_APPROVAL | "Review the new pages before they join the course Word." | Open preview → **Approve & update Word** (`publish CODE-L03 --candidate PATH`, once for all the lessons of the run: PATH is `publication.candidate`, one Word with every new page). The run's record keeps this status; a finished `notes.publish` of the same candidate in `job.list` ends it |
| COURSE_WORD_MISSING | "The course Word is no longer where it was." The new notes are in a separate Word file | Put the Word back… · Resume (after putting the file back) · I moved it… (the course's Files tab, which finds it) · Open the new notes |
| `stop: course_word_unreadable` / `course_word_not_writable` | the Word does not open / is open in Word or read-only | Put the Word back… · Resume |
| PERSONAL_CONTENT_CONFLICT | "Your edits overlap the new Lesson 3. Nothing was changed." | Ask the assistant to merge (opens the Assistant with this prefilled) |
| NEEDS_REVIEW / STOPPED | "This needs a closer look. Your work is saved." | Ask the assistant · Copy details |

### Assistant panel

- **Context:** a chip shows the current page ("Lesson 3 · Statistics").
- **Suggested prompts when empty:** "Prepare notes for lesson 3", "Make this course's notes more concise", "From now on show every calculation step", "Quiz me on lessons 1–4", "How do I connect my calendar?", "Undo the last update".
- **Messages:** Markdown. Tool runs appear as collapsed rows ("Prepared notes for STAT lesson 3 · 2 min") that expand to show the raw command.
- **Proposals for a calendar:** the assistant changes nothing. Two addresses in its reply, `mynotes:/calendar/record?source=&course=&text=` and `mynotes:/calendar/skip?source=&title=`, become a button when the reply is whole and the calendar and the course are there; any other stays text. The app writes the button from the calendar as it is now ("Record 12 events with “maths” in Mathematics"), with the names under it, never from the words of the link. Pressed, it says what changed and cannot be pressed again; in an old conversation it says that it is so already, or that no event is left.
- **Permission requests:** inline cards with Allow once / Deny.
- **Composer:** ⏎ sends, ⇧⏎ adds a new line, dropped files become path chips, Stop button. If Stop does not get through, a notice says that the reply goes on.
- **Footer:** "Messages go to Claude Code (Anthropic)."
- **Notice above the composer:** when `restrictedToMyNotes` is false and the agent can act (Codex), one sentence says that it can also run other commands without asking first; an agent that only reads (Antigravity, `answersOnly`) says that it only answers. For an agent that can act (Codex) a faint line also stays under the composer.
- **Backend:** each prompt starts `mynotes chat "<message>"`. A real streaming adapter doesn't exist yet (see Gaps). Fallback for v1: a themed embedded terminal (PTY + xterm.js) running `mynotes chat`.

### Recording capsule and tray

**Capsule:** a separate transparent, always-on-top Tauri window, 36 px tall, bottom-center, draggable. Hover or focus expands it to 320 px (title, course, Stop).

| State | Shows |
|---|---|
| Upcoming (≤5 min) | "Statistics in 3 min" · Skip |
| Starting (PENDING) | Spinner, "Starting…" |
| Recording | Red dot + "REC", mm:ss from `currentSession.actualStart`, 5 level bars (only with a real level feed; otherwise no bars), Stop |
| Waiting (`waitingSession`) | "Waiting for the microphone", Stop: the recorder tries again by itself until the lesson ends |
| Saving (exporting) | "Saving audio…" |
| Saved | "Saved · 1:24:10 ✓" · Transcribe, collapses after 4 s |
| Problem | "Microphone blocked · Fix" / "Recording failed · Details" |

**Tray:** a monochrome notebook glyph with a red dot while recording. Menu: status line, Record now, Stop & save, Next lesson, Automatic recording ✓, Open MyNotes, Quit.

**Keyboard**
- **Cmd/Ctrl+K palette:** navigate, Generate notes for…, Record now, Open course Word, Undo last update, toggle theme.
- **⌥⇧⌘R / Alt+Shift+R (global):** `capture start --unassigned --title "Recording 26 Nov 10:15" --duration-minutes 180`; pressed again, it stops that recording. While the timetable records a lesson, it only shows Today. In the window that adds a course it does the same without leaving it, and a toast says so.
- **Record now just before a lesson:** when automatic recording is on and a lesson starts within ten minutes, or is on and about to be recorded, Record now (Today, palette, tray, shortcut) says that it starts by itself and offers "Record now anyway": a recording of its own would take its place.
- **Other:** ⌘J (Assistant), ⌘, (Settings), ⌘+ ⌘− ⌘0 (size of the text, from the webview: `zoomHotkeysEnabled`), Esc.

## 4. Design system

Full palette, measured contrast and token notes: [`DESIGN-TOKENS.md`](DESIGN-TOKENS.md). A unit test (`src/design/contrast.test.ts`) fails any pair below WCAG 2.2 AA.

**Direction:** light and paper-like, close to Wispr Flow. Pale cream canvas, deeper cream for the sidebar and sunken areas, near-white cards, warm ink, one lavender primary action per screen. Flat surfaces with hairlines; warm shadows only for overlays. The coral bookmark is the one brand ornament; the MyNotes blue #163B66 is kept for links and the logo tile, never as a large surface.

**Color (light)**

| Token | Hex | Contrast |
|---|---|---|
| bg.canvas | #FCFBF5 (Paper) | n/a |
| bg.sunken (sidebar) | #F4F2E7 | n/a |
| bg.card / input | #FFFFFC | n/a |
| bg.emphasis (deep cream) | #EDEADC | n/a |
| bg.inverse (feature surface: hero) | #F3F0E2 with a hairline | n/a |
| text.primary / text.brand (headings) | #1B1A17 | 16.79 on canvas |
| text.muted | #67645C | 5.70 canvas / 4.90 emphasis |
| link | #163B66 | 10.94 |
| action.primary (fill / label / hover / pressed / line) | #F0D7FF / #1B1A17 / #E8C6FF / #DFB6FB / #D6B2EF | 13.15 / 11.56 / 10.13 |
| action.soft (soft buttons, selected nav, tags) | #EDEADC with #1B1A17 text | 14.42 |
| control.strong (toggle on, progress, current step) | #1B1A17 | 16.79 |
| focus (2 px ring, 2 px offset) | #2D62FF | 4.71 canvas / 4.04 emphasis / 3.69 lavender |
| border.hairline / strong | ink at 10% / 20% | n/a |
| border.input | #8B877B | 3.20–3.58 (meets 1.4.11) |
| success (text / bg) | #1C6A3B on #E2F1E2 | 5.64 |
| warning (text / bg) | #7C4805 on #F8EBCC | 6.37 |
| danger and recording | #AD2A1E on #F9E6E0 | 5.57 |
| info | #234F87 on #E5ECF5 | 6.95 |
| accent.coral | #F47B62 | 2.58, ornament only: never text, never the only state cue |

**Color (dark):** a warm counterpart, not an inversion. Canvas #171614, sunken #12110F, card and feature #201F1C, emphasis #2A2825. Text #F2EFE6 (15.73), muted #ACA79B (7.54). Primary lavender #E2C8FA with label #1B1A17 (11.50), hover #EAD6FC. Soft #2C2A26. Focus #7C9DFF (5.69 or more on every surface). Input border #7B776D (3.69 or more). Success #7FD6A0, warning #F2BC5A, danger #FF8F80, info #A9C4F5, tints at 14% alpha. The capsule stays dark in both themes (#1B1A17 in light, #2A2825 in dark, cream text).

**Today hero:** the feature surface, not a dark block: deeper cream with a hairline, generous padding, an EB Garamond title in ink, the coral bookmark, one lavender primary action. While recording, only the live dot and its label use the warm red.

**Type:** fonts are bundled locally (OFL), with no CDN.
- **EB Garamond, only at 24 px and up:** Display 40/48 · 500; H1 32/40 · 500; H2 24/32 · 500.
- **Figtree:** Title 20/28 · 600; Heading 16/24 · 600; Body 15/22 · 400; Small 13/20 · 400; Label 13/16 · 600; Caption 12/16 · 500 (12 px is the floor).
- **Times and durations:** Figtree 13/20 · 500 with tabular figures (`--text-time`).
- **JetBrains Mono 13/20:** diagnostics only (raw commands, logs, Copy details).
- Buttons hug their text, because Italian strings run about 30% longer.

**Spacing:** 4 px base: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64. Reading column max width 760 px.

**Radii:** inputs 8, buttons 12, cards 16, dialogs 20, chips and capsule pill.

**Elevation:** surfaces are flat; depth comes from cream-on-cream layering and hairlines.
- e0 and e1 (cards): hairline only.
- e2 (menus, popovers): 0 12px 24px -8px rgba(26,26,15,.10) plus 0 4px 8px -2px rgba(26,26,15,.05).
- e3 (dialogs, capsule): 0 24px 48px -12px rgba(26,26,15,.16) plus 0 8px 16px -4px rgba(26,26,15,.06).
- Dark theme: black at 50–60% plus a 1 px top highlight at rgba(255,255,255,.05).

**Motion:** 150 ms (hover, press), 240 ms (panels, dialogs), 320 ms (capsule expand, step change), easing cubic-bezier(0.4,0,0.2,1). Reduced motion switches to opacity-only at 150 ms and stops any pulsing.

**Icons:** Lucide (ISC). Its 1.75 px outline matches the hairline look, it has the needed glyphs (mic, audio-lines, notebook-pen, calendar-days, file-text), it's tree-shakable, and it works on both platforms. SF Symbols is Mac-only and Fluent is Windows-only. Sizes 16/20/24.

**Components:**
- **Buttons:** primary, soft, ghost, destructive, icon (40 px target).
- **Inputs:** text field, textarea, select, segmented control, stepper, tag input, toggle, drop zone.
- **Containers:** card (with a deep-cream variant), list row (48 px), table, popover, dialog, sheet.
- **Feedback:** toast (in its own row under the page, `aria-live=polite`; 6 s, or 12 s for an error or when it has an action, then it fades; the time stops under the pointer, with the focus inside and while the window is not seen; the same words are there once; an error that matters, such as a save that failed or a recording that did not start, is said next to its control instead, until the next try: `usePlacedError`), banner, empty state (icon, one line, one action), progress (determinate only with real bytes; a stage stepper otherwise).
- **Chips** (icon + label, never color alone):

| Area | Status → label | Tone |
|---|---|---|
| Notes | GENERATING → Writing notes · BUILDING_WORD → Formatting · UPDATING_WORD → Updating notes | info |
| Notes | COMPLETED → Notes ready | success |
| Notes | AWAITING_APPROVAL → To review · PAUSED_* → Paused · COMPLETED_WITH_WARNINGS → Ready, check | warning |
| Notes | PERSONAL_CONTENT_CONFLICT / NEEDS_REVIEW → Needs you | danger |
| Transcription | QUEUED → In queue · RUNNING → Transcribing · COMPLETED → Transcribed · FAILED/NEEDS_REVIEW/OUTDATED → To check · WAITING → Audio not ready | by meaning |
| Recording | SCHEDULED · RECORDING (live) · EXPORTING → Saving · COMPLETED → Recorded · PARTIAL · MISSED (only once the lesson has ended) · FAILED · CONFLICT → Time clash | by meaning |
| Assistant | missing → Not installed · incompatible → Update needed · login_required → Sign in · unverified → Not checked · ready → Ready | by meaning |

## 5. Microcopy rules and glossary

**Rules:**
- Second person, imperative verbs, sentences of 12 words or fewer.
- Every error states the problem plus one fix button. No codes in the UI; codes go in Copy details.
- Reassure when it's true: "Progress is saved."
- Never claim what can't be verified: "Notes ready", not "Notes correct".
- Name the provider whenever data leaves the computer.
- Sentence case. Every string lives in `locales/{en,it}.json`, with ICU plurals.

| Old | EN | IT |
|---|---|---|
| Capture (in the UI) | Recorder (the OS prompt still says "MyNotes Capture") | Registratore |
| Agy | Antigravity | Antigravity |
| agent / CLI / provider | AI assistant | assistente AI |
| effort | Thinking depth | Profondità di ragionamento |
| handout / dispensa cumulativa | Course Word | Word del corso |
| personal notes | Your notebook | Il tuo quaderno |
| publish / preview-first | Approve & update Word / Review before updating | Approva e aggiorna il Word / Rivedi prima |
| approfondito / revisione | Thorough / Full review | Approfondita / Revisione completa |
| link / dry-run | Connect / Preview | Collega / Anteprima |
| sync | Refresh | Aggiorna |
| Da associare | Needs a course | Senza corso |
| quota | Usage limit | Limite di utilizzo |
| doctor | Check setup | Verifica configurazione |
| batch | Notes job | Lavoro |
| parallel | At the same time | In contemporanea |
| speaker focus professor | Focus on the lecturer | Solo il docente |

## 6. Screenshots for the author's review package

1. Step 2–3: assistant choice, with sign-in in the "ready" and "missing" states
2. Step 4: privacy
3. Step 6: course form
4. Step 7: style with live preview
5. Step 8: folder preview with `NEEDS_SELECTION`
6. Step 10: mic test playback and "I hear it"
7. Today (light)
8. Lesson detail with transcript search and the Generate sheet open
9. Generation stepper, plus the `AWAITING_APPROVAL` state
10. Course › Notes with the history drawer and undo dialog
11. Calendar week with a time clash, and Activity with the paused banner
12. Capsule state strip, tray menu, and the Assistant panel in dark theme

## 7. Features with no backend command yet

1. **In-app chat:** `mynotes chat` only launches an interactive terminal app. A `chat --stream-json` mode is needed for each provider, including permission events. Until then, use the embedded terminal.
2. **Live level bars:** Capture publishes no audio level. It needs a level channel.
3. **Pausing a live recording:** `capture pause` only stops future automatic starts. Hide the Pause button until Capture supports it.
4. **Choosing a microphone:** Capture always uses the system default input. "Change microphone" can only open the OS sound settings.
5. **Mic test length:** the test is fixed at 60 s. Stopping it early with `capture stop` still has to be checked against `confirm-test`.
6. **Mic test without a calendar:** `capture enable` requires an existing schedule. An empty `import` might work around it; that needs verifying, or a test that launches the recorder on demand.
7. **Calendar preview:** `capture connect` saves the calendar immediately, and its button says so. What it brings is shown afterwards, with "Remove" (`unsubscribe`); a `--dry-run` flag would show it first.
8. **Local ICS file:** not supported (HTTPS only; `import` expects normalized JSON). It needs a local converter, or the Assistant.
9. **Google sign-in (OAuth):** not supported. Users paste a Google calendar link instead.
10. **Review-first for one run only:** publication mode is set per course. Per run would need a `--review` flag on `notes`.
11. **Resolving an edit conflict:** no command exists. The Assistant handles it.
12. **Sign-in status before install finishes:** `doctor` only exists once the wheel is installed. Either Tauri probes `codex login status` / `claude auth status` itself, or `setup_runtime.py` installs the wheel first. Antigravity stays "Not checked".
13. **Live style preview:** it's a client-side approximation; only `style preview` produces a real Word file.
14. **Listing notes jobs:** no command lists them. The app has to store batch IDs and call `batch-status`.
15. **Tauri-only features:** global shortcut, tray, capsule window and audio playback.
16. **NOTA AI count:** none exists.
17. **Windows recorder:** still under validation (`windows/PARITY.md`).

### Critical files for implementation
- `src/mynotes/cli.py`
- `src/mynotes/capture.py`
- `src/mynotes/notes_run.py`
- `src/mynotes/onboarding.py`
- `scripts/setup_runtime.py`
