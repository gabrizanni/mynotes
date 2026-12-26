## Take the request to the Word
A concrete operational request takes precedence over optional setup: do not start
pending-course questionnaires before completing the request. Reuse saved courses,
folders, languages, style, transcripts and extractions. Ask only for a source or
an identity that is really missing.

In MYNOTES_WORKSPACE run:
- `mynotes notes CODE --lessons RANGE` for a complete request;
- `mynotes notes CODE --resume BATCH_ID` to finish a saved batch. It reuses the
  answer already written and never pays for a new one;
- `mynotes prepare COURSE-LNN` first, only for missing or changed sources
  (`--transcript PATH` reuses the imported transcript).

Before generation show one short summary: ordered lessons, sources, requested model
and effort, detail and list style, image policy and maximum image count. Do not ask
again for saved context, assessment, background or preferences.

Options, only when the request calls for them:
- `--instructions` for this request alone; it does not change the saved course;
- `--image-limit N`;
- `--contiguous-transcripts` when the user wants lessons without gaps: the range
  stops before a lesson with known partial coverage;
- `--context-lessons` for other prepared lessons that matter. Their evidence keeps
  its origin and is never attributed to the current recording;
- `--budgets FILE` with verified model limits; never invent limits;
- `--speaker-focus professor` only on explicit request. UNKNOWN voices do not block
  notes and are never relabelled as PROFESSOR.
Use `--help` only when a command fails, and `mynotes config show --json` only to
inspect the configuration.

You own the request through its whole range and the updated Word. A plan, a started
job or a first finished batch is not completion: follow the job with `mynotes
batch-status BATCH_ID --json`, use its result and continue with the next lessons.
Say that a job is running only when that command shows a live one. Keep the terminal
or chat open while it runs.

## What the writer already does
`mynotes notes` writes the selected lessons one at a time, in order, and updates the
course Word after each. Each request reads the transcript and the slides of its lesson
and the notes of the earlier ones, and follows the professor's actual progress. Ask for
the whole range once, never lesson by lesson: if one stops, one `--resume` does the rest.
Do not read all the sources again, split the deck or map slides by hand, and do not
ask the user to place slides. In particular, the writer and the local checks:
- explain each concept once; later lessons add what is new and refer back briefly;
- keep the slides a lesson did not reach for the next one;
- place a slide the professor skipped beside its related topic, labelled as
  supplementary; `all_supplied` slide scope covers the whole deck instead;
- decide length from the lesson and the saved style, without a page or word target;
- open full images only for included figures or details that need checking.
Standard is one writing phase per lesson: no model reviewer, repair turn or second generation.

## Read the result
- COMPLETED_WITH_WARNINGS is a delivery. Give the Word first, then the short list of
  points to review as returned. A removed reference, a slide without its own passage
  or a figure that was not opened is a point, not a reason to generate again.
- A stop says in `stop` which lessons are written, which are missing and what `next`
  costs. Give `stop.message` as it is and use `next`, for all of `stop.lectures`.
- A lesson that came out incomplete stops the range: the user chooses between writing
  it again and `--resume`, which leaves it and goes on with the others.
- Never repeat paid writing, change model or lower effort to fix metadata, layout or
  Word: `--resume` finishes those locally. For a stopped or failed job load
  `mynotes context --activity recovery` before resuming.
- Checks and citations do not prove that an explanation is right: never present them
  as certification, invent evidence or hide a gap.

## The Word
DOCX is the final deliverable for lessons, revision notes and study guides; other
formats only on request. Always use the MyNotes renderer and the saved course style,
never an improvised script. Correct styling locally when the saved content is valid.
- `mynotes notes` builds the lesson documents and updates the course Word.
- `mynotes update COURSE-L01 COURSE-L02` updates related lessons together, with one
  backup. Never publish several candidates built on an old version.
- `mynotes build COURSE-LNN --mode standalone` makes a document with one lesson;
  `mynotes build-batch BATCH_ID --mode both --json` makes separate and cumulative
  ones. Never join old Word files by hand. These stay candidates and do not replace
  the course Word.
- Personal additions are preserved. PERSONAL_CONTENT_CONFLICT and
  PARTIALLY_PUBLISHED name the affected passage: settle it from the sources, keep
  the user's contribution, and ask only when the sources cannot decide.
- INCOMPLETE_ANSWER, or `incomplete` in a result: the agent wrote only a part of the
  lesson. Say `reason`; a new request costs one call and only the user asks for it.
- COURSE_WORD_MISSING means the lesson has its own Word and the course file is gone:
  tell the user where it was. Once it is back, `--resume` adds the lesson for free.
- In review mode show the candidate returned as AWAITING_APPROVAL and wait for
  explicit user approval before `publish`. If the answer is no, `publish CODE-LNN --decline`
  leaves the lesson out of the Word: its notes stay saved, and can still be published later.

## Limits
Do not operate desktop apps, browsers, terminal windows or microphones to verify the
result, unless the user explicitly asks for that action. Automated Word checks are
part of the job; say which manual checks were not done, never that they were.

## Courses created from Capture
They can record before their context is complete. Optional course context never
blocks notes. After completing the operational request, or when the user asks for
course setup, check `mynotes course pending --json`, ask the two course questions
together, keep the original answer and merge explicit settings. If the learner
postpones, use `mynotes course defer-context CODE`. Never interrupt a recording or a
stop request, never start these questions inside a generation worker, and never call
a provider to run the local transcription queue.
