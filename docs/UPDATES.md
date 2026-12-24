# Versioned updates and recovery

## 0.5.0 · A Word for every lesson, two desktop apps on one engine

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
- Gemini 4 Hydrogen Medium is the default for Agy, which no longer offers Gemini
  3.8 Flash. A saved model that Agy has dropped stops before any request and asks
  for another one.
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
- The installed service says whose recorder it is, on macOS and Linux. Another
  installation neither stops nor replaces it, and a workspace that was moved or
  deleted no longer blocks it, on Windows too.
- The installer names what it left alone; the setup app shows it.
- An audio file you choose right after downloading it is imported and can be
  transcribed at once: MyNotes waits a few seconds itself, and refuses only a file
  that is still being written. It used to ask you to wait and try again for 90 seconds.

Apps
- The Mac app writes notes without a Terminal, shows the history of the course
  Word and reads transcripts beside the audio.
- `desktop/` is a second app (Tauri) for macOS and Linux on the same engine,
  through `mynotes serve --stdio`. It is new: installers are not published yet.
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

## 0.4.1 · Separate chat/writing models and Codex lesson recovery

- Keep one shared model or choose independent agent/model/effort settings for
  Chat and Note writing. The startup sidebar shows both effective selections;
  Settings → AI agents includes per-activity inheritance and atomic saving.
- The launcher resolves the Chat role; new notes resolve the writing role.
  Legacy shared preferences remain valid and saved jobs retain their models.
- Codex uses a compact single-pass writing contract, full stdin source text and
  preview attachments. Notebook/document evidence no longer becomes invented
  page ownership, and supplementary placement follows substantive narrative.
- Retained successful Codex responses can be revalidated locally without another
  model call. Permission denials have explicit diagnostics and included figures
  need observed full-image inspection. Agy's writing adapter/protocol is unchanged.
- Updating the native app detects an older selected runtime and offers the
  component update before enabling model saving or chat launch.
- Relative source paths resolve from the workspace. Named math operators and
  stacked summation conditions remain editable in Word.

This prerelease bundles the updated native interface and Python backend.
Installation does not regenerate lessons, migrate course data or change saved
model choices. Changes to chat models apply to new chats. Conflicting publication
history or actual content gaps remain preserved for explicit review. Synthetic
and retained-response checks do not certify a fresh real-provider generation.


## 0.4.0 · Shared chat startup

- Codex, Antigravity and Claude Code load the same MyNotes workspace instructions
  and receive the same compact startup prompt and localized greeting.
- Existing custom workspace instructions and provider permissions are preserved.
  Start a new chat to apply the update.

## 0.3.11 · Lesson management and transcription activities

- Edit course, lesson number, title, date and timezone from the lesson detail.
  Preview conflicts, swap numbers, merge duplicate lessons or shift a sequence.
- Confirmed recordings retain their lesson identity after renumbering. Newly
  discovered recordings are matched against course, number and original day.
  Import supports original recording dates and explicit reassignment of duplicates.
- Link or detach recordings and independent TXT files. Select the transcript for
  notes independently from the audio chosen for transcription. Source changes
  require fresh preparation before generating or publishing notes.
- Optionally rename managed copies with recoverable pending operations. Add past
  lessons, mark cancelled occurrences and retain per-file and per-lesson removal.
- Activity shows pending lesson transcription work with course filters and scoped
  batch actions. Course profiles expose saved preferences and contextual editing.
- Includes Finder-style trash recovery and Codex subscription chat startup fixes.

The downloadable macOS application targets Apple Silicon and uses ad-hoc signing.
The release is distributed through the existing prerelease channel.

## 0.2.27: progressive slide placement and independent phase budgets

- Writing and one necessary managed correction each have a separate 20-minute
  allowance, plus two minutes for local validation and Word building. Resuming a
  batch or revising slide placement does not reset consumed time. Standard quality
  still uses one writing phase; model and effort do not change automatically.
- Attaching a PDF to the first lesson does not establish that every page belongs
  there. The coordinator reviews the current transcript, retains relevant pages
  and records pending placement before the next selected prepared lesson. It then
  reads the next transcript and revises the same batch without asking the learner
  to map slides or adding a separate AI review phase.
- Each slide has one main full explanation. Other lessons can reference it or
  explain distinct transcript-supported insights. Relevant exam material absent
  from speech remains inline, clearly marked as supplementary.
- Valid saved writing is revalidated locally instead of generated again. Unknown
  historical consumption blocks new model calls while allowing local recovery of
  retained content. Original responses, failed attempts and correction guards stay
  intact; more time does not authorize a retry of a failed paid correction.
- Pending placement blocks every Word-building/update route. Revised lessons carry
  affected-lesson dependencies so a cumulative Word update remains coordinated,
  preserving personal additions, backups and atomic publication.
- Actual residual deadlines are reported as timeouts. Existing useful-progress
  watchdogs remain separate from the full phase allowance.
- Includes the calendar reliability changes below. The local 0.2.26 update was not
  a separate public release.

The program update affects new commands. An already-open provider conversation
is not automatically sent a replacement startup prompt: explicitly reread its
updated managed instructions or start a fresh chat. Existing batches are not
started or regenerated by upgrading.

## Calendar reliability included from the local 0.2.26 update

- Calendar associations are reconciled before validation. Obsolete inferred
  courses no longer masquerade as timing failures when a valid authoritative
  association exists. Event identity and existing legacy destinations are retained.
- Complete-calendar import isolates malformed events/recurrences and respects
  minimal cancellation notices. Recognition and rule changes invalidate cached
  interpretations without losing failed-refresh backoff.
- Lesson rows and the banner distinguish scheduling blocks from recording,
  export and saved-audio states, with specific corrective guidance.
- Native validation quarantines individual bad events, blocks duplicate audio
  targets and stops fresh late starts at lesson end. Periodic staged recovery,
  permission-transition retry and crash-segment preservation are covered by
  isolated regressions. These do not establish a real microphone/classroom trial.

## 0.2.25: recording names and associations

- Separate numeric groups in filenames are no longer joined into a lesson number.
  Filename-derived metadata follows Finder renames; explicit assignments and
  capture/calendar links retain their precedence.
- Lesson IDs consistently accept numbers 1–999. Missing lesson context or optional
  material extraction falls back to the course ASR profile instead of rejecting
  queue admission. Truly unknown courses still export completed TXT into `Dubbi`.
- Pending jobs refresh their association before admission; active settings remain
  frozen. Existing transcript text, personal TXT names and cancelled work survive
  reconciliation. The source-bound lesson and coordinated Word behavior from
  0.2.24 remains available.

## 0.2.24: source-bound lessons and coordinated notebooks

- Source contributions can span lessons while retaining origin and evidence
  identity. A provisional source association remains distinguishable from
  confirmed teaching coverage; valid existing text is reused before generation.
- Scoped revisions preserve prior decisions and valid content. Coordinated updates
  publish one cumulative Word with a backup and atomic replacement, preserving
  personal additions and reporting localized conflicts. Undo remains available.
- Codex, Agy and Claude integration instructions follow the same source and
  revision rules. Existing course batches are not resumed by upgrading.

## 0.2.21-0.2.23: queue execution and real-file libraries

- Shared local ASR slots, precise elapsed time and serialized queue controls
  distinguish preparation, inference and finalization. Closing the window stops
  new admissions while active jobs finish saving.
- Recordings follow the selected audio collection and its archives. Transcripts
  follow actual TXT files and remain usable without original audio. Refresh does
  not recreate deleted TXT files or resurrect removed originals.
- Transcript rename changes the actual TXT independently of the audio. Agents
  inspect all unassigned TXT candidates and can assign and move them without new
  ASR, preserving manual edits and avoiding overwrites.
- Optional verification failures retain available primary text with an explicit
  warning. Unreliable timestamps are omitted rather than invented; an unknown
  course does not make a saved transcript incomplete.

## 0.2.20: usable transcripts with disclosed uncertainty

Since the previous public 0.2.13 preview:

- Capture reads supported audio from the chosen originals folder, including
  externally added recordings. Technical files remain private. Completed
  transcripts export as course-organized TXT and unchanged originals archive
  under `processate`; the historical `processed` folder remains readable.
- The recording library and queue share backend actions for removal, targeted
  interruption, retry, fresh transcription, selective recovery and incomplete
  archiving. Transcript work can run while another recording is being captured.
- WhisperKit uses indicative segment timestamps without a decoder prompt.
  FluidAudio checks doubtful local windows. After a completed independent check,
  residual text disagreements become warnings rather than blocking the lesson.
  The TXT and note writer retain uncertainty markers and private alternatives.
  Structural timing errors, changed sources, unavailable tools and incomplete
  checks still block publication. The selective 30% audio limit remains.
- Stable personal notebooks and course handouts remain distinct. `prepare`,
  `generate`, then `update` reuse saved preferences, publish with backups in
  automatic mode and support `undo`. External Word changes still stop updates.
- Operational agent requests take precedence over optional onboarding.
  Single-call writing is the default; deliberate multi-part writing remains an
  explicit choice. No automatic paid retry is introduced.

Completion means usable automatic transcription, not human verification or a
measured accuracy guarantee. This preview remains ad-hoc signed and is not
Apple-notarized. Existing recordings are not automatically retranscribed on
update. Keep the previous runtime and a private backup; update only when the
recorder and transcription workers are idle.

Download the intended new DMG, replace the MyNotes setup app in Applications, and reopen it. Component setup prepares a versioned runtime and switches the `current` launcher target only after its checks pass. Completed setup/download work is reused on retry. Earlier runtime versions remain available for rollback. The update is explicit; no unattended GitHub publication or automatic legacy migration is performed.

Capture holds an exclusive lease during recording and export. Both update and rollback defer while it is held. For an active, idle Capture workspace, the installer stops and restarts the LaunchAgent around the update and refreshes its Python runtime path. A recorder that belongs to another workspace is left running. If the recorder's workspace was moved or deleted, the update continues; enable Capture again from the current workspace. Whatever the update survived is printed as `MyNotes notice [code]: …`; the setup app shows those lines, translated, when it finishes. Rolling back to a version without Capture requires disabling the recorder first. Failed dependency installation preserves the previous selection and removes the incomplete installation.

After an app update, check microphone access again with a short recording and playback. A successfully verified executable alone does not verify microphone authorization or the audio you need.

## Advanced recovery

The retained manual ZIP installer supports `--list-versions` and `--rollback VERSION`:

```sh
zsh scripts/install-mynotes.sh --list-versions
zsh scripts/install-mynotes.sh --rollback VERSION
```

Run these from a verified standalone release with its required Python available. They do not overwrite course preferences or generated handouts. `mynotes setup` revisits component checks; `mynotes doctor --json` reports next actions separately for installation, provider, transcription, Word and Capture.

No current release performs a private-workspace schema/database migration. Before introducing one, create a timestamped backup and document the transition. Updates must never reprocess lectures, replace generated handouts or discard personal settings.

For a development clone, preserve local modifications before updating. Do not use an automated update to discard them.


## 0.2.11 candidate: calendar connection repair

This candidate fixes Google Calendar embed links being accepted as feeds and then
failing with a generic parser error. Single-calendar Google embed URLs now resolve
to their public iCal feed; unavailable public calendars prompt for a private iCal
subscription address. There is no Google OAuth or sharing-permission change.

A verified connection is saved only after the feed has downloaded and parsed.
Existing failed sources can be corrected in place, preserving IDs, exclusions,
associations, recordings and transcripts. Error messages distinguish HTML pages,
network/TLS failures, unavailable feeds, invalid calendars and incompatible helpers.
Permanent errors wait for correction or manual retry; transient failures retain
the fifteen-minute retry and the last successful timetable.

Install through the normal versioned updater. App, Python backend and Capture
helper must come from the same candidate package. No course database migration
or retranscription is required. Earlier runtime versions remain available for
rollback. Validation and publication status must be reported with the candidate;
this entry alone does not imply a published or installed release.


## 0.2.12: reliable local writing recovery and Word reuse

Leading-zero evidence aliases are normalized only when uniquely supported by the
request inventory. Every change is reported; raw results, source packs and original
failed-process records remain immutable. `recover-batch` diagnoses without writes;
`--apply` can certify a complete verified SUCCESS stream rejected by an old local
reference check. Incomplete, changed or genuinely failed model results remain blocked.
Content defects are reported together where independent; they never trigger a
silent paid rewrite. `batch-status` identifies local review and preserves active time.

UNKNOWN speakers no longer block ordinary lecture-supported insight. Explicit
professor focus warns if the voice cannot be isolated; no speaker is invented.
Shared writing keeps its cumulative budget and reserves two minutes for local work.
Cumulative usage snapshots are counted once per conversation, with thinking and
cache separate. Word failures preserve validated content for local-only rebuilding.

Standalone builds contain just the selected lesson. `build-batch --mode both`
creates separate and fresh cumulative candidates from structured content, with
hashes and reuse checks. Building does not publish academic notes. Existing Google
Calendar conversion/repair, recordings and transcription associations are retained.

Upgrade through the normal versioned installer. No workspace migration, new academic
ASR, lecture rewriting or source conversion is required. Busy Capture defers the
update; previous runtime versions remain available for rollback. This release is
prepared and verified locally; that does not imply hosted CI, Apple notarization,
GitHub publication or new real-model generation acceptance.


## 0.2.13: quiet Capture updates and usable saved recordings

Capture refreshes local status silently, preserves the current view and discards
obsolete reads after commands such as Stop. Active work is checked every five
seconds and idle views every fifteen, while visible and foreground; calendar
subscription synchronization remains separate. Idle calendar updates no longer
scan the audio library each time. Window queue heartbeat remains independent.

The recording archive uses All / To transcribe / Transcribed, with the Trascrivi
button and bulk action retained. Saved partial audio remains transcribable with
its coverage warning; missing association is separate from transcription state.
Actual audio/ASR errors include a cause and next action. Existing valid results
remain visible even for partial recordings.

`transcribe --recording ID` and matching `transcription-status` work without a
course/lesson or open Capture window. Lesson/audio selection resolves Capture
identity first and reuses the same locks, saved profile and validated transcript.
No automatic ASR starts when recording ends. Existing external audio and material
paths stay supported; plain text never acquires invented transcript timestamps.

Update using the normal versioned installer. No workspace migration, academic
rewriting or automatic retranscription is required. Previous versions remain for
rollback; an active recording/export defers installation. Package, installed-app,
UI and real-microphone checks are separate from synthetic regression results.

## 0.2.14 — local Capture reliability candidate

Original-audio catalogue, arbitrary external filenames, private working files,
course TXT exports and recoverable archival. Queue removal/reinsertion, active
cancellation and fresh retry share backend action availability with the native UI.
Independent stable recordings may transcribe while microphone capture continues.
No automatic transcription or note generation. Public publication is separate.


## 0.2.15 — integrated local candidate

Integrates the Capture recording collection and recoverable queue with stable
course notebooks, automatic Word updates with safety backups, and undo. Concrete
requests take precedence over optional course-context setup in every managed
integration. Agy uses a single-turn writing request by default in both CLI and
direct adapter calls; explicit multipart recovery remains available. Evidence
stays complete in bounded input files. Performance and real-provider validation
are reported separately from synthetic regression tests. No public release is
implied by this local candidate.


## 0.2.16 — segment timing for local Argmax transcription

New Argmax attempts keep model-derived segment timestamps and the saved glossary,
without requesting word alignment. This avoids the WhisperKit 1.1.0 prompted
word-timing defect tracked upstream as issue 542. Timing mode is recorded in
results and pass caches; existing valid complete transcripts remain reusable.
Missing confidence is no longer treated as certainty. Average log probability,
when available, supplies a labelled proxy rather than a calibrated accuracy.
Timestamp failures include the segment, interval and specific violation.
Original audio and failed attempt diagnostics remain preserved.
# Local 0.2.28 implementation

Complete notes requests now have a foreground `notes` command that owns retained
response recovery, progressive slide organization, standalone/cumulative Word
delivery and the existing safe course update. Candidate-only commands retain
their previous meaning. Managed chat instructions select the complete path.

Successful Agy corrections containing descriptive finish-tool metadata can be
recovered locally without another paid call. Raw responses, original attempts,
model allowances, personal edits and publication approval preferences remain
protected. Rendering timeouts are independent of the model phase allowances.
Cached speech must retain a verified binding to the current original audio;
changed recordings never trigger implicit ASR. Explicit partial-coverage metadata
and known Capture interruptions survive TXT edits and source-pack preparation,
including checks of historical prepared packs before a contiguous notes run.

This entry describes the local implementation; it does not certify hosted CI,
public release, a personal installation or completed real-provider runs.


## Agent instructions correction after the local 0.2.28 update

Complete notes requests stay with the coordinator through their requested lesson
range and Word delivery. Recoverable transport/render errors route through saved
status and local recovery, without offering model downgrades, slide omissions or
whole-lesson paid rewrites. Candidate creation and publication are distinguished.
Manual application and Microsoft Word checks belong to the user; routine Computer
Use is excluded. The writer checks actual slide explanations within its existing
writing phase rather than treating unrelated citations as coverage. Startup text
and managed exports carry the same instructions without the duplicate priority block.
This is an instructions-only correction, not a new generation or public release.

### 0.3.8 — Collection dates, calendar width and external chat

Collection dates now use the saved effective calendar occurrence, including local
changes to date, time, timezone and title. Native lesson details prefer the same
effective event over an older collection date.

Week-view cards share horizontal space only with overlapping events. Separate
time groups regain the full day-column width; a card can expand into adjacent
columns where there are no overlapping cards.

External chat again opens its executable command file explicitly in macOS
Terminal. This removes dependence on Warp deep-link handling and the default
file association. Launch errors are displayed in MyNotes. Provider authentication
and subscription use continue through the existing CLI launcher.

### 0.3.9 — Codex chat startup and GPT-6.1 Terra

Codex chats explicitly use workspace-write permissions for the private MyNotes
workspace and no longer repeat that working root as an additional writable
directory. This fixes the CLI startup failure when inherited permissions are
read-only. Unrestricted access is not enabled.

The Terra preset now selects GPT-6.1 Terra. Saved model and effort choices remain
unchanged. Codex continues to receive the same common coordination instructions
as the Agy agent, with operational instructions and preferences loaded on demand.
Authentication and model use stay with the installed subscription CLI.

### 0.3.10 — Collection trash and recovery

The Collection sends files to the system Trash using the same operation as
Finder. If the move fails, MyNotes refreshes the Collection after restoring
the source's previous exclusion state. A failed attempt to trash a single
lesson file clears its pending removal while the file is still present.
