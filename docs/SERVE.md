# MyNotes serve: JSON-RPC for desktop apps

**In breve.** `mynotes serve --stdio` è un unico processo di lunga durata che
risponde a richieste JSON-RPC 2.0, una per riga, su stdin e stdout. Un'app
desktop non avvia più un processo Python per ogni azione e non interroga più
quattro comandi ogni cinque secondi: riceve notifiche quando i file cambiano.
I comandi esistenti restano invariati; ogni risultato è il JSON che il comando
stampa. Ciò che può chiamare un assistente AI, la trascrizione, LibreOffice o la rete
gira come job in un processo separato, che sopravvive al riavvio del server.
L'assistente della chat (`assistant.*`) usa lo stesso assistente AI di `mynotes chat`
e manda la risposta a pezzi, con notifiche, mentre l'assistente AI lavora.

This page is the contract a desktop app can be built against, protocol 1.
`mynotes serve --list-methods --json` prints the same method table from the
code; a client should check its method names against it.

## Starting and stopping

```sh
mynotes serve --stdio --workspace "$WORKSPACE"
```

- The workspace is resolved like every command (`--workspace`, then
  `MYNOTES_WORKSPACE`, then the default) and passed to every command the
  server runs. One that was never made is prepared by the first command; one
  that is gone is not (see What the student reads).
- Before anything else runs, the server moves the JSON-RPC streams to private
  file descriptors. File descriptor 0 then reads `/dev/null` and descriptor 1
  writes to stderr, so a stray `print` or a child process (an agent's
  `--version` probe, a queue runner) can neither corrupt nor read the channel.
  Child processes never inherit the channel descriptors.
- Stderr carries human-readable logs only. Do not parse it.
- End of stdin, or `system.shutdown`, stops the server. Assistant replies
  are stopped first, before anything is waited for (see Assistant). Then
  queued requests get `-32800`, requests already running finish and are
  answered (a `job.wait` answers at once with the job as it is), the queue
  lease lapses within 15 s as after a crash, and running jobs keep running.

## Framing

- One UTF-8 JSON object per line (`\n`), at most 16 MiB. A longer line gets
  `-32600` with `id: null` and is skipped; the server continues.
- JSON-RPC 2.0. Batches (arrays) are rejected with `-32600`.
- `NaN`, `Infinity`, half of a surrogate pair (`\ud83d` alone) and endless nesting
  are not JSON here: `-32700` with `id: null`. The server never writes them either:
  a `NaN` in a command's output arrives as `null`. An answer over 16 MiB is replaced by
  `-32603` with `data.code` `ANSWER_TOO_LARGE`.
- A request's `id` is a string or an integer, unique among requests in flight
  (`-32600` otherwise). `params` is an object or absent.
- Responses can arrive in any order: lanes run concurrently.
- The only client notification is `$/cancelRequest {id}`. It cancels a request
  that has not started yet (answer: `-32800`); a running request finishes.
  Use `job.cancel` for jobs. Other client notifications are ignored.
- Server notifications have a `method` and `params` and no `id`.

## Handshake

The first call should be `system.hello {"protocol": 1}`. A different protocol
gets `-32005` with `data.supported`. The result lists every method and topic.

```sh
printf '{"jsonrpc":"2.0","id":1,"method":"system.hello","params":{"protocol":1}}\n' \
  | mynotes serve --stdio --workspace "$WORKSPACE"
```

## Results

A method backed by a command returns `{exitCode, data}`, where `data` is
`json.loads` of the command's stdout. Exit codes other than 0 can still carry
data: `doctor` exits 1 when not ready, `course link` exits 1 with
`NEEDS_SELECTION`, `notes` exits 2 with `NEEDS_TRANSCRIPT`. A command whose
output is not JSON but that exits 0 returns `{exitCode: 0, data: null, text}`.
`tests/test_serve_parity.py` checks, for every fast method, that `data` equals
the CLI's stdout on the same workspace.

Parameters are the command's flags in camelCase. Parameters of type `json`
whose flag takes a file are written to a private file in
`state/desktop-requests/` (mode 0600, the same place the Windows app uses),
passed by path and deleted when the command ends. A value given to a flag is
passed as `--flag=value`, so a value that starts with `-` (a file named
`-x.m4a`) stays a value. A positional parameter (a lesson, a course code, a
backup) and each key and value of an `object<string>` parameter
(`--flag KEY VALUE`) cannot start with `-`: the call gets `-32602`.

## Saving without losing another change

Two windows, the CLI or the assistant can edit the same settings. Read, change
and save with the revision you read; a stale save is refused and writes
nothing.

| Save | Revision to send as `expectedRevision` | Where to read it | Refused with `data.code` |
| --- | --- | --- | --- |
| `course.edit` | optional | `config.get` (or the `config` topic): `data.courseRevisions[CODE]` | `COURSE_CONFLICT` |
| `memory.update`, `memory.reset` | required | `memory.show`: `data.revision` | `MEMORY_CONFLICT` |
| `preferences.saveModels` | required | `preferences.get`: `data.revision` | `CONFIGURATION_CONFLICT` |

A refusal is error `-32001` with that `data.code`. Keep what the user typed,
read again, apply it again and save.

In `preferences.saveModels`, `models.default` can be null until an agent is
chosen: the language is saved alone.

`course.edit` refuses a new `code` for a course that has lessons, and the name of
another course.
It merges: top-level fields of `course` replace the saved ones,
objects such as `style` and `folders` are merged key by key, and new
`persistent_instructions` are added to the saved ones. A new `name` also adds the
old one to `aliases` (unless a course has it as name, code or alias already), so that
the events of the calendar, which keep the old title, stay of the course. A name is
only of the course that has it: at every read and save it leaves the `aliases` of the
others, and in the title of an event it wins over the code of another. A client
that sends back the whole record it read therefore also writes every field it did
not change: without `expectedRevision` it silently undoes a change made since.
Send `expectedRevision`, or only the changed fields. A course revision covers that
course only, so an edit to another course or to the model choices does not
refuse the save.

- With `expectedRevision`: `{exitCode: 0, data: {status: "SAVED", code,
  revision}}`; `revision` is the one to send with the next save.
- Without it, as before: `{exitCode: 0, data: null, text}`.

`courseRevisions` is computed on every read and is not part of the saved
settings. The CLI has the same check: `mynotes config show --json`, then
`mynotes course edit CODE --file course.json --expected-revision REVISION`.

## Errors

| Code | Meaning | `data` |
| --- | --- | --- |
| -32700 | Invalid JSON or UTF-8 | — |
| -32600 | Invalid request, batch, duplicate id, line over 16 MiB | — |
| -32601 | Unknown method | — |
| -32602 | Invalid parameters: unknown, missing, wrong type or choice, or a positional or `object<string>` value that starts with `-` | sometimes `topics` |
| -32603 | Internal server error; `message` is a sentence for the student, the traceback is in the log (stderr) | `{exitCode, code?, detail?}` |
| -32001 | The command failed; `message` is a sentence for the student | `{exitCode, code, detail?, stdout?, stderr?}` |
| -32002 | BUSY: exit 3 with `status: BUSY` | `{exitCode, data}` |
| -32003 | NEEDS_REVIEW: exit 4 with `status: NEEDS_REVIEW` | `{exitCode, data}` |
| -32004 | Unknown job id | — |
| -32005 | Unsupported protocol version | `{supported}` |
| -32006 | The server is shutting down | — |
| -32007 | Unknown assistant session | — |
| -32008 | A reply is still running in this conversation, or 3 replies already run | — |
| -32009 | `library.transcript`: unknown recording, or no transcript yet | `{lectureId}` or `{recordingId}` |
| -32800 | Request cancelled before it started | — |

### What the student reads

`message` is always one sentence in Italian: what happened, what is safe, what
to do. Show it as it is. When an app has something to offer, it reads
`error.data.code`, never the words; the technical detail is for the log only.
Every `-32001` has a code.
An app in another language says it in its own words, by code: `error.data` also has `names`, the
files, folders or courses that `message` names in its order, and `lesson`, the number of the lesson,
when there are any. `tests/test_engine_codes.py` fails when a code has no English words in the app.
A command prints the same record as one line of JSON on stderr,
`{"code", "message", "detail"?}`, when its output is not a terminal.

| `data.code` | What happened | What an app can offer |
| --- | --- | --- |
| `SETTINGS_DAMAGED` | `config/settings.json` is missing or cannot be used, and an intact copy was kept | `config.restore` |
| `SETTINGS_LOST` | The same, and no copy was kept | `config.restore`: new settings |
| `SETTINGS_NEWER` | The settings were saved by a newer MyNotes | Update MyNotes |
| `SETTINGS_UNREADABLE` | The computer does not let MyNotes read them | Try again |
| `WORKSPACE_GONE` | A workspace that was in use is not there | Try again, or `workspace.create` after a confirmation |
| `WORKSPACE_UNREACHABLE` | It is on a disk or a cloud that is not connected | Try again |
| `COURSE_NOT_FOUND` | The course was removed | Read the courses again |
| `COURSE_FOLDER_TAKEN` | `course.link`: that folder is the one of another course, which `message` names | Choose another folder |
| `AGENT_NOT_CHOSEN` | No agent was chosen: `notes.plan` says it before anything else | The settings of the agent |
| `ENGINE_MISSING` | The program that transcribes, or its model, is not complete on this computer | Install or repair the components |
| `WORD_CHANGED` | The course Word is not the one of the last update | Undo and restore are refused; nothing was written |
| `PREVIEW_OUTDATED` | `notes.publish`: the course Word or the notes changed after this candidate was built | `notes.run` with `resume`: a new candidate from the saved notes, at no cost |
| `NOT_WAITING` | `notes.decline`: the notes of this lesson are in the Word already, or are being written | Read the library again; nothing was changed |
| `NOTHING_TO_UNDO`, `BACKUP_GONE` | There is no update to undo; the saved copy is missing or damaged | Read the history again |
| `LESSON_NEEDS_REVIEW` | The lesson changed after its last notes | `library.editLesson` with `review-sources` |
| `LESSON_RENUMBERED` | The lesson has another number now | The same, on the lesson with the new number |
| `LESSON_REMOVED` | The lesson was removed from the list | `library.editLesson` with `restore` |
| `OUTSIDE_COLLECTION`, `OTHER_AUDIO` | `library.relink`: the file is not in the folder of the recordings, which `message` names; it is not the audio this recording had | Choose another file, or `library.importAudio` for a copy |
| `AUDIO_IN_USE` | `library.relink`: the file is the recording of another lesson, which `message` names | `library.editLesson` with `move-audio` on that one |
| `RECORDING_IN_QUEUE` | `library.relink`: the recording waits for its transcription, or is being transcribed | `queue.job` with `remove`, then again |
| `DISK_FULL`, `NO_PERMISSION`, `FILE_GONE` | No space left; a file or folder that cannot be read or written; a file of the student that was moved | `message` says which: try again |
| `SAVING_ELSEWHERE` | Another window is saving | Try again |
| `FILE_DAMAGED` | A file of MyNotes cannot be read | Try again |
| `JOB_INTERRUPTED` | The job was killed, or the computer restarted | Try again |
| `FEEDBACK_INVALID` | `feedback.*`: the report is not one that can be sent; nothing left | Copy it |
| `FEEDBACK_PRIVATE` | `feedback.send`: the technical data name the student, a folder or a course; nothing left | Send it without them |
| `UNEXPECTED` | An error nobody foresaw: `message` is general, `detail` says the rest to the log | Try again |
| `REFUSED` | Anything else | `message` says it all |

An error that starts in the agent has a code of the table of stopped jobs (`offline`, `quota_exhausted`…).

With a `SETTINGS_` or `WORKSPACE_` code every method that needs the workspace
answers the same error and nothing is written. Every job needs it, for its record. `doctor.get` still answers: the same `code` is in
`checks.installation`.

`config.restore` answers `{status, saved_at, courses, damaged_file, message}`.
`status` is `RESTORED` (the last version saved, from `config/history`), `RESET`
(new settings: the same course name finds the same lessons again) or
`ALREADY_FINE` (nothing changed). The damaged file is never deleted:
`damaged_file` says where it is.

A workspace counts as gone when this process has used it, or when setup
recorded it in `setup.json` outside it. Any other one was never made.

## Lanes

| Lane | Runs | Used for |
| --- | --- | --- |
| fast | in the server, 4 threads | read-only commands |
| slow | in the server, 2 threads | commands that write local files, probe agent CLIs (`doctor`), copy or hash audio |
| job | `python -I -X utf8 -m mynotes.rpc_job`, own session (Unix) or Windows job object | anything that can call an agent, transcription, LibreOffice or the network, or that installs signal handlers |
| server | in the server, 4 threads (`job.wait`: its own 8) | `system.*`, `session.*`, `watch.*`, `job.*` |

`system.ping` and `system.shutdown` use no lane: the thread that reads
requests answers them, so four slow reads in the fast lane never delay the
supervisor's liveness check.

`assistant.start` and `assistant.send` are listed in the job lane: they answer
at once and the reply runs in a separate provider process (see Assistant).
Unlike a job, that process reads from a pipe and ends with the server.

In-process commands run the unchanged `cli.main()`. Thread-local stand-ins for
stdout and stderr capture each call's own output, so it is the text the
command prints in its own process; stdin is always at end of file, so an
interactive prompt ends with the existing "Onboarding paused" path. The first
call on a workspace that does not exist yet runs alone, so that two threads
never create it together. Shared state is protected as in separate processes:
settings, capture and queue writes take the same file locks (`flock` locks
belong to each open file, so they exclude threads too) and write atomically.

Reviewed per method: no fast or slow method installs a signal handler, calls
an agent to generate, starts transcription, renders with LibreOffice, or
downloads. `signal.signal` calls in providers, ASR and model discovery
already skip non-main threads, and those paths are job methods anyway.
The exceptions for the network, in the slow lane: `feedback.send` and `feedback.retry`, one small
request of at most 15 s for each report, and `update.check`, one request of at most 10 s. A job needs the workspace and writes its parameters in a
record, and a report must leave when the workspace is what does not work.
`capture.start`, `.stop`, `.test` and `.recover` always pass
`--wait-seconds 0`: they return `PENDING` with a `requestID` at once, and the
server sends `capture.requestCompleted {requestId, response, expired}` when the
recorder answers: `response` is its answer, `{requestID, status, message?}`. Without
one in 70 s `response` is `null` and `expired` is `true`. `PENDING` is not a success: a
client says that a recording started only after that answer. With the recorder off
`capture.start` and `capture.recover` fail at once (-32001). After `capture.recover` the event also
has `recovery {code, message}`: how it ended, in the student's words (`capture_outcome.py`).
In `capture.dashboard` every session that failed has `failure {code, message, audioSaved}`:
why, as far as its recorder said, and whether some of its audio is still on the computer.
`doctor.get` is cached for 60 s per provider; `refresh: true` probes again. Its
`last_success_at` (see Signing in to an agent) is read again each time.

## Jobs

A job method answers at once with `{jobId, job}`. The job runs
`mynotes <command>` in its own process. Its stdout and stderr go to files in
`state/desktop-jobs/`, never to pipes, so it keeps running if the server or
the app exits.

- `job.started {jobId, method, params, pid}`.
- `job.progress {jobId, stage, ...}` for every stderr line that is a JSON
  object with a `stage` (the format `notes` and `lesson process` already
  print). For `transcription.run` the server also reads the persisted ASR
  status every 2 s: `stage: TRANSCRIBING`, `phase`, `status`, `elapsedSeconds`.
- `job.output {jobId, stream: "stderr", text}` for other stderr lines.
- `job.finished {jobId, state, exitCode, result?, error?, resumeHint?, stop?}`.
  `result` and `error` are what the command's output maps to, as above.

Job (from `job.get`, `job.list`, `job.wait`, `job.cancel`): `id`, `method`,
`params`, `state` (`RUNNING`, `COMPLETED`, `FAILED`, `CANCELLED`,
`INTERRUPTED`), `pid`, `startedAt`, `finishedAt`, `exitCode`, `result`,
`error`, `lastProgress`, `cancelRequested`, `resumeHint`, `stop`.

**Cancellation.** `job.cancel {jobId}` interrupts the job, waits 10 s,
terminates it, waits 10 s, then kills its process group. On Unix the
interrupt is SIGINT and the termination SIGTERM; both become
`KeyboardInterrupt` in the job, so commands stop through their existing
interrupt paths (a notes run saves its work and reports `INTERRUPTED`), and
code that installs its own SIGTERM handler while an agent or a transcription
engine runs keeps it. On Windows the job has no console for CTRL_BREAK: the
server creates a cancel file that the job watches, and the last step
terminates the job object (`TerminateJobObject`), which ends the job's whole
tree. A server started after the job has no handle to that object: its last
step terminates the job's process, and the agent CLIs the job started end
with it, because each runs in a kill-on-close job object that the job's
process holds. `force: true` kills at once. A cancelled job ends `CANCELLED`.

**Windows: what keeps a job alive.** The job is created with
`CREATE_BREAKAWAY_FROM_JOB`, so it leaves the job object that holds
`mynotes serve`, and is then put in its own job object without
kill-on-close: quitting the app, a server restart or a server crash does not
end it. The MyNotes desktop supervisor allows this by setting
`JOB_OBJECT_LIMIT_BREAKAWAY_OK` on its own job object, which keeps
kill-on-close for the server itself and for assistant replies. The queue
runner is started the same way. When the parent's job object refuses
breakaway (a terminal, a CI runner, another app), the job starts inside it,
ends with it, and the server logs one line to stderr. On Linux,
`tests/test_windows_breakaway.py` checks the flags, the job limits, the
fallback and each cancel step; that a job outlives the app is observable only
on Windows and has not been run there yet.

**Restart.** Each job holds `<id>.json.lock` for its whole life and writes
`<id>.json.exit` last. A restarted server watches again every job whose lock
is held, finalizes one that ended meanwhile from its exit file, and marks one
that died without an exit file `INTERRUPTED`. `INTERRUPTED` and `CANCELLED`
jobs carry `resumeHint {method, params}`: `notes.run` with `resume` set to
the saved batch for notes and lesson jobs, otherwise the same call again.
Records are kept; nothing is deleted. A job killed while the server watched it
is `INTERRUPTED` too, never `FAILED`: it left no exit file. A job that was asked to
stop is `CANCELLED` even without one, in every window. A damaged record is skipped.
When a record cannot be saved (full disk, no permission) the job is still followed,
cancelled and finished as usual, and the log says so; a job whose first record cannot
be saved is stopped at once and the call fails.

**Two windows.** `job.list` and `job.get` take in the jobs that another server on
the same workspace started since; from then on this server sends their
notifications too, and `job.cancel` works from either.

## Why a notes job stopped

Every notes job that did not finish says why in `stop`, always with the same
fields: on the job (`job.finished`, `job.get`, `job.list`), in the result of
`notes.run`, in `notes.batchStatus`, and in the last `job.progress`
(`stage: INTERRUPTED`) of a cancelled one. Show `message` and offer `next`; do
not work either out from `status`, `problem` or the text of an error. When
`stop` is present, `error.message` of the job is the same sentence.

| Field | Meaning |
| --- | --- |
| `code` | Why, from the table below |
| `message` | What happened, what it costs to go on: plain Italian, ready to show |
| `batch_id` | The saved work of the lesson that stopped |
| `lectures` | The lessons that are still missing: the one that stopped and those that were asked with it and come after |
| `answer_saved` | `true`: the notes of the lesson that stopped were already returned and paid for |
| `next` | `resume`: `notes.run {course, resume: batch_id}`. `regenerate`: `notes.run {course, lessons, regenerate: true}`, with all of `lectures` and the same choices (model, instructions). `wait`: nothing to do |
| `requests`, `cost` | How many times `next` calls the agent, for all of `lectures`: `cost` is `free` (0), `one_request` (1) or `several_requests` |
| `lecture_id`, `written` | The lesson that stopped, and those of the same request that are already done. Absent for a job of an older version |

| `code` | When |
| --- | --- |
| `quota_exhausted` | The agent's allowance is finished. This `stop` also has `retry_at`: when it is back, ISO 8601, if the agent said so, otherwise `null`. `message` says the hour |
| `sign_in_needed` | The agent is not signed in, or the sign-in expired |
| `offline` | The agent's service could not be reached, or the line dropped |
| `computer_slept` | The computer slept while the agent was writing |
| `agent_timeout` | The agent did not finish the lesson in 20 minutes. The time the computer sleeps does not count, and what had arrived is kept |
| `agent_unavailable` | Not installed, too old, or the chosen model is no longer offered |
| `answer_endless` | One answer went on for more than ten minutes, or reached the longest length the agent allows and began again. MyNotes stops it and asks nothing again by itself. If it happens again, another model is the way out |
| `agent_error` | The agent stopped with any other error |
| `interrupted` | Cancelled, killed, or the computer restarted |
| `no_answer` | An earlier attempt had begun and left no answer: it is never repeated unasked |
| `no_lesson_in_answer` | The agent answered, but without a usable lesson |
| `lesson_incomplete` | The agent wrote only a part of the lesson, and the course Word already has a more complete version, which stays; result `status` is `INCOMPLETE_ANSWER`. `message` says what is missing and that the part is in the lesson's own Word. See `incomplete` below |
| `earlier_answer` | An answer is ready, but it was written with other instructions, images or model than the ones asked now; result `status` is `EARLIER_ANSWER`. Nothing was started: `resume` delivers that answer for free, `regenerate` applies the new choices for one request. The student chooses |
| `files_changed` | The lesson's files changed after the writing; the saved answer no longer fits |
| `older_version` | The job is of a version before 0.3, and has no finished notes: this version cannot go on with it. Always `regenerate` |
| `changed_meanwhile` | A file of the lesson changed during the job, by a sync or another program. Resuming uses the saved answer |
| `text_elsewhere` | The text of these notes belongs to another lesson now: `message` says which. Nothing was written in the Word |
| `word_failed` | The notes are written; the Word could not be built or updated |
| `course_word_missing` | The course's Word is not where it was. This `stop` also has `can_restore`: with `true`, offer `course.restoreWord` next to `resume`. When its disk is not connected or its cloud is signed out, `message` says that instead and `can_restore` is `false`: nothing was lost |
| `course_word_unreadable` | There is a file, but it does not open: damaged, or locked by a password. It is never replaced. `can_restore` as above; the student moves that file first |
| `course_word_not_writable` | The course's Word is open in Word, or its folder is read-only |
| `disk_full` | No space left, at any step |
| `already_running` | The same notes are being written by another window; result `status` is `ALREADY_RUNNING` |
| `stopped` | Anything else |

The cost depends on what was saved, not on the code: `interrupted` after the
answer is `resume`/`free`; when the agent certainly had not written a word it is
`resume`/`one_request`; otherwise it is `regenerate`/`one_request`, because that
attempt may have been charged and is never repeated as if it had not.

## Several lessons in one request

`notes.run {lessons: "2,3,4"}` calls the agent once for each lesson, in the order
of their numbers, and updates the course Word after each. Every request can read
the notes of the earlier lessons of the course, whenever and with whatever model
they were written, so that it does not explain the same things again. That is
context, not a source: writing lesson 2 again leaves lesson 3 as it is.

- **Progress.** `lecture_id` is the lesson in progress, `position` and `total` where
  it is among those to write (`2` of `3`). `batch_id` and `lectures` are of that
  lesson. The stages repeat for each: `PREPARING`, `GENERATING`, `BUILDING_WORD`,
  `UPDATING_WORD`, `COMPLETED`. Only the end of the job ends the request.
- **Order.** Answers that are already paid for come first: they cost nothing.
- **Result.** The fields of one lesson, about all of them: `lectures`, `warnings`,
  `delivery.files`, `incomplete`; `publication` is the last update of the Word.
- **When a lesson stops**, the request stops there. The lessons before it are in the
  Word (`stop.written`), `status` is that of the lesson that stopped, and
  `stop.lectures` are those still missing. One `resume` writes them all. To write
  from the start use `stop.lectures`, never `requested_lectures`, which has the
  lessons that are done too and would pay for them again.
- **A lesson that came out incomplete** (`lesson_incomplete`) stops the request too,
  because the next one would leave out what it never explained. `next` is
  `regenerate`: this lesson again and then the others. `resume` is also there:
  it leaves this lesson as it is and writes only the others.
- **A lesson without a text** does not stop the others. It is in
  `lessons_needing_preparation`, with the fields below, and in `warnings` with the
  code `not_ready`. When no lesson can be written `status` is `NEEDS_TRANSCRIPT`.
  So is, when the request goes on, a lesson that the student removed meanwhile, or
  whose text is of another lesson now: nothing is paid for it.
- **Going on with other choices.** `notes.run {course, resume, provider, instructions, ...}`
  uses them for all the lessons still to write. If the lesson that stopped has its
  answer already, `EARLIER_ANSWER` asks first.
- **Courses that ask for approval.** `status` is `AWAITING_APPROVAL` once, at the end,
  and `publication.candidate` has all the lessons of the request. If it stops
  halfway, `publication` is the candidate with those written so far.
- **A no.** `notes.decline {lecture, candidate}` leaves one lesson out: the Word and
  the saved answer stay as they are, and `notes_declined` is `true` in the lists. The
  other lessons of that candidate go on waiting: `notes.publish` puts them in the Word
  without it. The lessons written afterwards are not told about it, as if it had not
  been written; those written before keep their notes. To change one's mind,
  `notes.publish` with the same candidate when nothing else waits in it, or `notes.run`
  for that lesson: both are free. `regenerate` writes it again, and costs a request.
- **Undo** takes back the last update, so the last lesson written; again, the one before.
- `notes.plan` has `requests`: how many times the run will call the agent. In a plan
  `EARLIER_ANSWER` only announces the question: `notes.run` asks it before it pays
  for anything, and its `stop` remembers the other lessons.

Every `job.progress` of a notes job carries `batch_id` and `lectures`.
`notes.batchStatus` adds `lectures`, `stop` and `answer_saved` (`null` when the
job did not stop).

## What a notes request leaves out

Without `regenerate`, `notes.run` never pays for a lesson that is in the course
Word already, written from the files it has now, nor for one whose answer is
saved in an unfinished job. `notes.plan` says so before, and the result of
`notes.run` after, with the same fields:

| Field | Meaning |
| --- | --- |
| `requested_lectures` | The lessons that were asked |
| `lectures` | The lessons this job writes. When all of them were done already: all of them, and the result has `reused: true` |
| `already_in_word` | Requested and left out: they are in the Word, their files have not changed. `[]` if none |
| `rewritten` | In the Word, and written again: `[{lecture_id, code, reason, files?}]`, `reason` in plain Italian. `files`, with `sources_changed`: `[{path, name, change, role?}]`, `change` is `new`, `changed` or `gone`, `role: "transcript"` marks the text. `code`: `sources_changed`, `sources_unknown` (a lesson adopted from an existing Word), `instructions_changed` (every requested lesson is done, and the instructions are new), `renumbered` (its notes are in a Word under another number: `was` is that lecture. They are written again, one request; the notes already paid for do not follow the new number: a known limit, because what the agent returned is recorded with the number of then. The old section leaves the Word in the same update, unless the student edited it, another lesson has that number now, or it is another course's Word: `reason` says which) |
| `not_compared` | Left out as well, but the student should know: `[{lecture_id, reason, files}]`, `reason` in plain Italian. A slide file is different and its pages have no text to compare (`change: "unsure"`: a scan), or it cannot be opened (`"unreadable"`). The notes stay as they are; `regenerate` writes them again. `[]` if none |
| `saved_work` | Absent, or `[{batch_id, lectures, answer_saved, outdated?}]`: jobs that were stopped after the answer. They are finished first, at no cost, with all their lessons, even one that was not asked now. A lesson that is in the Word and was being written again is here too, when a full disk, a cancel or a computer switched off kept the new answer out. `outdated`: `[{lecture_id, code: "notes_outdated", reason, files}]`, the lessons whose files changed after that answer. It was paid for, so it goes in the Word as it is, and `reason` says so and what a new writing costs; the same sentence is in the `warnings` of the run, and the lesson then has `notes_outdated`. Only the answer from a text that is now of another lesson is left out |

**One rule for plan and run.** A lesson that is asked for is written again when its
own files are not those of its notes: a new or changed slide file, a corrected or
replaced transcript, the pages about this lesson in the notebook. The plan says it
first, in `rewritten` with the names, so the app can show the cost. Slides count for
the words of their pages, not for their bytes: a deck saved again, exported again,
underlined, drawn on or with its pages in another order is the same deck, and so is a
marked copy beside the original. In doubt nothing is paid: see `not_compared`. These do
not count either: a file that was renamed or moved, a transcript whose words are the
same after another program saved it, any `library.editLesson` that leaves text and
slides alone (title, date, a number changed and changed back, a source confirmed again), a file that was only deleted (its text was
already read), the pages of the notebook about other lessons, the course programme.
A lesson that is not asked for is never written again. `regenerate` reads every file
of today, whatever changed.

MyNotes replaces only text it can prove it wrote. When there is no such proof
for a lesson (a new computer, a Word that was there already), `reason` in
`rewritten` says that the Word keeps the lesson as it is and that the new version
goes in the lesson's own Word. This row is there with `regenerate` too. The
result then has the warning `personal_edits_kept`. To have the new version in the
course Word, the student deletes the old lesson from it and asks again, for free.
The same holds when the hidden marks of a lesson are repeated or missing, for example
after copying the lesson twice (`publication.conflicts` then has the code `marks`).

An agent can end as if it had finished after the first topic. MyNotes sees it from
the structure of the notes, never from the length: neither questions nor recap,
which are always asked for and written last. When the style has no recap it takes
two signs: no questions, topics without a section, citations that stop early. It
never asks again by itself. The result of `notes.run`, and a plan for a lesson
whose current notes are like that, have `incomplete`: `[{lecture_id, code:
"lesson_incomplete", reason, next: "regenerate", cost: "one_request", kept?}]`.
`reason` is plain Italian, ready to show, with how far the notes go and the cost;
the same sentence is in `warnings`. With `kept: true` the course Word still has
the earlier version, and those are again the notes of the lesson; without it there
was nothing better and the part was delivered, with a comment in the Word.

What a plan will ask the agent for is `lectures` without `already_in_word` and
without the lessons of `saved_work`, one request each: `requests` counts them, and 0
means that running it is free.
The answer of a job is delivered only for the instructions it was written with.
`instructions` missing or empty means "those of the saved job", if there is one;
with other ones the outcome is `EARLIER_ANSWER`, in the plan too.
To write a finished lesson again, use `regenerate`. A saved job resumed after one
of its lessons was written again leaves that lesson as it is.

## Languages of a new course

`course.add` takes `lessonLanguage` (spoken in class) and `notesLanguage` (of the
notes), as codes such as `it` and `en`. Without `lessonLanguage` the lessons are
taken to be in the language of the notes, and the speech engine detects the
language by itself; with it, the engine is told that language. Without either,
both are `en`.

Every `course.add` answers `{status, created, code, name, course, message?}`. With
`status: "EXISTS"` (exit code 0) a course with that name is already there: nothing was
written, whatever else the request said, and `message` tells the student. Capitals,
double spaces and the way accents are written do not make another name. To change
that course, use `course.edit` with its revision. A new lecture language given to
`course.edit` also reaches the speech engine, if it was following the old one.

## A course Word that is gone

`course.restoreWord {code}` (`mynotes course restore-word CODE --json`) is a job.
It runs only when the student asks, never calls an agent and never writes over a
file: it puts back the last published copy whose fingerprint is intact, creates
the folder if needed, then adds from the saved notes the lessons written while
the Word was missing. If no copy is intact it makes the Word again from the notes
of each lesson. `result.data`:

| Field | Value |
| --- | --- |
| `status` | `RESTORED` from a copy; `REBUILT` from the notes; `ALREADY_THERE`: the file is there, nothing was touched; `NOTHING_TO_RESTORE` (exit 2): no copy and no notes, or the Word is in another folder, on a disk that is not connected or in a cloud that is signed out |
| `message` | What happened, in plain Italian, ready to show: the date of the copy, what was added, what is not there any more |
| `output` | Path of the Word |
| `copy_date` | When that copy was published, ISO 8601; `null` unless `RESTORED`. What the student typed later is lost |
| `lectures` | The lessons that are in the Word now |
| `added` | Those that the copy did not have, added for free |
| `not_restored` | Those that are missing: nothing was kept, or adding them failed (`message` says which) |

On an error, a full disk included, nothing changes and the command can be
repeated: the reason is in `error.message`.

## Transcript text

`library.transcript {lectureId | recordingId, maxBytes?}` answers
`{exitCode: 0, data: {path, text, truncated, encoding, size}}`, computed in the
server (fast lane, read-only). The caller names a lesson or a recording, never
a file: the path comes from MyNotes' records. For a lesson, in order: the
transcript its notes use when the student chose or joined one, the others the
lesson registry links to it, the text of its recordings, the
library transcripts assigned to it or named after it (the rule `notes` uses),
the transcript imported into its source pack (`prepare --transcript`,
`lesson process --transcript`), then `runs/<lesson>/asr/transcript.txt`. For a
recording: its exported text, its transcript text, then the library
transcripts linked to it. A normalized `.json` transcript is read through its
`.txt` sibling.

- At most `maxBytes` bytes are read: 2 MiB by default, from 1 byte to 8 MiB.
  `truncated` says whether the file is longer, `size` is its length in bytes,
  and a truncated read never ends inside a character.
- `other_language: {language, message}` is there when MyNotes heard another language than the one of the course and
  transcribed in that ([a lecture in another language](#a-lecture-in-another-language)); `message` is also a line of `text`.
- `encoding` is `utf-8`, `utf-8-sig`, `utf-16` or `utf-32` (the byte-order mark is
  removed), `utf-16-le` or `utf-16-be` when only the content tells, or `latin-1` for
  any other file.
- A lesson id that is not `COURSE-LNN` gets `-32602`; an unknown recording,
  or a lesson or recording without a transcript, gets `-32009`.

## When the audio is gone

A transcription outlives its audio. `library.transcript`, the notes and the row in
`transcripts` keep working after the file is deleted, moved or left on another disk;
the lesson has `audio_missing: true`, false when it never had an audio. Texts made by
versions that kept them only beside the recording get their TXT the first time the
library is read; one deleted afterwards is not made again.

## A linked folder that is not there

`unavailable` in `library.list` and in the `library` topic lists the folders linked to a course that cannot be read now,
for example on a disk that is not connected: `[{folder, message}]`, normally empty. `message` is plain Italian, ready to
show. Their recordings may be missing from `recordings`: show the message, never fewer recordings without a reason. They
come back by themselves with the folder.

A recording that is only a link to another file, symbolic or a Finder alias, is never followed, in any folder of recordings.
Its folder is in the same list, with the same kind of `message` and `links: {names, more}`: the first names, and how many
others. Not the links to something that is not audio, nor those whose real file the library has already.

## Which lessons already have notes

Every row of `lessons` in `library.list`, `library.lessons` and the `library`
topic says it, whoever wrote the notes: this app, another one or the terminal.
An app reads it before it offers to write a lesson.

| Field | Value |
| --- | --- |
| `in_course_word` | `true` when the engine's records say the lesson is in the course Word: its last update was published and not undone, or the lesson is in that Word although no record says who wrote it (a new computer, a workspace made again). A Word that is only in the cloud is not downloaded to look |
| `notes_updated_at` | When its notes were written, `2030-03-01T08:09:10Z`; `null` when not known (adopted lessons) or not in the Word |
| `course_word` | Absolute path of that Word if the file is there now, otherwise `null`. After the Word was moved and chosen again for the course, the new path |
| `notes_outdated` | `null`, or `{reason, files}`: the notes in the Word were written before the files of the lesson changed, or from a text that belongs to another lesson now. The judgement of `notes.plan`, with the same `reason`, in plain Italian, and the same `files` as in `rewritten` |
| `notes_to_check` | `true`: a slide file or the notebook changed, and nobody has compared it yet. The list never opens them; `notes.plan` does, and then the list knows. Do not call the lesson outdated |
| `notes_declined` | `true` when the student said no to the notes this lesson has now (`notes.decline`): they are ready and paid for, and not in the Word, which may have an earlier version. Do not ask again, and do not count the lesson as one without notes |
| `can_restore_word` | `true` when the notes are in the Word, that file is missing, and `course.restoreWord` has something to put back |

**Missing lessons** are those not in the Word and those with `notes_outdated`: an app
that offers to write "the missing ones" counts both.

A transcript corrected while the agent writes does not waste the answer: the notes go
in the Word and `notes_outdated` says that they were written before the correction.

`in_course_word: true` with `course_word: null` means that the notes exist and
the file is not where it was: say so, do not offer to write them again. If the
file was moved, `course.link` with the folder it is in finds it (`handoutFile`
names the file, when it is somewhere else); if it is gone for good, see "A course Word that is gone". After a
renumber the notes stay with their lesson, under its old number, until its
sources are reviewed (`revision_required`); two lessons never claim the same
notes unless both have that number. A lesson without a number has none.

A lesson written from a text file, or adopted with an existing Word, is listed too,
as "Lezione N", with no recordings and no transcripts: show it as a lesson that has
its notes, never as one that is missing its audio. Older engines do not send these
fields and do not list these lessons.

## A transcription that failed

A recording that could not be transcribed has one warning in `library.list`,
`{code: "TRANSCRIPTION_FAILED", cause, message}`, and its job in the queue has
`error_code` and `error`. `message` and `error` are plain Italian, ready to show; the
technical detail is only in the logs of the attempt. `cause` and `error_code` are
the same code, or `null` when the sentence says it all. Codes that are not in this
table may appear: show the sentence.

| Code | What happened |
| --- | --- |
| `AUDIO_DAMAGED` | The file is incomplete or spoiled: it has to be copied again. An import refuses it with the same sentence |
| `AUDIO_NOT_CONVERTED` | No converter reads this file |
| `AUDIO_CHANGED` | The file changed during the transcription |
| `NO_SPEECH` | The engine found no words |
| `INTERRUPTED` | It was stopped before the end. `retry` uses what the engine had already written |
| `ENGINE_TIMEOUT`, `ENGINE_FAILED` | The local engine did not answer, or stopped |
| `DISK_FULL` | No space left |
| `BUSY` | Waiting for a free place |

`transcription.run` that cannot start ends `FAILED` with `result.data`: `{status, code, message}` and no
`error`. `code` is one of those above, or `AUDIO_UNAVAILABLE` (there is no audio to transcribe, or its
file is not there), `RECORDING_NOT_FOUND`, `AMBIGUOUS_RECORDING` (more than one recording: the student
chooses) or `TRANSCRIPT_INVALID` (the saved result is spoiled: transcribe again).

A recording that cannot be used yet has a row in `blocking_reasons`. `AUDIO_NOT_FINAL`
means wait; `AUDIO_EMPTY` means that the file has no content and waiting is useless.

## A lecture in another language

The recognizer writes the language it is told, and invents words when the lecture is in another one. Before it transcribes a
recording of five minutes or more, unless the language is `auto`, the engine listens to five samples of 20 seconds, one in each fifth of
the recording (6 to 13 seconds in all on a Mac with Apple silicon). Only if the samples agree, and their words confirm it, the lecture is transcribed in
the language it is in. In doubt, in a lesson in two languages, or if the check fails, the language of the course stays.

A finished recording is not heard twice: `transcription.run` answers with the text it has. With `again` it is, with the
settings of now, for example after the language of the course was corrected. The text of before, with what the student
changed in it, stays in the lesson; the lesson uses the new one, unless the student had chosen a text of another source.

`language_check` is in `transcript.json` and in the result of `transcription.run`, when the check was made:

| Field | Value |
| --- | --- |
| `configured` | The language of the course, or the one chosen for that recording |
| `used` | The language of the transcription, the same as `language` in `transcript.json` |
| `message` | Only when the two are different: plain Italian, ready to show. It proposes to correct the course, that nobody else changes. It is also one of the first lines of the transcript text |
| `samples`, `seconds` | `[{at_seconds, language, words}]`, where it listened and what it heard, and how long it took |

A lesson transcribed before is not transcribed again for this, nor is one whose course is then corrected as proposed.

## A calendar that cannot be read

`capture.connect` that is refused ends `FAILED` with `result.data`: `{status: "FAILED", code, message,
retryable, suggestedAction}`. Nothing was saved. `message` is plain Italian, ready to show; the address
of the calendar is never in it.

| `suggestedAction` | `code` |
| --- | --- |
| `correct_link` | `INVALID_URL`, `FEED_UNAVAILABLE`, `FEED_TOO_LARGE`, `INSECURE_REDIRECT`, `APP_ONLY` |
| `use_ical` | `GOOGLE_MULTIPLE_CALENDARS`, `GOOGLE_LINK_UNSUPPORTED`, `WEBPAGE_NOT_CALENDAR`, `ACCESS_DENIED`, `INVALID_CALENDAR` |
| `use_private_ical` | `GOOGLE_FEED_UNAVAILABLE` |
| `retry` | `NETWORK_ERROR`, `TIMEOUT`, `CALENDAR_EMPTY`, `INTERNAL_ERROR` (`retryable: true`) |
| `check_connection` | `TLS_ERROR` |
| `update_capture` | `RECORDER_INCOMPATIBLE` |
| `new_calendar` | `SOURCE_CHANGED` |
| `correct_fields` | `INVALID_SOURCE` |

Only `capture.sync` gives `CALENDAR_EMPTY`: the calendar still had lessons to come, and is now empty.
The schedule stays as it was until the last of them is over. In English: "The calendar is empty. The lessons it
had stay in the schedule: if you removed them yourself, remove it."

### What a calendar leaves out

`summary` of `capture.connect`, `capture.sync` and of each source of `capture.dashboard`: `{imported,
recognizedCourses, pending, excluded, issues}`. `excluded` is the number of `issues`; a series that repeats
is one. Each one is `{uid, title, code, reason, startsAt, repeats}`: `reason` is plain Italian, ready to
show; `startsAt` is an instant, a day (`2026-10-12`) or `null`; `title` can be empty.

| `code` | In English |
| --- | --- |
| `ALL_DAY_EVENT` (not a problem) | It lasts all day: there is no time to start recording. |
| `INVALID_START` | The calendar has no start time for it, or not a valid one. |
| `MISSING_END` | The calendar has no end time for it. |
| `INVALID_END` | Its end time in the calendar is not valid. |
| `INVALID_TIMEZONE` | Its time zone is not known, or that hour does not exist because the clocks change. |
| `INVALID_DURATION` | It is longer than twelve hours, the most for one recording. |
| `INVALID_RECURRENCE` | The calendar repeats it in a way that cannot be read. |
| `INVALID_EVENT` | The calendar has data for it that cannot be read. |
| `UNKNOWN_COURSE` | Its course is no longer in MyNotes. |

### Which events are lessons

A calendar can have the student's own events besides the lessons, and the recorder opens the microphone.
`importMode` says what is recorded of it:

| `importMode` | What is recorded |
| --- | --- |
| `courses`, for a new calendar unless it says otherwise | The events that have a course. The others are in `events` too, with `eligibility: "CANCELLED"` and `reasonCode: "NOT_A_LESSON"` |
| `all_timed` | Every event with a time, except the names that the student said are not lessons |
| `mapped`, also when `mappings` come without an `importMode` | The older way: only the titles of `mappings`, each with its `firstLesson`; the other events are not read |

An event has a course when its title has the name, the code or an alias of one, by a `rule` of
`capture.assign`, or because the student gave it one. `capture.editLesson` with `recordingEnabled: true` has
one event recorded all the same; in `capture.dashboard` the `recordingEnabled` of a `NOT_A_LESSON` event is
`false` until then.

Each source of `capture.dashboard` has `titles`, worked out from the events at every read: what the calendar
still has to come, by name, the most frequent first.

```json
{"title": "Diritto Internazionale", "courseCode": "DIR", "count": 48, "records": 47,
 "next": "2027-01-12T09:30:00Z", "eventIDs": ["..."]}
```

`courseCode` can be `null`. `records` is how many of the `count` events are recorded: fewer when some are left
out, or are at the time of another lesson. `next` is the first that is recorded, or the first when none is. The
number of a lesson is not part of a name: "Statistics, Lesson 3" and "Statistics, Lesson 4" are one, "Physics 1"
and "Physics 2" are two. What the calendar cancelled, or no longer has, is not there.

- `capture.setImportMode` takes effect at once, without a download, and keeps what is known of the calendar.
  It answers `{status: "UPDATED", sourceID, importMode, refresh}`; `refresh: true`, only to or from `mapped`,
  means that the calendar has to be read again: `capture.sync` does it, or the next refresh by itself. A
  recording under way goes on to its end.
- `capture.excludeTitle {source, title}`: what has this name is not a lesson, now and at every refresh, also with
  the words of a course in it. It answers `{status: "EXCLUDED", sourceID, title}`. `capture.assign` with a
  `rule` for the same name undoes it. A lesson already begun keeps its course.
- `capture.addSearch {source, course, text}`: every event whose title has these words, the last one also only
  begun, is a lesson of the course, now and at every refresh. Words are compared as runs of letters and digits,
  without case. 3 to 80 of them. It answers `{status: "SAVED", sourceID, courseCode, text, records}`, `records`
  being the events to come that are recorded thanks to it, and replaces the search with the same words. Of two
  searches that find one event the later one counts, unless the other has longer words; so does the longer name
  of a course. It is in
  `sources[].mappings` as `{match, courseCode, search: true}`. A name left out with `capture.excludeTitle` stays
  out. `capture.removeSearch {source, text}` answers `{status: "REMOVED", sourceID, text}`.
- The assistant of the app reads the names of the calendar in `state/chat-calendar.json`, written at every turn
  and without any link. It cannot change them: it writes `mynotes:/calendar/record?source=&course=&text=` or
  `mynotes:/calendar/skip?source=&title=`, which the app shows as a button that says what it will do.
- `modeChosen` of a source is `true` after `capture.setImportMode`. While it is `false`, nobody was asked whether the
  events without a course of an `all_timed` calendar are lessons: ask, and send the answer, `courses` or `all_timed`.

## Connecting a course folder again

`course.link` finds the course Word in the folder that was chosen when it is no
longer where it was: first by content, then by name with lessons of that course
inside. Every answer, `dryRun` included, says which Word the course uses:

```json
"course_word": {"status": "RELINKED", "path": "/new/Handouts/OPS.docx", "previous": "/old/Handouts/OPS.docx",
                "edited_since": true, "also_here": [], "open": false, "message": "Il Word del corso è in questa posizione: …"}
```

| `status` | Meaning |
| --- | --- |
| `RELINKED` | It was found (or named with `handoutFile`): the course, its records and undo now use it. `edited_since`: the student wrote in it after MyNotes did; that text stays |
| `CONTINUES` | `handoutFile` names a Word the student already had: the lessons are added at its end, its text, pages and styles stay as they are, and a copy is saved before every update |
| `IN_USE` | The Word is still where it was, and stays the one in use. `also_here`: copies in the chosen folder, not used |
| `NEEDS_SELECTION` | Several files can be it: `ambiguities.handout_file` lists them, the answer goes in `handoutFile` |
| `MISSING` | It is neither there nor here. `course.restoreWord` puts the last copy in the new folder |
| `NOT_YET` | The course has no Word yet: `path` is where it will be |

`open: true` means that Word or LibreOffice has that file open now, as the file they leave beside it says. Nothing is
refused: the app says to close it before notes are added. `courseWordOpen` in `config.get` says the same of the Word each
course is linked to, looked at when the method is called: opening or closing a Word sends no `config.changed`, so read it
again when the page is shown.

`recordings_found`, in the same answers, says whose the recordings of the linked folder are, because one folder may
hold those of several courses: `{folder, total, by_course: {"OPS": 3}, unknown}`, or `null` without a folder and when it
cannot be read now. They are the ones the library shows once the folder is linked, with the same types of file and the
same rules; nothing is read from the audio. The ones of no course wait in the library, where the student says which
lesson they are.

- Audio files that MyNotes does not read are never a silent zero: `unsupported: {".dss": 12}` counts them by type, and
  `message` says it in Italian. Both are there only when there are some.
- The types it reads are one list, `ingestion.audio_extensions` in `config.get`: the library, imports, linked folders and
  the apps all use it. `tests/test_audio_types.py` encodes a file of each and converts it. Of a video, only the sound is
  used. A workspace made by an earlier version gets the types added later.
- The folder and the ones just inside it count: `Audio/Storia/lez 1.m4a` is lesson 1 of the course named "Storia".
- A name gives a course by itself only without a doubt (`course_names.py`, the only rule): the whole name, the code, an alias
  or the initials of at least three letters, anywhere in it, with nothing around but numbers, days and words like "Lezione"
  or "Registrazione", or a title after a dash or after the lesson ("NSD 11", "2026-10-05 Statistica", "Lezione 3 - Storia -
  la rivoluzione"). A name that goes on is another course: "Storia dell'arte 4" is not of "Storia". With two possible
  courses it is of none. What is only likely is in `library.readNames`.
- `recordingsOf: "course"` is the student's own word that the folder is all of this course: `whole: true`, the files that
  name no course are of this one, now and when others arrive, and those that clearly name another course stay of that one.
  `"names"` takes it back; left out, the same folder stays as it was. `shared: true` says that another course takes its
  recordings from the same folder: then the names decide, whatever is asked, and what was already of a course stays there.
- A recording that is in its course already never moves because of a new declaration or a new rule for names.
- An original that was already imported is not counted again: its copy is in the library.
- Linking starts no transcription, and no file of a linked folder is moved or renamed, not even after its transcription or
  when the library folder is chosen. A linked folder stays watched together with the library folder.
- `recordings_detached` is the previous folder when no course uses it any more, otherwise `null`: its recordings leave the
  library, its files and the texts already transcribed stay, and `action` says so. Linking it again brings them back.

To change one thing, send `path` with the course folder already in use and only that thing (`recordings`, `notesFile` or
`handoutFile`): the others stay as they were chosen, wherever they are, and never become a question. A course without a
notebook stays without one, and a notebook named as `handoutFile` stops being the notebook. With another `path`, the
recordings folder follows only when it was inside the old course folder.

`message` is ready to show. Jobs that stopped for `course_word_missing` finish for
free when they are resumed. The folder of another course is refused with an error
that names it. The folder of the course Word, and the Words MyNotes wrote, are never
proposed as the personal notebook.

## Editing a lesson and importing audio

These three methods take the request file of their command as JSON. Field names
**inside** `edit` and `items` are the engine's own (snake_case), not the
camelCase of RPC parameters. `tests/test_serve_library_payloads.py` runs the
examples below against the real engine.

**Dates carry a time and an offset**: `2030-03-01T09:00:00+01:00` or
`2030-03-01T08:00:00Z`. A date alone (`2030-03-01`) or a time without offset is
refused with `-32001`.

### `library.editLesson {edit}`

`id` is the `id` of a row of `library.lessons` (`lesson-...`), not
`COURSE-LNN`. `update` and `create` always take two calls:

```json
{"edit": {"action": "update", "id": "lesson-...", "preview": true,
          "patch": {"title": "Limits", "date": "2030-03-01T09:00:00+01:00"}}}
{"edit": {"action": "update", "id": "lesson-...", "token": "<data.token>",
          "patch": {"title": "Limits", "date": "2030-03-01T09:00:00+01:00"}}}
```

1. With `preview: true` nothing is written. `data` is `{status: "OK", token,
   new_id, before, after, affected, renames}`: show it when something other than
   the requested fields changes.
2. The same `patch` and `conflict` with `token` saves: `data` is `{status: "OK",
   id, message}`. Without a token, or when a lesson changed after the preview,
   the call gets `-32001` and nothing is written: preview again.

`patch` may contain only `course`, `number`, `title`, `date`, `end` and
`timezone` (an IANA name); `title` or `date` outside `patch` is ignored. A
lesson without a course or a number needs both in `patch`. If the number is
taken, the preview answers `exitCode: 0` with `{status: "CONFLICT", conflicts,
message}` and no token: ask, then preview again with `conflict: "swap"` or
`"merge"`. `renames` lists managed files whose name no longer matches; send
the chosen `path` values as `rename_paths` when saving. `create` has no `id`:
send the preview's `new_id` when saving.

A lesson of the calendar has one time and one title, shared with
`capture.editLesson`: the last edit wins from either call, `capture.schedule`
and `library.list` show it, and `capture.dashboard` marks the event with
`localChanges: true`. `capture.resetLesson` goes back to the calendar. A new
`date` without `end` keeps the duration when the old end no longer fits; the
lesson can last 12 hours at most. Values equal to the calendar are not a local
change. A lesson without a calendar event keeps its own `date` and `title`.

| `action` | Other fields | Two calls |
| --- | --- | --- |
| `update`, `create` | as above | required |
| `renumber` | `changes: [{id, number, before?}]` | `preview`, then `token` (recommended, not required). Only a lesson that has notes gets `revision_required`: the others just change |
| `move-audio` | `recording`, `target` (a lesson id, or `null` to detach) | `preview`, then `token` (recommended, not required) |
| `hide`, `restore`, `cancelled`, `uncancelled`, `not-recorded`, `recorded` | `id` | no |
| `join-transcripts` | `id`, `transcripts` (optional: ids in order) | no |
| `prefer-transcript`, `review-sources`, `move-transcript` | `id`, `transcript`; `recording` for `review-sources`; `target` for `move-transcript` | no |
| `inventory` | `id`; answers `files`, the managed files of the lesson | no |
| `delete` | `id`, `files`: exactly the list `inventory` gave | after `inventory` |
| `delete-file`, `cancel-file-trash` | `id`, `path` | no |
| `trash-completed` | `id`, `completed`: the paths the app moved to the Trash | after `delete` or `delete-file` |
| `resume-renames` | `id` | no |

`delete` and `delete-file` delete nothing themselves: they mark the files, the
app moves them to the Trash and then reports `trash-completed`.

### `library.associate` and `capture.assign`

```json
{"assignments": {"assignments": [
  {"recordingID": "...", "courseCode": "STAT", "lessonNumber": 7},
  {"recordingID": "...", "courseCode": "STAT", "lessonNumber": null,
   "rule": {"match": "Statistics seminar"}}]}}
```

The list is inside the object that the command reads from its file, hence the
name twice. One call takes recordings and calendar events (`recordingID`) or
texts (`transcriptID`), not both, and saves all the rows or none. Without
`lessonNumber` the engine reads the number in the title; `null` leaves it for
later. `rule` gives the course to every event still to come of the same calendar whose
title contains those words, before any other way of recognizing it, at once and at every
refresh: not for a calendar with `importMode: "mapped"`. With `exact: true` it takes only the
events with that name (see Which events are lessons), and comes before the rules on words.

`status: "ASSIGNED"` means that the next `library.list` shows the course and the
number that were asked for, on the recording and on its lesson. Audio given to a
calendar lesson that has none joins that lesson. When the number belongs to a
lesson with its own audio, or the lesson was removed, the call gets `-32001` with
the next step in the message, and nothing is saved. `capture.assign` with
`associationState: "estimated"` answers `CONFLICT` with a `message` when the
estimate was not applied in full: an estimate never replaces a choice.

### `library.inspectAudio {paths}`

`paths` is a list of absolute paths (the server's working directory is not the
app's). `data` is `{status: "OK", files: [{path, name, duration, recorded_at,
size, duplicate, name_collision, ...}]}`; `duration` and `recorded_at` can be
`null`. Nothing is copied. One unusable file refuses the whole call with
`-32001`, and the message says why: not found, a symbolic link, a folder, an
unsupported format, still in the cloud, empty, still being copied, or unreadable.

A file saved less than 90 seconds ago is watched before it is read: it is ready
after 3 seconds without a write, and refused only if it keeps changing for 10
(`Il file è ancora in copia: <name> …`). All the files wait together, so a call
may take a few seconds: show that it is working. `library.importAudio` does the
same, and the copy it makes can be transcribed at once. The 90 seconds stay for
audio that appears by itself in a watched folder.

### `library.importAudio {items}` or `{paths, eventId?, course?, lesson?}`

```json
{"items": [{"path": "/absolute/path/dictaphone.m4a", "target": "lesson-...",
            "recorded_at": "2030-03-01T09:00:00+01:00"}]}
```

- `items`, 1 to 100: `path`, and optionally `target` (a lesson id), `event_id`,
  `course`, `lesson` (a number, with `course`), `recorded_at` and
  `move_duplicate: true` (attach a file already in the library to `target`).
  `eventId`, `course` and `lesson` beside `items` are ignored: put them in each
  item.
- `paths`, 1 to 100: every file gets the same `eventId`, or `course` and
  `lesson`.
- `data` is `{status: "OK", imported: [{recording_id, duplicate, name}],
  message}`. Originals are copied, never moved; a file already in the library is
  reported as `duplicate` and not copied.

The copy in the MyNotes folder is called `<original name>--<12 hex digits>`, so
it never replaces another file. That code is not part of the title: lessons,
recordings, transcripts and queue jobs show the original name. Lessons saved
with the code by earlier versions are shown without it and are not rewritten;
a title the user typed is never changed.

### `library.importTranscript {path, course?, lesson?, replace? | join?}`

A transcript the student already has, from any folder: TXT (UTF-8, UTF-16 or old
Windows text), MD, DOCX, PDF with text, SRT or VTT. MyNotes copies its text into
the collection and links it to the lesson; the file stays where it is. It works
before a collection folder is chosen, too: the copy waits in MyNotes' own folder
and moves with `library.folder`.

```json
{"path": "/path/to/Lecture 4.docx", "course": "STAT", "lesson": 4}
```

`course` and `lesson` are the student's choice and win over a number in the name of the
file: only this file enters that lesson, and no other lesson changes. With `course`
alone the number in the name is used if that lesson has no text yet; else the file waits
without a number. `library.associateAudio` moves the audio and its own transcription,
never another text of the lesson it leaves.

- `{status: "OK", transcript, lecture_id, duplicate, message}`: `transcript` is a
  row of `library.list`, `duplicate` means that this lesson already had this text.
- `{status: "CONFLICT", code: "LESSON_HAS_TRANSCRIPT", existing, in_course_word,
  message}` with `exitCode: 0`: the lesson already has another text, or its notes.
  Nothing was written. Show `message`, then send the same request with another
  `lesson`, with `replace: true` to write from this text, or with `join: true` if it
  is the next part of the same lesson; the other one is kept.
- Without `course` the text waits among the files to assign, as in Trascrizioni/Dubbi.
- A file that is empty, damaged, protected or without text is refused with
  `-32001` and a sentence for the student.

`lesson.process {transcript}` takes the same files and makes the same copy. When
the lesson already has another text or its notes (also for `audio`), it stops before
any request with `status: "FAILED"`, `message` and `transcription.code:
"LESSON_HAS_TRANSCRIPT"`; `regenerate: true` is the student's choice to go on.

A TXT put by hand in the chosen folder, in `Trascrizioni/Dubbi` or in
`Trascrizioni/<CODE>` is in `library.list` as well; in the folder of the course a
name such as `Lezione 4.txt` or `STAT_L04.txt` also gives the number.

### Two texts for the same lesson

A TXT and a recording, or two recordings, can end up with the same number. MyNotes
never picks one in silence: the lesson has `revision_required: true` in
`library.lessons`, `notes.plan` and `notes.run` answer `AMBIGUOUS_TRANSCRIPT`, and
`library.editLesson` with `review-sources` or `prefer-transcript` and the chosen
`transcript` settles it. A resumed job keeps the text it was written from. Two copies
of the same words are one text: nothing is asked.

### A lesson in several parts

Two texts can also be the two halves of one lesson. Beside the choice, offer to join them:

- `library.editLesson {edit: {action: "join-transcripts", id, transcripts?}}` makes one
  text with "Parte 1", "Parte 2"... in the collection and uses it for the notes; the parts
  stay. `transcripts` are their ids in the order wanted; without it the order is that of
  the recordings, else of the names. `data` is `{status: "OK", transcript, parts, message}`:
  `parts` are the titles in the order used, so the student can check it.
- `library.importTranscript` with `join: true` instead of `replace: true`, after
  `LESSON_HAS_TRANSCRIPT`, adds the file as the next part.
- Several recordings of one lesson can all be transcribed: until one is chosen each has the
  warning `SOURCE_SELECTION` and `can_transcribe: true`. `queue.enqueue` without ids still
  skips them: they may be two copies. `library.restoreAudio` brings back an excluded
  recording, and one left aside when another was preferred.

The whole lesson is one request to the agent. When the notes use only some of the parts,
`warnings` of `notes.plan` and `notes.run` have `{lecture_id, code: "part_left_out",
reason, recordings}`: show `reason` before the student starts. `library.excludeAudio` is
how the student says that a recording is not a part. `part_corrected` means that a part
was corrected after the texts were joined: join them again to use the correction.
Two more codes are about the files of the lesson, and the notes are written without them:
`file_missing` (a folder or file that the course remembers is not there, for example on
a disk that is away) and `file_unreadable` (damaged, empty, locked by a password, or an
old `.ppt` without LibreOffice). These two and `part_left_out` have `names`, the files or
recordings they are about, and `file_unreadable` has `why`: `damaged`, `closed` (the computer
does not let MyNotes open it), `old_format` or `other_format` (Keynote, OpenDocument, a link to
Google Slides…). With them the app says it in its own language;
`reason` is in Italian. `same_lecture` (with `same_as`, the other lesson) means that
two lessons have the same lecture, transcribed twice: the notes can still be asked.
`other_language` means that MyNotes transcribed the lesson in the language of the course, but
most of its words are of another: change the language of the lectures and transcribe it again.
Show every warning of the plan that has a `reason`, also with a code that is new.

## What `notes.plan` says about lessons not read yet

`NEEDS_PREPARATION` does not mean that something is missing: a run reads the
sources by itself. A lesson of `already_in_word` is never here. Each row of `lessons_needing_preparation` has:

| Field | Meaning |
| --- | --- |
| `code` | `NOT_READ_YET` (nothing to do), `MISSING_TRANSCRIPT`, `AMBIGUOUS_TRANSCRIPT` or `UNBOUND_CACHED_TRANSCRIPT` |
| `reason` | The sentence for the student |
| `paths` | The transcripts to choose from, with `AMBIGUOUS_TRANSCRIPT` |
| `materials`, `personal_notes` | The slides and files, and the notebook, that a run would read for this lesson |
| `problem` | Why the materials could not be listed, or absent |

`notes.run` has the same rows in its result, where `reason` is the code and `message`
the sentence. If no lesson can be written it stops with `NEEDS_TRANSCRIPT`, and the
result has a `message` too.

## Watching instead of polling

`watch.subscribe {topics}` returns the current snapshot of each topic, then
sends `<topic>.changed` only when a snapshot's hash changes.

| Topic | Data | Same as |
| --- | --- | --- |
| `capture` | Capture dashboard | `capture.dashboard` |
| `queue` | Queue status | `queue.status` |
| `library` | Recordings, lessons, transcripts | `library.list` |
| `config` | Private configuration | `config.get` |

Snapshot: `{topic, hash, data}`, or `{topic, hash, data: null, error}` when
the computation fails; `error` is the one the method in the table would answer, `data.code` included.

Every second while the window is visible (every 2 s once nothing has changed
for 30 s and no queue job runs, no capture request is awaited and no request
arrived; every 5 s after `session.setVisible {visible: false}`), the server
compares the modification
time, size and inode of each topic's files and folders. MyNotes writes JSON
atomically (a temporary file, then a rename), so a folder's own signature
changes on every write inside it. The queue and notes databases are compared by
SQLite's `data_version`, which changes only when another connection commits
data, and the window lease by its session; the lease renewal rewrites both every 5 s
without changing any answer. A topic is recomputed only when its
signature changes, after its refresh interval for time-dependent fields
(capture and queue 10 s, library 30 s, config never), or every 2 s while a
queue job is running. `watch.snapshot {topic}` returns the cached snapshot
under the same rule, or recomputes with `fresh: true`; one thread computes a
topic at a time and the others reuse its result.

`library.changed` also follows notes published, undone or restored by another
app or by the terminal, within one check. A course Word moved or deleted by hand
is noticed at the next 30 s refresh.

## Window session and the transcription queue

Queue jobs start only while a window lease is fresh. `session.open` renews
that lease every 5 s with a new session UUID. The same 15 s lease can be renewed
with `transcription-queue heartbeat`. A queue runner is started only
when the queue has queued, running or cancelling jobs (or a recorded memory
hold to re-check) and no runner holds `runner.lock`, so an idle open window
starts no process. `queue.status` says why nothing starts in `wait_reason`
(Italian) and `wait_code`: `PAUSED`, `WINDOW_CLOSED`, `BUSY`, `AUDIO_NOT_HERE`,
or, for the whole queue, `MEMORY`, `DISK_FULL`, `FOLDER_AWAY` (the folder of the recordings
cannot be read: its disk is not connected) and `ENGINE_MISSING`: with these
four the recordings stay queued, and the queue goes on by itself when the
obstacle is gone. A transcription cut by a shutdown or a killed process goes back
in the queue once; the second time it is `INTERRUPTED`. `session.close`
marks the window closed, which stops new queue jobs; send it when the window
closes to the tray, unless the user chose background transcription
(`release: false` only stops renewing). If the server dies, the lease lapses
within 15 s.

This rule lives in `transcription_queue.launch_runner()` itself
(`runner_active()` and `runner_needed()`), so the heartbeat of the macOS and
Windows apps no longer starts a runner that would exit at once.

## Signing in to an agent

`provider.login {provider}` runs the agent's own sign-in as a job, then asks
the agent for its real state with the same check as `provider.status`. The
sign-in command's exit code is ignored: `agy` exits with 0 even when it could
not start. The answer is `job.finished.result.data`:

| `status` | Job `state` | Meaning |
| --- | --- | --- |
| `ready` | `COMPLETED` | The agent confirms it is signed in |
| `login_required` | `FAILED` | The agent says it is not signed in |
| `unverified` | `FAILED` | Not known: `agy` has no command that tells, or the agent's answer was not readable. Show it as "not verified", never as a success |
| `incompatible`, `missing` | `FAILED` | Update or install the agent first |

`provider.status`, the `agent` check of `doctor` and `provider.authChanged` also
carry `last_success_at`: when that agent last gave a usable answer, for notes or
in the assistant panel, as `2030-03-01T08:09:10Z`, or `null` when MyNotes has no
record of one. It does not change `status`: `agy` stays `unverified`, and the app
can say when it last worked instead of only "not verified".

The same three carry `install_url` and `install_command`: the official page of the
agent's command-line program and the line that installs it on this system (PowerShell
on Windows, a terminal elsewhere), from the one table `providers.PROVIDER_INSTALL`.
When the program is there, `update_command` is the line that updates it, which is not
always the one that installs it; without it, show the page.
The app shows the line to copy and never runs it; while `status` is `missing` or
`incompatible` it asks again every few seconds. The check costs nothing. On Windows
each check reads the user's and the computer's `PATH` from the registry again, so a
program installed after MyNotes started is found.

`message` says what to do in plain words. `reason: "terminal_required"` means
the agent signs in only from a terminal window (`agy`), so it was not started:
show the message, which has the command to type. What the agent prints, such as
the address of its sign-in page, arrives as `job.output` while it runs. If the
agent is not installed there is no `result`: `error` is `-32001` with the
installation address.

## Assistant

The assistant panel talks to the same chat agent as `mynotes chat`, with the
same startup prompt (`chat.startup_prompt`), the same workspace rules
(`AGENTS.md`, or the managed skill when a user-owned rules file wins) and the
same MyNotes skills. Each message is one non-interactive turn of the agent
CLI, started in the workspace with `MYNOTES_WORKSPACE` and
`MYNOTES_CHAT_ACTIVE=1` and `MYNOTES_ASSISTANT_PANEL=1` (with it `mynotes` refuses
a new calendar address: `APP_ONLY`); the prompt goes to stdin. The first prompt adds the
page the user is on (`context`, as data), the course of that page as the student described it (the first
time in a conversation) and one paragraph about the panel:
nobody can approve a permission request there, and HTML is not rendered.

| Agent | First turn | Next turns |
| --- | --- | --- |
| Claude Code | `claude --print --output-format stream-json --verbose --include-partial-messages --permission-mode dontAsk --tools Bash,Read,Glob,Grep --allowedTools Bash(mynotes:*),Read,Glob,Grep --disallowedTools <keys, passwords and sign-ins> --setting-sources= --strict-mcp-config --append-system-prompt-file <rules> [--model M] [--effort E]` | the same, plus `--resume <session_id>` |
| Codex | `codex exec --json --skip-git-repo-check -C <workspace> --sandbox workspace-write -c approval_policy="never" -c sandbox_workspace_write.network_access=false -c sandbox_workspace_write.writable_roots=[] -c web_search="disabled" -c features.apps=false --ignore-user-config --model M [-c model_reasoning_effort="E"] -` | the same, then `resume <thread_id> -` |
| Antigravity | `agy --agent mynotes-panel --mode accept-edits --add-dir <workspace> --settings <denied actions> [--model M] [--effort E] --input-format stream-json --output-format stream-json --print-timeout 0`, one stream-json user message on stdin, closed after the `result` event | the same, plus `--conversation <conversation_id>` |

- **Permissions.** Only Claude Code is limited to MyNotes. Each conversation
  says so in `restrictedToMyNotes` (see What the agent can do).
- **Resume.** The provider's own session id (`session_id`, `thread_id`,
  `conversation_id`) is kept as `providerSession`. If a provider reported
  none, the next turn sends the startup prompt again with the last 6
  exchanges (12 000 characters at most) as a transcript, and the
  conversation's `resume` becomes `replay`.
- **Stop.** `assistant.cancel` interrupts the turn's process group (SIGINT),
  waits 5 s, terminates it (SIGTERM), waits 5 s, then kills it; `force: true`
  kills at once. On Windows the turn runs in a job object, which is closed. A
  turn also ends after 30 minutes. When the agent exits, what is left of its
  process group (a shell, a tool) is terminated too.
- **Shutdown and restart.** Closing the server kills running turns: they end
  `CANCELLED`. A transcript that a crash left `RUNNING` reads back as
  `INTERRUPTED`.
- **Transcripts.** `state/assistant/<sessionId>.json`, mode 0600, folder 0700:
  the messages, the streamed text, tool rows, errors and usage.
- **Parsing.** One JSON object per line. Unknown event types are ignored;
  invalid JSON lines and lines over 8 MiB are skipped and counted in the
  turn's `invalidLines`; a reply keeps at most 200 000 characters
  (`truncated: true`), a turn at most 200 tool rows.

Notifications, in order for one turn: `assistant.delta` and `assistant.tool`
while the agent works, then exactly one of `assistant.done` or
`assistant.error`. They are sent only after the `assistant.start` or
`assistant.send` answer.

| Notification | Params |
| --- | --- |
| `assistant.delta` | `{sessionId, turnId, text}`: new text, to append |
| `assistant.tool` | `{sessionId, turnId, toolId, name, summary, status, command, durationMs}`; `status` is `running`, `completed`, `failed` or `denied`; the same `toolId` is sent again when it changes |
| `assistant.done` | `{sessionId, turnId, text, providerSession, usage?}`; `text` is the whole reply |
| `assistant.error` | `{sessionId, turnId, code, message}`; `code` is `QUOTA`, `AUTH`, `NETWORK`, `TIMEOUT`, `UNAVAILABLE` (CLI not installed), `CANCELLED` or `PROVIDER`, from the existing provider error classes |

### What the agent can do

Nobody approves commands in the panel, so what the agent's CLI allows is what
can happen. `restrictedToMyNotes` is `true` when the CLI itself enforces
"`mynotes` commands and reading files, nothing else". When it is `false`, show a
warning before the user relies on the panel: the agent can change or delete
files without asking. `answersOnly` is `true` when the agent cannot run even
`mynotes`: say that it only answers.

| Agent | `restrictedToMyNotes` | Limit | Not limited |
| --- | --- | --- | --- |
| Claude Code | `true` | Only `Bash(mynotes:*)`, `Read`, `Glob` and `Grep`; anything that would ask is denied (`dontAsk`), and so are `grep`, `rg` and reading calendar links, keys and sign-ins (below). The user's own Claude Code settings (allowed commands, hooks, plugins, MCP servers) are not loaded: `--setting-sources=`, `--strict-mcp-config` | Harmless read-only shell commands, and rules an organization manages on this computer. `Read` can open any other file the user can read |
| Codex | `false` | The operating system's sandbox: writes only in the workspace and the temporary folder, no network. No escalation, whatever the user's `config.toml` says | Any command inside the workspace, `rm` included, and reading any file the user can read, calendar links included. The user's own MCP servers and settings are never loaded; web search and the apps connected to ChatGPT are off |
| Antigravity | `true`, with `answersOnly: true` | It reads files and answers. For this session the CLI denies every command, file edits, web pages, MCP servers and reading calendar links, keys and sign-ins (`--settings`, a deny rule wins over every other rule), and the panel's own agent (`mynotes-panel`) has no web search | It can read any other file the CLI lets it read; its own `~/.gemini` stays open to it, except the files with sign-ins and keys (`AGY_SIGN_INS`). The CLI cannot allow `mynotes` alone (its strict mode refused it too), and with commands open it ran `rm` and `cp` in real use, so it runs none: it tells the student where to act in MyNotes |

- **Calendar links.** The private link of a calendar reads all of it. In a
  workspace it is in `config/capture.json`, in its copies (`state/last-good`,
  `state/capture/history`, `state/recording-library/migrations`) and in what the
  app hands to a command (`state/desktop-requests`, `state/desktop-jobs`).
  Claude Code and Antigravity are denied these files, and in the panel
  `mynotes capture source`, the one command that prints a link, refuses. Codex
  has no such limit: `codex exec --sandbox` cannot close a file to reading. Its
  beta permission profiles can (`default_permissions`, a `deny` rule), but they
  replace `--sandbox`, need a recent Codex and, on Windows, its `elevated`
  sandbox; MyNotes does not use them until a real reply has been checked on each
  system. The rules of Antigravity have not been tried in a real reply either,
  nor whether its `grep_search` obeys them.
- **Screens.** Every agent is given the table of the app's screens
  (`resources/assistant-map.json`) and told there are no others. A reply offers
  one as `[name](mynotes:/settings/calendars)`; the app makes a button of an
  address in the table, and leaves any other as text. A new screen is one row of
  the table.
- Codex always gets a model by name: the one chosen in MyNotes, else `model` in the
  user's `config.toml` (the only thing read from it), else the one MyNotes proposes.
- The first prompt asks every agent to use only `mynotes` commands and never to
  create, change, move or delete files itself. That is a request, not a limit.
- Because Claude Code does not load the user's settings here, a sign-in that
  lives in them (`apiKeyHelper`, `env`) does not reach the panel; the normal
  `claude auth login` does. Its documentation defines these options; MyNotes has
  not yet checked them during a real reply.
- `mynotes` commands that need the network or another agent (writing notes,
  calendar sync) cannot finish inside the Codex sandbox: start them from the app
  (`notes.run`, `capture.sync`).
- The Codex boundary was checked on macOS with `codex sandbox` and the built-in
  `:workspace` profile (a write outside the workspace and a connection were
  refused), not during a reply and not on Windows.
- `codex exec` has no option that allows only some commands. For Antigravity
  MyNotes relies on the deny rules of `agy --settings`, as the note writer does;
  the panel has not yet been checked during a real reply.

Conversation (from `assistant.get`): `id`, `provider`, `model`, `effort`,
`restrictedToMyNotes`, `providerSession`, `resume`, `title`, `createdAt`, `updatedAt`, `turns`. Turn:
`id` (`turn-1`, `turn-2`, ...), `message`, `context`, `state` (`RUNNING`,
`COMPLETED`, `FAILED`, `CANCELLED`, `INTERRUPTED`), `text`, `tools`, `error`
(`{code, message}`), `usage`, `startedAt`, `finishedAt`, `invalidLines`.

`context` is `{course?, lesson?, lectureId?, page?}`: a course code, a lesson
number from 1 to 999, a lesson id such as `STAT-L03`, and a page label of at
most 80 characters. `message` is 1 to 20 000 characters.

## New versions

- `update.check` reads the public releases of the project on GitHub and nothing else leaves. `NEWER` has `version`,
  `notes` (the release page), `url` (the file for this computer; on Linux the release page) and `canInstall`: true on
  Windows and macOS when GitHub publishes the checksum of the file. `UNKNOWN`: GitHub did not answer.
- `update.download` brings that file into `MYNOTES_HOME/updates`, goes on where an interrupted download stopped and
  compares size and SHA-256. Refusals: `UPDATE_UNREACHABLE` (offline, or GitHub's limit for anonymous requests),
  `UPDATE_NOT_THERE`, and those of every download.
- `update.open` checks the file again and opens it: the installer on Windows, outside the job of the app, so that
  closing MyNotes does not end it; the disk image on macOS. It takes no path. Refusals: `UPDATE_NOT_READY`,
  `UPDATE_NOT_OPENED`.
- `MYNOTES_UPDATE_URL` names another list of releases, over https or on this computer: it is for the tests.

## Reports to the maintainer

A student sends a problem or an idea with "Segnala". The app writes the report as one JSON text and
shows it; the engine sends those bytes or none. No method here sends anything unless the student has
just pressed a button, and none needs a workspace.

- What a report may contain is closed: `src/mynotes/resources/feedback-schema.json`, the same file as
  `feedback/lib/schema.json` of the service. Any other field is refused on both sides.
- `feedback.technical {app, language, screen, errors?}` collects the technical data: versions, system,
  state and code of the checks, assistant and models, recorder, codes of what failed in the last 14 days,
  and the errors that the window already cleaned. An error row with anything else is left out. It answers
  `{status: "READY", technical}`, or `REFUSED` with `technical: null` when the home folder or a personal path is
  in them, or a user name or a course in the message of an error, their only free text. It sends nothing.
- `feedback.send {report}` checks the text again, keeps it, sends it and deletes the copy: `{status: "SENT",
  id}`. When it cannot leave: `{status: "SAVED", id, reason}`, with `reason` `OFFLINE` or `SERVICE` (something
  answered, but not the service). Redirects are not followed.
- `feedback.pending` lists what waits, in `MYNOTES_HOME/feedback`: `{items: [{id, createdAt, kind, text,
  report}]}`. `feedback.retry` sends it, the oldest first: `{status: "SENT" | "SAVED", sent: [id], reason?}`. It
  stops when nothing can leave (no connection, HTTP 429 or 5xx); a report that is refused stays, and the ones after
  it leave. `feedback.discard {id}` deletes one: `{status: "DISCARDED"}`.

The address of the service is `ENDPOINT` in `src/mynotes/feedback.py` and nowhere else.
`MYNOTES_FEEDBACK_URL` replaces it in the tests: https, or http on this computer.

## Methods
| Method | Lane | Params | Result | Notifications | Errors |
| --- | --- | --- | --- | --- | --- |
| `assistant.cancel` | fast | `sessionId`: string<br>`force`?: boolean | `{sessionId, turnId, cancelRequested}` | `assistant.error` (`CANCELLED`) | -32602, -32007 |
| `assistant.get` | fast | `sessionId`: string | Conversation | — | -32602, -32007 |
| `assistant.list` | fast | `limit`?: integer (1-200) | `{sessions: [{id, title, provider, model, effort, resume, createdAt, updatedAt, turns, state, running, restrictedToMyNotes, answersOnly}]}` | — | -32602 |
| `assistant.send` | job | `sessionId`: string<br>`message`: string<br>`context`?: json | `{sessionId, turnId}` | `assistant.delta`, `assistant.tool`, `assistant.done`, `assistant.error` | -32602, -32007, -32008 |
| `assistant.start` | job | `message`: string<br>`provider`?: string (codex \| agy \| claude)<br>`model`?: string<br>`effort`?: string<br>`context`?: json | `{sessionId, turnId, session}`; `session` is a row of `assistant.list`, with `restrictedToMyNotes`; the chat role's agent and model unless given | `assistant.delta`, `assistant.tool`, `assistant.done`, `assistant.error` | -32602, -32001, -32008 |
| `capture.addSearch` | slow | `source`: string<br>`course`: string<br>`text`: string | `{exitCode, data}` of `mynotes capture add-search` | — | -32602, -32001 |
| `capture.addLesson` | slow | `lesson`: json | `{exitCode, data}` of `mynotes capture add-lesson` | — | -32602, -32001 |
| `capture.assign` | slow | `assignments`: json | `{exitCode, data}` of `mynotes capture assign` | — | -32602, -32001 |
| `capture.configure` | slow | `config`?: json | `{exitCode, data}` of `mynotes capture configure` | — | -32602, -32001 |
| `capture.confirmTest` | slow | `audio`: string<br>`audibleConfirmed`: boolean | `{exitCode, data}` of `mynotes capture confirm-test` | — | -32602, -32001 |
| `capture.connect` | job | `source`: json | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes capture connect` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `capture.dashboard` | fast | — | `{exitCode, data}` of `mynotes capture dashboard`, computed in-process | — | -32602, -32001 |
| `capture.disable` | job | — | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes capture disable` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `capture.editLesson` | slow | `event`: string<br>`patch`: json | `{exitCode, data}` of `mynotes capture edit-lesson` | — | -32602, -32001 |
| `capture.enable` | job | — | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes capture enable` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `capture.excludeTitle` | slow | `source`: string<br>`title`: string | `{exitCode, data}` of `mynotes capture exclude-title` | — | -32602, -32001 |
| `capture.import` | slow | `events`: json | `{exitCode, data}` of `mynotes capture import` | — | -32602, -32001 |
| `capture.pause` | slow | — | `{exitCode, data}` of `mynotes capture pause` | — | -32602, -32001 |
| `capture.pending` | fast | — | `{exitCode, data}` of `mynotes capture pending` | — | -32602, -32001 |
| `capture.recover` | slow | `session`?: string | `{exitCode, data}` of `mynotes capture recover --wait-seconds 0` | `capture.requestCompleted` | -32602, -32001 |
| `capture.removeSearch` | slow | `source`: string<br>`text`: string | `{exitCode, data}` of `mynotes capture remove-search` | — | -32602, -32001 |
| `capture.resetLesson` | slow | `event`: string | `{exitCode, data}` of `mynotes capture reset-lesson` | — | -32602, -32001 |
| `capture.resume` | slow | — | `{exitCode, data}` of `mynotes capture resume` | — | -32602, -32001 |
| `capture.schedule` | fast | — | `{exitCode, data}` of `mynotes capture schedule` | — | -32602, -32001 |
| `capture.setImportMode` | slow | `source`: string<br>`mode`: string (mapped \| courses \| all_timed) | `{exitCode, data}` of `mynotes capture set-import-mode` | — | -32602, -32001 |
| `capture.source` | fast | `source`: string | `{exitCode, data}` of `mynotes capture source` | — | -32602, -32001 |
| `capture.start` | slow | `course`?: string<br>`lesson`?: integer<br>`unassigned`?: boolean<br>`title`?: string<br>`language`?: string<br>`durationMinutes`: integer | `{exitCode, data}` of `mynotes capture start --wait-seconds 0` | `capture.requestCompleted` | -32602, -32001 |
| `capture.status` | fast | — | `{exitCode, data}` of `mynotes capture status` | — | -32602, -32001 |
| `capture.stop` | slow | — | `{exitCode, data}` of `mynotes capture stop --wait-seconds 0` | `capture.requestCompleted` | -32602, -32001 |
| `capture.subscribe` | slow | `source`: json | `{exitCode, data}` of `mynotes capture subscribe` | — | -32602, -32001 |
| `capture.sync` | job | `ifDue`?: boolean<br>`source`?: string | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes capture sync` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `capture.test` | slow | — | `{exitCode, data}` of `mynotes capture test --wait-seconds 0` | `capture.requestCompleted` | -32602, -32001 |
| `capture.unsubscribe` | slow | `source`: string | `{exitCode, data}` of `mynotes capture unsubscribe` | — | -32602, -32001 |
| `config.get` | fast | — | `{exitCode, data}` of `mynotes config show`: the settings plus `courseRevisions: {<code>: revision}`, `courseFolderExists: {<code>: boolean}` (the materials folder) and `courseWordExists: {<code>: boolean}` (the linked Word, only a name until the first notes) and `courseWordOpen: {<code>: boolean}` (see Connecting a course folder again) | — | -32602, -32001 |
| `config.restore` | slow | — | `{exitCode, data}` of `mynotes config restore`: `{status, saved_at, courses, damaged_file, message}` (see What the student reads) | — | -32602, -32001 |
| `course.add` | slow | `name`: string<br>`notesLanguage`?: string<br>`lessonLanguage`?: string<br>`materials`?: string<br>`recordings`?: string<br>`contextAnswer`?: string<br>`settings`?: json<br>`deferContext`?: boolean | `{exitCode, data}` of `mynotes course add` | — | -32602, -32001 |
| `course.deferContext` | slow | `code`: string | `{exitCode, data}` of `mynotes course defer-context` | — | -32602, -32001 |
| `course.edit` | slow | `code`: string<br>`course`: json<br>`expectedRevision`?: string | `{exitCode, data}` of `mynotes course edit`: `{status, code, revision}` with `expectedRevision`, else `data: null` and `text` (see Saving without losing another change) | — | -32602, -32001 |
| `course.link` | slow | `code`: string<br>`path`: string<br>`notes`?: string<br>`notesFile`?: string<br>`handoutFile`?: string<br>`publicationMode`?: string (automatic \| review)<br>`recordings`?: string<br>`recordingsOf`?: string (course \| names)<br>`dryRun`?: boolean | `{exitCode, data}` of `mynotes course link` | — | -32602, -32001 |
| `course.restoreWord` | job | `code`: string | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes course restore-word` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `course.pending` | fast | — | `{exitCode, data}` of `mynotes course pending` | — | -32602, -32001 |
| `doctor.get` | slow | `provider`?: string (codex \| agy \| claude)<br>`refresh`?: boolean | `{exitCode, data}` of `mynotes doctor`, plus `cached` | — | -32602, -32001 |
| `feedback.discard` | slow | `id`: string | `{exitCode, data}`: `{status}` (see Reports to the maintainer) | — | -32602, -32001 |
| `feedback.pending` | fast | — | `{exitCode, data}`: `{items}` | — | -32602 |
| `feedback.retry` | slow | — | `{exitCode, data}`: `{status, sent, reason?}` | — | -32602 |
| `feedback.send` | slow | `report`: string | `{exitCode, data}`: `{status, id, reason?}` | — | -32602, -32001 |
| `feedback.technical` | slow | `app`: string<br>`language`: string (it \| en)<br>`screen`: string<br>`errors`?: json | `{exitCode, data}`: `{status, technical}` | — | -32602, -32001 |
| `job.cancel` | server | `jobId`: string<br>`force`?: boolean | Job (`cancelRequested: true`) | `job.finished` (`CANCELLED`) | -32602, -32004 |
| `job.get` | server | `jobId`: string | Job | — | -32602, -32004 |
| `job.list` | server | `limit`?: integer (1-500) | `{jobs: [Job]}`, the running ones first, then the newest | — | -32602 |
| `job.wait` | server | `jobId`: string<br>`timeoutSeconds`?: number (0-300) | Job, when it ends or at the timeout | — | -32602, -32004 |
| `lesson.process` | job | `lectureId`: string<br>`audio`?: string<br>`transcript`?: string<br>`resume`?: string<br>`regenerate`?: boolean<br>`provider`?: string (codex \| agy \| claude)<br>`quality`?: string<br>`instructions`?: string<br>`imageLimit`?: integer<br>`speakerFocus`?: string (lecture \| professor)<br>`contextLessons`?: string<br>at most one of `audio`, `transcript`, `resume`; at most one of `resume`, `regenerate` | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes lesson process`; `transcript` skips transcription and imports the file as `prepare --transcript` does; `resume` (a batch id) and `regenerate` are those of `notes`, as are the choices about the writing: after a failed paid writing attempt, which a rerun refuses to repeat, `regenerate` starts a new generation and keeps the old attempts | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001, -32002, -32003) |
| `library.associate` | slow | `recordingId`: string<br>`course`: string<br>`lesson`?: integer | `{exitCode, data}` of `mynotes transcription-queue associate` | — | -32602, -32001 |
| `library.associateAudio` | slow | `recordingId`: string<br>`eventId`?: json<br>`course`?: json<br>`lesson`?: json | `{exitCode, data}` of `mynotes transcription-queue associate-audio` | — | -32602, -32001 |
| `library.courseProfile` | fast | `course`: string | `{exitCode, data}` of `mynotes transcription-queue course-profile` | — | -32602, -32001 |
| `library.download` | job | `recordingId`: string | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes transcription-queue download` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `library.editLesson` | slow | `edit`: json | `{exitCode, data}` of `mynotes transcription-queue lesson-edit` (see Editing a lesson and importing audio) | — | -32602, -32001 |
| `library.excludeAudio` | slow | `recordingId`: string | `{exitCode, data}` of `mynotes transcription-queue exclude-audio` | — | -32602, -32001 |
| `library.finish` | slow | `recordingId`: string | `{exitCode, data}` of `mynotes transcription-queue finish` | — | -32602, -32001 |
| `library.folder` | slow | `path`: string | `{exitCode, data}` of `mynotes transcription-queue folder` | — | -32602, -32001 |
| `library.importAudio` | slow | `paths`?: json<br>`items`?: json<br>`eventId`?: json<br>`course`?: json<br>`lesson`?: json<br>exactly one of `paths`, `items` | `{exitCode, data}` of `mynotes transcription-queue import-audio` (see Editing a lesson and importing audio) | — | -32602, -32001 |
| `library.importTranscript` | slow | `path`: string<br>`course`?: string<br>`lesson`?: integer<br>`replace`?: boolean<br>`join`?: boolean<br>at most one of `replace`, `join` | `{exitCode, data}` of `mynotes lesson import-transcript` (see `library.importTranscript` above) | — | -32602, -32001 |
| `library.inspectAudio` | slow | `paths`: json | `{exitCode, data}` of `mynotes transcription-queue inspect-audio` (see Editing a lesson and importing audio) | — | -32602, -32001 |
| `library.lessons` | fast | — | `{exitCode, data}` of `mynotes transcription-queue lessons` | — | -32602, -32001 |
| `library.list` | fast; slow with `sync` | `query`?: string<br>`date`?: string<br>`course`?: string<br>`sync`?: boolean | `{exitCode, data}` of `mynotes transcription-queue library`, computed in-process | — | -32602, -32001 |
| `library.playable` | slow | `path`: string | `{exitCode, data: {status, path}}` of `mynotes transcription-queue playable`: a WAV copy of the recording at `path`, in `state/listening` of the workspace, for a player that does not know its format (the AppImage with AAC). The next copy takes its place | — | -32602, -32001 |
| `library.preferAudio` | slow | `recordingId`: string | `{exitCode, data}` of `mynotes transcription-queue prefer-audio` | — | -32602, -32001 |
| `library.prepareTrash` | slow | `recordingId`: string | `{exitCode, data}` of `mynotes transcription-queue prepare-trash` | — | -32602, -32001 |
| `library.readNames` | fast | `names`: string[] | `{exitCode: 0, data: {names: [{name, course, lesson, sure}]}}`, computed in-process: what the library reads in each file name. With `sure` false `course` is only a proposal, and `lesson` is always the number to propose; both can be `null` | — | -32602, -32001 |
| `library.relink` | slow | `recordingId`: string<br>`path`: string | `{exitCode, data}` of `mynotes transcription-queue relink` | — | -32602, -32001 |
| `library.rename` | slow | `recordingId`: string<br>`title`: string | `{exitCode, data}` of `mynotes transcription-queue rename` | — | -32602, -32001 |
| `library.renameTranscript` | slow | `transcript`: string<br>`name`: string | `{exitCode, data}` of `mynotes transcription-queue rename-transcript` | — | -32602, -32001 |
| `library.restoreAudio` | slow | `recordingId`: string | `{exitCode, data}` of `mynotes transcription-queue restore-audio` | — | -32602, -32001 |
| `library.transcript` | fast | `recordingId`?: string<br>`lectureId`?: string<br>`maxBytes`?: integer<br>exactly one of `recordingId`, `lectureId` | `{exitCode: 0, data: {path, text, truncated, encoding, size}}`, computed in-process (see Transcript text) | — | -32602, -32009 |
| `library.transcripts` | fast; slow with `sync` | `query`?: string<br>`date`?: string<br>`course`?: string<br>`sync`?: boolean | `{exitCode, data}` of `mynotes transcription-queue transcripts` | — | -32602, -32001 |
| `library.verify` | slow | — | `{exitCode, data}` of `mynotes transcription-queue verify-library` | — | -32602, -32001 |
| `memory.reset` | slow | `scope`: string (global \| course)<br>`area`: string (notes \| dialogue)<br>`course`?: string<br>`expectedRevision`: string | `{exitCode, data}` of `mynotes memory reset` | — | -32602, -32001 |
| `memory.show` | fast | `scope`: string (global \| course)<br>`area`: string (notes \| dialogue)<br>`course`?: string | `{exitCode, data}` of `mynotes memory show` | — | -32602, -32001 |
| `memory.update` | slow | `scope`: string (global \| course)<br>`area`: string (notes \| dialogue)<br>`course`?: string<br>`expectedRevision`: string<br>`set`?: object<string><br>`remove`?: string[]<br>`style`?: json<br>`inherit`?: string[] | `{exitCode, data}` of `mynotes memory update` | — | -32602, -32001 |
| `models.catalog` | fast | `provider`: string (codex \| agy \| claude)<br>`saved`?: string<br>`savedEffort`?: string | `{exitCode, data}` of `mynotes models` | — | -32602, -32001 |
| `models.refresh` | job | `provider`: string (codex \| agy \| claude)<br>`saved`?: string<br>`savedEffort`?: string | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes models --refresh` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `notes.batchStatus` | fast | `batchId`: string | `{exitCode, data}` of `mynotes batch-status` | — | -32602, -32001 |
| `notes.decline` | slow | `lecture`: string<br>`candidate`?: string | `{exitCode, data}` of `mynotes publish --decline` | — | -32602, -32001 |
| `notes.history` | fast | `course`?: string | `{exitCode, data}` of `mynotes history` | — | -32602, -32001 |
| `notes.plan` | slow | `course`: string<br>`lessons`?: string<br>`resume`?: string<br>`regenerate`?: boolean<br>`provider`?: string (codex \| agy \| claude)<br>`quality`?: string<br>`instructions`?: string<br>`imageLimit`?: integer<br>`selection`?: json<br>`budgets`?: json<br>`speakerFocus`?: string (lecture \| professor)<br>`contextLessons`?: string<br>`contiguousTranscripts`?: boolean | `{exitCode, data}` of `mynotes notes --plan-only` | — | -32602, -32001 |
| `notes.publish` | job | `lecture`: string<br>`candidate`?: string | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes publish` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `notes.restore` | slow | `backupId`: string<br>`copy`?: boolean | `{exitCode, data}` of `mynotes restore` | — | -32602, -32001 |
| `notes.run` | job | `course`: string<br>`lessons`?: string<br>`resume`?: string<br>`regenerate`?: boolean<br>`provider`?: string (codex \| agy \| claude)<br>`quality`?: string<br>`instructions`?: string<br>`imageLimit`?: integer<br>`selection`?: json<br>`budgets`?: json<br>`speakerFocus`?: string (lecture \| professor)<br>`contextLessons`?: string<br>`contiguousTranscripts`?: boolean | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes notes` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `notes.undo` | slow | `course`: string | `{exitCode, data}` of `mynotes undo` | — | -32602, -32001 |
| `preferences.get` | fast | — | `{exitCode, data}` of `mynotes preferences --show` | — | -32602, -32001 |
| `preferences.saveModels` | slow | `models`: json<br>`expectedRevision`: string | `{exitCode, data}` of `mynotes preferences` | — | -32602, -32001 |
| `profile.save` | slow | `background`?: string<br>`skip`?: boolean<br>exactly one of `background`, `skip` | `{exitCode, data}` of `mynotes profile` | — | -32602, -32001 |
| `provider.login` | job | `provider`: string (codex \| agy \| claude) | `{jobId, job}`; then `job.finished.result` = `{exitCode, data: {provider, status, message, reason?}}` of `mynotes provider-login --json`; `COMPLETED` only when `status` is `ready` (see Signing in to an agent) | `job.started`, `job.progress`, `job.output`, `job.finished`, `provider.authChanged` | -32602; the command's error in `job.finished.error` (-32001) |
| `provider.status` | slow | `provider`: string (codex \| agy \| claude) | `{exitCode: 0, data}`: the agent check that `mynotes doctor` runs | — | -32602 |
| `queue.clear` | slow | — | `{exitCode, data}` of `mynotes transcription-queue clear` | — | -32602, -32001 |
| `queue.configure` | slow | `parallel`: integer | `{exitCode, data}` of `mynotes transcription-queue configure` | — | -32602, -32001 |
| `queue.enqueue` | slow | `allUntranscribed`?: boolean<br>`recordingId`?: string<br>`readyRecordings`?: string[]<br>`parallel`?: integer<br>exactly one of `allUntranscribed`, `recordingId`, `readyRecordings` | `{exitCode, data}` of `mynotes transcription-queue enqueue` | — | -32602, -32001 |
| `queue.job` | slow | `action`: string (retry \| restart \| recover \| remove \| cancel)<br>`jobId`: string | `{exitCode, data}` of `mynotes transcription-queue` | — | -32602, -32001 |
| `queue.pause` | slow | — | `{exitCode, data}` of `mynotes transcription-queue pause` | — | -32602, -32001 |
| `queue.resume` | slow | — | `{exitCode, data}` of `mynotes transcription-queue resume` | — | -32602, -32001 |
| `queue.status` | fast | — | `{exitCode, data}` of `mynotes transcription-queue status`, computed in-process | — | -32602, -32001 |
| `session.close` | server | `release`?: boolean | `{ok}` | — | -32602 |
| `session.open` | server | `visible`?: boolean | `{sessionId}` | — | -32602 |
| `session.setVisible` | server | `visible`: boolean | `{visible}` | — | -32602 |
| `speech.installModel` | job | — | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes install-speech-model` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `speech.verify` | job | `audio`?: string<br>`language`?: string (en \| it) | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes verify-transcription` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `style.edit` | slow | `course`?: string<br>`style`?: json<br>`reset`?: boolean<br>exactly one of `style`, `reset` | `{exitCode, data}` of `mynotes style edit` | — | -32602, -32001 |
| `style.preview` | slow | `course`?: string<br>`output`?: string | `{exitCode, data}` of `mynotes style preview` | — | -32602, -32001 |
| `style.show` | fast | `course`?: string | `{exitCode, data}` of `mynotes style show` | — | -32602, -32001 |
| `system.hello` | server | `protocol`?: integer | `{protocol, server, version, python, platform, pid, workspace, methods, topics, limits}` | — | -32005 |
| `system.ping` | server | — | `{ok, uptimeSeconds}` | — | — |
| `system.shutdown` | server | — | `{ok, jobsRunning}`, then the server exits | — | — |
| `system.stats` | server | — | `{pid, uptimeSeconds, cpuSeconds, childCpuSeconds, rssBytes, threads, requests, notifications, runnerSpawns, jobsStarted, jobsRunning, assistantRunning, spawns, topicComputations}` | — | — |
| `transcription.run` | job | `lectureId`?: string<br>`recordingId`?: string<br>`audio`?: string<br>`again`?: boolean<br>exactly one of `lectureId`, `recordingId` | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes transcribe` | `job.started`, `job.progress`, `job.output`, `job.finished`; `job.progress` stage `TRANSCRIBING` with `phase`, `elapsedSeconds` | -32602; the command's error in `job.finished.error` (-32001, -32002, -32003) |
| `transcription.status` | fast | `lectureId`?: string<br>`recordingId`?: string<br>exactly one of `lectureId`, `recordingId` | `{exitCode, data}` of `mynotes transcription-status` | — | -32602, -32001 |
| `update.check` | slow | — | `{exitCode, data}`: `{status: "NEWER" \| "CURRENT" \| "UNKNOWN", current, version?, notes?, url?, canInstall?}` (see New versions) | — | -32602, -32001 |
| `update.download` | job | — | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes update-download` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `update.open` | slow | — | `{exitCode, data}`: `{status: "OPENED", version}` | — | -32602, -32001 |
| `usage.get` | fast | `lectureId`?: string<br>`batchId`?: string<br>exactly one of `lectureId`, `batchId` | `{exitCode, data}` of `mynotes usage` | — | -32602, -32001 |
| `watch.snapshot` | server | `topic`: string<br>`fresh`?: boolean | Snapshot (cached unless `fresh`) | — | -32602 |
| `watch.subscribe` | server | `topics`: string[] | `{topics, snapshots: {<topic>: Snapshot}}` | `<topic>.changed` (a Snapshot) | -32602 |
| `watch.unsubscribe` | server | `topics`: string[] | `{topics}` still subscribed | — | -32602 |
| `word.installRenderer` | job | — | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes install-word-renderer` (`data.downloaded`: false when the LibreOffice of the computer works) | `job.started`, `job.progress` (stages below), `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `word.verifyRenderer` | job | — | `{jobId, job}`; then `job.finished.result` = `{exitCode, data}` of `mynotes verify-word-renderer` | `job.started`, `job.progress`, `job.output`, `job.finished` | -32602; the command's error in `job.finished.error` (-32001) |
| `workspace.create` | slow | — | `{exitCode, data: null, text}` of `mynotes init`; an existing workspace is not changed | — | -32602, -32001 |

`word.installRenderer` and `speech.installModel` say how far they are in `job.progress`: `DOWNLOADING` with `done` and `total` in bytes, `CHECKING`
(the SHA-256) and, for LibreOffice, `UNPACKING` with `done` and `total` files and `TRYING` (it makes a page). A job that reads slides while LibreOffice is on
its way sends `WAITING_FOR_OFFICE`, for 15 minutes at most, then `PREPARING`.

A parameter marked `?` is optional. Types: `json` is any JSON value, written to a request file when the flag takes a file; `string[]` repeats the flag; `object<string>` passes `--flag KEY VALUE` per entry.
