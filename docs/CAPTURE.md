# MyNotes Capture: recorder, calendars, transcription

Capture is the small recorder that comes with MyNotes. It records from the microphone of the
computer, also with the app closed, and saves the audio in the folder you chose. It never writes
notes. The app shows it as **Recorder**; macOS asks for the microphone in the name of **MyNotes
Capture**. This page is about the Mac recorder and what the three systems share; the Linux one is in
[LINUX.md](LINUX.md).

## From the app

- **Settings → Calendars** connects an HTTPS, `webcal` or private Google iCal address, with the first
  and last day of lessons. Only the events with the name of one of your courses are recorded: the page lists
  them by name, with the ones that are not, and lets you move a name from one list to the other. You can also
  have every event with a time recorded, for a calendar that has nothing but lessons.
- **Calendar** shows the lessons and lets you change time and title or leave one out: your changes stay on
  this computer, survive a refresh and are never written to the calendar.
- **Settings → Recording** turns the recorder and the automatic recording on and off, sets the margins
  and the folder, and tests the microphone. Automatic recording starts turned off.
- **The computer must be on and awake, with the lid open.** Capture keeps it from falling asleep only
  while it records or waits for a lost microphone; it cannot wake it. A Windows laptop on battery also
  keeps its screen on, and does not lock by itself, until the recording ends: plug it in if you can.
- A notification says when a recording starts, does not start, is interrupted or ends, when its audio is not
  saved and when a lesson was not recorded. On Windows it makes no sound; with "Do not disturb" on, it is only in
  the notification list.
- Make a test and listen to it before you count on a scheduled lesson. A saved file alone does not
  prove that the voice can be heard.

## From the terminal

The same things for the assistant in the chat and for scripts. Every command accepts `--workspace
PATH`; JSON files must be inside that workspace.

```sh
mynotes capture configure
mynotes capture import --file timetable.json
mynotes capture schedule
mynotes capture enable
mynotes capture status
```

## Complete timetable input

`import --file` accepts a list or an object with an `events` list:

```json
{
  "events": [
    {
      "id": "quantitative-session-1",
      "courseCode": "QNT9",
      "lessonNumber": 1,
      "startsAt": "2026-10-12T10:00:00+02:00",
      "endsAt": "2026-10-12T11:30:00+02:00",
      "timezone": "Europe/Rome",
      "title": "Quantitative Methods"
    }
  ]
}
```

The course must already exist in MyNotes. IDs are optional for static timetables;
the default is based on course and lesson. Reimport replaces the static timetable,
retains other feed sources and marks removed static events cancelled. An existing
ID cannot change course or lesson number. Eligible values are `SCHEDULED`,
`CANCELLED`, and `NEEDS_REVIEW`. Explicit offsets are required for ambiguous local
times around daylight-saving transitions.

## ICS/iCal input

```json
{
  "sourceID": "semester-calendar",
  "url": "https://calendar.example.invalid/teaching.ics",
  "timezone": "Europe/Rome",
  "periodStart": "2026-10-01T00:00:00+02:00",
  "periodEnd": "2026-12-31T23:59:59+01:00",
  "mappings": [
    {"match": "Quantitative Methods", "courseCode": "QNT9", "firstLesson": 1}
  ]
}
```

```sh
mynotes capture subscribe --file calendar-source.json
mynotes capture sync
mynotes capture schedule
```

`mappings` are for a calendar whose titles are not the names of the courses; without them the calendar is
read as the next section says. `match` is a case-insensitive substring of the event title. Only matched lectures
are imported; multiple matches require review. Known `L01`, `Lesson 1`,
`Lecture 1`, and `Lezione 1` title forms supply official numbers. Otherwise the
configured first number starts a stable sequence. Recurrence identity uses the
source ID, UID and original occurrence time, including moved exceptions.

HTTPS and `webcal://` subscriptions are supported (`webcal` becomes HTTPS).
Links may contain private subscription tokens; they are stored privately and
are excluded from diagnostics. Google Calendar `/calendar/embed?src=...` pages
with a single calendar are resolved automatically to their public iCal feed.
If that feed is unavailable, use the private iCal address from Google Calendar
settings; Capture does not change sharing permissions. Other browser pages,
OAuth login, CalDAV and calendar editing are unsupported. Selected all-day events or events without
start/end times must be corrected before import.

The app checks refresh deadlines every five minutes, refreshes due sources at
startup/wake, and defaults to six hours between successful updates. HTTP validators
avoid unchanged downloads. Temporary network failures retry after fifteen minutes
and preserve the last valid schedule. Invalid links, unavailable feeds and other
errors requiring correction suspend automatic retries for a link that never worked; a link
that already worked is tried again at the next refresh. Explicit sync always
allows a manual retry. Explicit cancellations disable the event; unexplained
disappearance becomes `NEEDS_REVIEW` and suppresses automatic recording. When every
lesson still to come disappears at once the refresh fails and the schedule stays. The
teaching period includes the day of a `periodEnd` at midnight. It is bounded to 550 days, feeds to ten sources and downloads to ten
MB each. Refreshes require no AI runtime.

### Without mappings: which events are recorded

`importMode` says what is recorded of a calendar that is read whole:

- `courses`, when nothing is said: the events with the name, the code or an alias of a course. The others stay
  in the schedule as `CANCELLED`, with `reasonCode` `NOT_A_LESSON`: a personal calendar can be connected
  without the microphone ever opening for a dinner.
- `all_timed`: every event with a time.

```sh
mynotes capture dashboard --json    # sources[].titles: what is recorded, by name
mynotes capture set-import-mode --source ID --mode courses
mynotes capture exclude-title --source ID --title "Office hours"
mynotes capture add-search --source ID --course CODE --text "analysis"
mynotes capture remove-search --source ID --text "analysis"
```

`set-import-mode` counts at once, without a network. `exclude-title` says that a name is not a lesson, whatever its
words. The opposite is `capture assign` with `"rule": {"match": "NAME", "exact": true}`. Both last through every
refresh. A calendar connected as `all_timed` before `courses` was there stays as it is, until somebody chooses.

`add-search` records in a course every event whose title has the words, also when the last one is only begun
("analys" finds "Analysis 2560"), now and at every refresh. It says how many it records. A name left out with
`exclude-title` stays out.

Malformed events and recurrence groups are isolated
so unrelated valid lessons can still be scheduled. A cancellation needs only its
calendar identity; missing timing fields in a cancellation do not make it a
timing error. Course assignments are reconciled before validation. Changes to
course recognition, import rules or the selected period force a fresh calendar
interpretation, even when HTTP cache validators would otherwise hide them.

## Settings and manual controls

`configure --file` accepts any of these fields:

```json
{
  "refreshHours": 6,
  "recordBeforeSeconds": 0,
  "recordAfterSeconds": 120,
  "outputDirectory": "/tmp/MyNotes-Recordings"
}
```

Refresh can range from fifteen minutes to one week; each margin is 0–1800 seconds.
For consecutive lectures, only margins are shortened. Of events that overlap one is
recorded and the others become `CANCELLED`, with `reasonCode` `SAME_LESSON` (the same
lesson in two calendars: same times and course, or same title when neither has a course)
or `OTHER_LESSON` (a lesson with a course wins over an event without one; parts of the
same course are one recording until the last of them ends). Lessons of two different
courses at the same time are marked `CONFLICT`, as are two of one course that differ in
number and have no `recordingID`. Other lectures continue normally. A lesson number that is already taken does
not stop a recording: the later lesson, or every one when the number returns each week,
is recorded without it. Only two imported events without a `recordingID` stay in conflict.
Reloads retain the active recording's event and destination snapshots, with one exception:
when the same lesson now ends later in the calendar, it is recorded to its new end. An
earlier end cuts nothing short, and a later one that would run over another lesson is
ignored. Changing its
output directory through the CLI requires stopping/exporting first.

```sh
mynotes capture start --course QNT9 --lesson 8 --duration-minutes 90
mynotes capture stop
mynotes capture pause
mynotes capture resume
mynotes capture test
mynotes capture recover
mynotes capture recover --session ATTEMPT-ID
mynotes capture disable
```

Manual windows must last at most twelve hours. The menu can start the selected
upcoming lecture early; unscheduled course/lesson/duration setup goes through the
agent. Pause is persistent and stops future automatic starts, not an active
recording. Stop saves the current audio. Disable requires stopping and finishing
the export first. Quitting closes the segments and exits without immediate
LaunchAgent restart; login starts the enabled app again. Crashes trigger restart.

Control commands default to waiting ten seconds (maximum thirty). `PENDING` means
the app has not acknowledged the request; inspect `status` or the private response
file before claiming execution. Requests expire after sixty seconds and are
idempotent by request ID. A stop request is acknowledged only after export succeeds
or fails. `RECORDING` acknowledges actual microphone acquisition, not file delivery.

## Storage, partial audio and recovery

The menu shows "Saving audio" while an export is active. Keep Capture open until
it finishes. A failed recording remains visible while Capture is enabled and
unpaused, instead of being replaced by the next scheduled lecture. Inspect the
runtime/session details and preserved segments before attempting recovery.

Configuration: `config/capture.json`. Timetable and runtime: `state/capture/`.
Versions are retained under `state/capture/history/`; commands use a local file
mailbox with responses and attempt manifests. Audio staging is in local application
support, outside synced course folders. Keep the operational workspace local.
Agree on the original-audio folder with the user before the first recording,
then save it with `transcription-queue folder --path PATH`. The legacy default is
`recordings/capture/`; the confirmed user folder may be on a synced drive.
Capture shows the folder and offers Open folder / Change folder.

On the Mac audio is mono 44.1 kHz AAC at 128 kbps, segmented every five minutes. The open
one is an `.aac`, which can be heard up to its last packet (an `.m4a`, which cannot, only
on a Mac that does not write the first), and is put on the disk every ten seconds: a
power cut costs about as much. On Windows the pieces are 16-bit mono WAV at the rate of the
microphone, half a minute each: about 350 MB an hour at 48 kHz, 1.4 GB until 0.5.1.
Pieces of both kinds are joined in one file.

Export validates every segment and total duration, then exclusively renames the finished
file in its destination filesystem. Existing files are retained. Coverage metadata
stays in private native sessions and the recording catalogue; historical sidecars
remain readable for compatibility. Hidden staging and microphone tests are excluded.
All supported audio names appear in the library. Successful validated transcription
exports TXT under `Trascrizioni/COURSE` (or `Senza corso`), then moves the unchanged
original into `processate`. Normalized audio, JSON, caches and logs remain private.
Export/archive failures can be retried without running speech recognition again.

Sleep/termination closes the current segment and preserves the attempt. A wake
within the window resumes the latest interrupted attempt with the same times; the result
is marked partial because of its gap. A recorder that stops mid-lesson (headphones
unplugged, device changed) or does not start is retried until the lesson ends and continues
in the same attempt; a microphone permission that was refused is retried when it is granted.
A recording started by hand does the same until its own end (three hours from the app), also while
automatic recording is paused. After a sleep or a restart of the recorder only a lesson of the
calendar goes on by itself: what was recorded by hand is saved when its time ends. What the
student stops does not start again by itself: not when its export fails, not when the recorder
restarts before the file is saved, not when it was waiting for a microphone. While it waits,
`runtime.waitingSession` of `capture.dashboard` is the attempt that would go on, and `capture stop`
ends it; it is null while recording, and older recorders do not send it.
Startup reconciles stale in-progress state. Closed, unambiguous interrupted attempts are recovered after their window ends.
Multiple attempts require explicit selection rather than picking the largest.
Missing/corrupt segments fail the export of a recording reported as complete. In an
attempt already marked partial they are left in staging and the readable audio is saved.
Staged data is not automatically deleted in this version.

The computer must be awake at the recording time; lid closure and power-off prevent
capture. Capture prevents idle system sleep only while recording, or while a lesson
waits for its microphone; the screen may turn off. On Windows it does so with a
power request, listed by `powercfg /requests` in an administrator terminal. On
battery, on computers with Modern Standby, Windows ends that request 5 minutes after
the sleep timeout; standby begins when the screen turns off, so there Capture also
asks for the screen to stay on, and follows the cable if it is plugged in or out.
If Windows refuses, the recording goes on and the reason is in
`logs/capture.err.log` in the Capture folder. Not yet tried on a real Windows
computer. Capture does not schedule hardware wake. A live LaunchAgent alone does
not prove audio readiness: check permission, runtime state, test audio and file
duration.

Automatic late starts are allowed only before the lesson ends; the final margin
extends a recording already in progress. One invalid or obsolete event cannot
block unrelated valid lessons. Conflicting identities, audio filenames and real
time overlaps are blocked explicitly. After a restart, periodic evaluation
rechecks staged audio after its settling period; failed automatic exports are
not retried in a tight loop, and explicit recovery remains available. Unjournalled
audio segments are retained rather than overwritten when recording resumes.

## Connect and check in one step

Use `mynotes capture connect --file calendar-source.json --json` for a verified
connection. It accepts the subscription payload above, or a link with no mappings:
then only the lessons of the courses are recorded (see below). The command resolves the URL, downloads once and validates
the calendar before writing a new source or schedule. A valid feed with no events
in the selected period is a successful connection with a warning. The selected
period/timezone is not replaced by Google display parameters.

`subscribe` remains available for existing scripts. Synchronization also resolves
Google embed links saved by earlier versions, preserving the source ID, event
identities, recording IDs and local overrides. Successful resolution stores the
feed URL. Replacing a
populated source with a different calendar requires a new connection. A failed
source with no successful import or events can be corrected in place.

JSON failures provide `code`, `message`, `retryable` and `suggestedAction` without
provider response bodies or secret URLs. The dashboard includes these optional
fields while remaining readable with legacy metadata. `capture source --source ID
--json` returns the private subscription only for explicitly editing that source;
it must not be included in public diagnostics.

## Whose recorder it is

What is installed says whose recorder it is: the LaunchAgent on macOS, the systemd
user service on Linux. On Windows `active.json` says it. `capture enable` and
`capture disable` follow it:

- It belongs to this workspace, or none is installed: they act.
- It belongs to another workspace: they refuse, change nothing and print the
  command that disables it there.
- It belongs to a workspace that was moved, renamed or deleted: the current
  workspace takes over.
- Something is being recorded, saved or updated, whichever workspace it belongs
  to: they refuse and change nothing. Retry when it has finished.

On macOS and Linux `active.json` in the Capture home is only a note for the
installer, rewritten at every enable and removed at every disable. The installer stops and restarts only
the recorder of its own Capture home; otherwise it leaves the recorder running
and prints one line about it.

## Recording filenames

Course recordings use the familiar short calendar label and lesson number, such
as `QNT_L14.m4a`, `STAT_L12.m4a` and `DEMO_L11.m4a`. The persistent recording ID
remains private metadata and does not replace these filenames. A short calendar
label can name the file before course association; this does not assign a course.
Free recordings without a lesson retain their title-based unique filenames. A title
that repeats, such as a weekly `FISICA 2`, or whose short name already exists in the
recordings folder, also takes the unique filename, so that no occurrence is blocked.
Existing originals are never overwritten.

Filename inference preserves numeric boundaries: `DEMO 12 2` identifies the
course but leaves the lesson unset; `DEMO 12 (2)` identifies lesson 12 of a copy.
Lesson numbers are 1–999, formatted as `DEMO-L01` through `DEMO-L999`. Renaming
an audio in Finder refreshes filename-derived associations while preserving
explicit assignments and verified capture/calendar metadata. TXT names remain
independent after saving. New TXT files use the audio's current name.

An unknown lesson or unavailable optional glossary never prevents transcription:
Capture uses the configured course profile, or the neutral profile and `Dubbi`
when the course is unknown. Pending jobs reconcile their source association before
admission; an active worker keeps its frozen ASR settings. Changed source bytes
require an explicit retry. Cancelled and completed jobs are never reactivated by
renaming or refreshing.

## How a transcription is checked

On a Mac the engine is Argmax (WhisperKit), on Linux and Windows whisper.cpp. Timestamps are for
whole passages: they help to find a point in the audio and are not precise to the word. The
saved language override and course language remain authoritative. Unknown or
model-derived confidence is not treated as measured agreement.

Timing defects, abnormal repetition and decoder quality warnings identify local
windows. The configured FluidAudio v2 tool verifies only those windows, with
five seconds of context and at most ninety seconds per clip. Clips use exact
PCM sample indices. Overlapping windows are merged, and verification stops
before calling FluidAudio if it would cover more than 30% of the recording.
Each window receives at most one automatic pass. After the independent pass,
text disagreements, different numbers and uncertain boundaries are nonblocking
warnings. The result becomes **Trascritta**, ready for notes; doubtful passages
are marked in the TXT and alternatives remain in private reports. Where alignment
is uncertain, usable primary text is retained; invalid primary intervals still
require genuine, validated secondary timing. Residual quality warnings never
mean human verification. Changed sources, invalid final timing, missing engines,
incomplete independent passes and the 30% scope limit still block completion.

**Ripara passaggi dubbi** (`transcription-queue recover --job ID`) reuses a saved
primary report only after verifying the original hash, attempt identity, report
integrity and normalized audio. Valid clip results can be reused across recovery
attempts. **Trascrivi da zero** always bypasses old pass and clip results. Both
paths retain raw reports, previous text, alternatives and provenance privately.
No final TXT or original-file move occurs until validation succeeds. Already
validated legacy final results remain reusable with the same source/settings;
legacy filenames or matching durations alone never establish source identity.

Configure an existing local FluidAudio CLI through the course transcription
`tools.fluidaudio` path. No engine/model upgrade is needed. Setup does not
install it. Without it, repeated or doubtful passages are marked and the text is
ready; if some times cannot be trusted, the text is saved without them. Capture, direct chat transcription and lesson preparation all use
the same pipeline, shared ASR slot and finalization.

## Queue controls and unassigned transcripts

`transcription-queue clear --json` removes pending jobs only and preserves pause,
originals and previous attempts. `pause` preserves pending jobs for `resume`.
A recovery integrity mismatch never authorizes reuse of a mismatching report:
attested normalized audio is reused only with its intact source/report binding;
otherwise one fresh local ASR attempt is allowed and recorded for that command.
There is no recursive or paid automatic retry.

`capture pending --json` includes external and manual recordings and ranked local
course candidates. `capture assign --file PATH --json` accepts associationState
(`resolved` by default, or `estimated`), a reason and alternative course codes.
Estimates require a reason and cannot override resolved user choices. An estimated
number that is already taken is retained as a proposal on the independent recording,
without overwriting an occupied destination, and the answer is `CONFLICT`. An explicit
number that is already taken is refused and nothing is saved. Valid unassigned TXT exports are in
`Trascrizioni/Dubbi`; originals still archive in `processate`.

## Build it

```sh
uv run python scripts/test_capture_native.py
uv run python scripts/build_capture.py --native-only
```

`MYNOTES_CAPTURE_SIGNING_IDENTITY` signs with a Developer ID; without it the signature is ad-hoc and
macOS may ask for the microphone again after an update. `MYNOTES_CAPTURE_APP` selects a development
bundle and `MYNOTES_CAPTURE_HOME` isolates its files, but not the macOS login service: there is one
per user, and launchd starts it without that variable.

The Windows recorder has a check that needs no microphone and also runs on a Mac with the .NET SDK:

```sh
dotnet run --project windows/capture/tests/MyNotes.Capture.Tests.csproj
```
