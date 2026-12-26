# Command reference: models, notes, study guides, memory

The app does all this with buttons. This page is for the assistant in the chat, for scripts and
for whoever develops MyNotes. How the notes are written and what can stop them is in
[NOTES_FLOW.md](NOTES_FLOW.md); the recorder is in [CAPTURE.md](CAPTURE.md). Every command has
`--help`. `OPS` is a course code, `OPS-L01` a lesson, `OPS-0123456789ab` a saved job.

## Agents and models

```sh
mynotes models --provider codex --refresh --json   # ask the installed CLI what it offers
mynotes preferences --show                         # default, overrides, effective, revision
mynotes preferences --provider agy --model gemini-4-hydrogen-high --effort high
mynotes provider-login --provider codex
```

- MyNotes is built for fast, mid-priced models. Without a saved choice it uses **Gemini 4 Hydrogen
  High** with Agy and **GPT-6.1 Terra High** with Codex. A saved choice always wins.
- On two real lectures Hydrogen High took about two minutes a lesson and Medium a little over one,
  with about 1.6 times the output tokens. Read blind, its notes held 67 and 69 of 74 facts on the
  first, against 60 to 65, and 65 and 67 of 70 on the second, against 62. Few runs: a direction, not a benchmark. Medium is the choice that spares quota.
- An account without Hydrogen High gets Medium, as long as nobody chose a model: before the first
  notes MyNotes asks Agy once for its list, which starts no generation.
- Models and efforts come from the CLI, so new ones appear without a new MyNotes. Apart from
  that first time, only an explicit refresh asks for them: it starts no generation, reads no token
  and stops after 20 seconds. If it fails, the last list stays. Being on the list does not prove that your plan includes a model.
- A saved model that the agent no longer offers stops before any request and asks for another.
  MyNotes never changes an agent or a model you chose.
- Chat and notes share one choice, or have one each: `overrides.chat` and `overrides.notes` are a
  selection (`provider`, `model`, `effort`) or `null` to inherit the default. Save them together with
  `preferences --models-json JSON --expected-revision REV`. An open chat and a saved job keep the
  model they started with.

## Courses and their files

```sh
mynotes inventory "PATH"                        # look at a folder without creating anything
mynotes course add --help
mynotes course link OPS "PATH" --dry-run --json # what would be connected
mynotes course link OPS "PATH" --json
mynotes course restore-word OPS --json          # put back a course Word that was deleted
```

- `course link` reads the names in that folder and in its direct subfolders, up to 1,000 entries. It
  moves nothing. If more than one file can be the notebook or the Word, it saves nothing and lists
  them: choose with `--notes`, `--notes-file`, `--handout-file` or `--recordings`.
- One personal notebook per course. Headings such as `Lezione 1`, `Lesson 1` or `L1` separate the
  lessons; a Word without them counts whole for the lesson it is given to. `NOTA AI:` (or `NOTE AI:`)
  marks a question for the writer. MyNotes never writes in the notebook.
- One Word per course. `--publication-mode review` asks for approval before each update;
  `automatic`, the default, updates it with a backup.

## Write the notes

```sh
mynotes notes OPS --lessons 1-6 --plan-only     # sources, requests, what is missing: free
mynotes notes OPS --lessons 1-6
mynotes notes OPS --resume OPS-0123456789ab --json
mynotes batch-status OPS-0123456789ab --json
mynotes usage OPS-L01 --json                    # recorded attempts; `--batch ID` for a job
mynotes lesson process OPS-L01 --audio "FILE"   # from the audio to the Word in one command
mynotes lesson import-transcript --help
```

- One request for each lesson, in the order of the numbers; the Word is updated after each.
- `--instructions TEXT`, `--image-limit N`, `--quality` and `--provider` count for this request only.
  `--quality` is `base`, `standard` (default), `approfondito` or `revisione`: the last two add
  requests to check the text.
- What the student wrote is in the request once, in their own words. When two things disagree, the first
  wins: the sources, `--instructions`, their free words on the style, the choices of style, and what they
  said about the course and the exam, which decides what gets more room. Questions are in the language of the notes.
- `--contiguous-transcripts` stops before the first lesson without a transcript.
  `--speaker-focus professor` leaves out the voices from the room, if the transcript tells them apart.
- `--regenerate` writes again from the start and keeps the earlier jobs. `--resume` finishes a saved
  one. They cannot be used together.
- `notes` does not transcribe; `lesson process` does.
- In `usage` a missing counter means unknown, not zero. It is not an invoice.

## The course Word

```sh
mynotes update OPS-L01 OPS-L02     # put saved notes in the Word, no request
mynotes undo OPS                   # take back the last update; again, the one before
mynotes history OPS
mynotes restore BACKUP_ID
mynotes recover                    # finish or roll back an interrupted update
mynotes build OPS-L01 --mode standalone
mynotes publish OPS-L01            # approve a candidate, in review mode
```

An update builds the new Word, checks it, saves a backup and then replaces the file in one step.
Your edits are kept: when they are in the same passage, the lesson in the course Word stays as you
left it and the new version is in the lesson's own Word. Undo and restore first save what is there.

## Transcribe

```sh
mynotes transcribe OPS-L10 --json
mynotes transcription-status OPS-L10 --json
mynotes transcription-queue status --json
```

Exit code 3 with `BUSY` means that another transcription has the place; 4 with `NEEDS_REVIEW` that
the result is kept but has to be checked. Transcription is local and never starts the notes.
A lecture in another language than the one of its course is recognized before it is transcribed, and
written in its own: `language_check` in the result says so. See [the details](SERVE.md#a-lecture-in-another-language).

## Candidates without publishing

`generate-batch`, `build-batch`, `recover-batch` and `visual-review` are for diagnosis and for jobs
saved by earlier versions. Nothing they make enters the course Word by itself.

```sh
mynotes generate-batch OPS --lessons 1-6 --plan-only
mynotes generate-batch OPS --resume OPS-0123456789ab --build-word
mynotes build-batch OPS-0123456789ab --mode both --json
mynotes recover-batch OPS-0123456789ab --json   # add --apply to use a saved answer
```

`--budgets FILE` declares verified limits of a model: `verified_for_model`, `context_tokens`,
`output_tokens`, `output_reserve_per_lesson`, `visual_tokens_per_image`. Without them MyNotes goes
ahead with the warning `UNVERIFIED_MODEL_LIMITS`; it never cuts a source.

`--selection FILE` settles by hand which lesson explains a slide. The ids come from the plan:

```json
{
  "sha256:HASH_FROM_THE_PLAN:page:10": {
    "owner": "OPS-L01",
    "status": "supplement",
    "anchor": {"after": "S009", "before": "S011"}
  }
}
```

`status` is `taught`, `supplement`, `material`, or `deferred` with `reason` and `review_before` (the
later lesson to look at). `uses` lists other lessons with `role` (`introduction`, `development`,
`recall`, `supplement`), `reason` and transcript `evidence_ids`. A cover or divider that was looked
at can be `material` with `structural_review`: `kind` (`title` or `section_divider`), `reason` and
the `image_sha256` of the image; never a diagram, code or data.

## Study guides

```sh
mynotes study OPS --lessons 6-10 --purpose quiz --plan-only
mynotes study-schema --json
mynotes study OPS --lessons 6-10 --purpose quiz --manifest reviewed-sources.json --output quiz.docx
mynotes study-verify quiz.docx
```

A guide is a separate Word, not a part of the course Word. The assistant reads all the sources and
writes the manifest; the student never fills it in. It has `schema_version`, `course`, `lessons`
(numbers), `sources` (`id`, `path`, `sha256`, `kind`, `lesson_ids`, `review_status`), `evidence` (`id`,
`source_id`, `content`, `location`), `topics` (`id`, `title`, `evidence_ids`, `quantitative`), `links`
(`id`, `url`, `title`, `source_id`) and `limitations`. `review_status: complete` means that the source
was really read. A link that could not be opened is a limitation, never a summary.

`--candidate content.json` rebuilds the Word from saved content, without a request. An existing file
is never replaced. After the checks were really made, `study-verify` records them with
`--editorial-reviewed --visual-reviewed --word-verified`.

## Preferences that last

```sh
mynotes context --activity notes --course OPS   # what the assistant reads before a task
mynotes memory show --scope global --area dialogue --json
mynotes memory update --scope course --course OPS --area notes --expected-revision REV --set examples "Show every step."
mynotes memory update --scope course --course OPS --area notes --expected-revision REV --style-json '{"image_limit":3}'
```

- `--area` is `notes` or `dialogue`, `--scope` is `global` or `course`; the course wins. `--set KEY
  TEXT` adds or replaces a rule, `--remove KEY` forgets it, `--inherit FIELD` goes back to the general
  style, `memory reset` clears an area.
- `REV` is the `revision` that `memory show` has just given. An old one answers `MEMORY_CONFLICT` and
  writes nothing: read again.
- A changed preference counts from the next request. It never writes a lesson again by itself.
