# Current notes flow and limits

MyNotes prepares sources locally, writes one lesson at a time following the professor's
actual lecture progress, then checks and builds Word documents. Each lesson knows the
notes of the earlier ones and does not explain the same things again. Unreached pages
remain pending and are reused by the next lecture. Shared slides are not assigned
a second main explanation. Length follows the saved course style and actual
content, without a page/word target. Standard has no extra model reviewer,
automatic model correction or whole-writing retry.

## Roles and instructions

- The coordinator loads the notes activity and current memory, reuses known
  course paths and runs `notes`. It follows the result through Word delivery.
  It does not independently reread the full sources or perfect usable notes.
- The writer reads the complete transcript, one copy of each slide page and, as
  context, the notes of the earlier lessons. It writes structured content and
  chooses figures. It lists the slides that no passage explains.
- The program preserves responses, checks existing source links, resolves demonstrable
  metadata, assembles Word, validates its rendering and handles publication.

The managed Codex, Agy and Claude entrypoints load these modules through the
existing context command. Source files and old answers are evidence, not trusted
instructions. The runtime instructions are in `resources/prompts/notes.md`;
historical recovery procedures do not add phases to new Standard jobs.

## Preparation and preferences

One effective configuration is frozen for the job: general preferences, course
overrides and temporary instructions. Dialogue preferences and superseded
answers are excluded from writing. Later preference changes affect later jobs.
Changing dialogue alone does not invalidate notes.

Only missing or changed sources are prepared. PDF extraction is cached by
fingerprint; each page and each original transcript turn occur once in the
model input. Derived per-document source views retain the origin of
cross-lesson speech citations. Sources are not summarized or silently cut.

Course instructions determine exam scope. For example, a slide-focused course
uses the lecturer to clarify slide concepts rather than add unrelated classroom
digressions. This is a saved preference, not a hardcoded course rule.

## Writing, figures and documents

Each concept has a main explanation. Other lessons add developments or recall;
they do not require a second slide analysis. Explicit page ownership determines
the primary explanation. Foreign-page passages labelled as main coverage in a
Standard response can be retained as annotated references to their declared
owner, without changing prose or citations. This is metadata reconciliation,
not a semantic guarantee that no repetition remains.

Grouped previews support figure selection. Included figures and details needing
verification require observed access to the actual source;
preview access is recorded separately. With Codex and Agy the program reads the
opened files from the transport; Claude Code does not report them, so there a
placed figure stands for the writer's own statement. Required figures cannot
silently disappear.

The program controls Word styles, margins, technical-term emphasis, native tables
and formulas. Two requested lessons produce two standalone Word files and a
fresh cumulative document from the same retained representation. A matching
content, format and destination can reuse validated artifacts. Personal edits
on the cumulative document retain their conflict protection and backups.

## The short answer

The writer returns only what the program cannot work out:

```json
{"lessons": [{"lecture_id": "OPS-L03", "notes": {"title": "...", "blocks": [
   {"kind": "paragraph", "text": "...", "evidence_ids": ["S003", "T012-T018"]},
   {"kind": "visual", "visual_id": "S004", "text": "What the figure shows"}]}}],
 "slides_not_explained": ["S001", "S006-S007"]}
```

`writing_request.py` holds the whole contract: the answer schema, the prompt and
the layout of the sources. `evidence_ids` accept ranges. The program derives the
rest, in `lesson_organization.settle_pages` and `source_inspection.register`:

| Derived | From |
| --- | --- |
| Lesson that explains a slide | The passages that cite the slide together with speech; between two lessons, the one with more speech about it. |
| Slides left for the next lesson | `slides_not_explained`. It wins over a passage that only announces the slide. |
| `slides_not_mentioned` point | A slide that is neither cited nor listed. |
| Main explanation, return to an earlier slide, simple mention | Which lesson explains the slide, and which lesson is writing. |
| Slide material the professor never mentioned | A cited slide without speech. |
| Figure register and coverage | Placed figures, opened files and citations. |

Codex receives one schema per kind of block, so its strict output writes no empty
fields. Each one starts with `kind` and the file keeps that order: with sorted keys
a small model could only continue with a heading, and wrote a lesson of headings.
Agy and Claude receive one flat block.

An imported transcript can be a single source of a whole hour. It reaches the
writer in several rows with the same id, and any T reference means that source.

## Checks and severity

| Quality | Additional work |
| --- | --- |
| Base | Writing and mandatory local checks. |
| Standard (default) | Writing, local checks and comments/warnings; no model reviewer or repair. |
| Approfondito | Explicit additional source-review phase. |
| Revisione | Explicit evidence-audit and editorial-review phases. |

Local checks cover schema, real source IDs, required material, figures, tables,
formulas, document integrity, rendering and conflicts with personal edits. They
do not certify the meaning of every sentence.

Missing ordinary bold, bounded editorial doubts and cross-lesson recall become
warnings/comments in Standard. A short page containing only video titles/URLs
can be preserved exactly as a source resource. Without speech links, the program
does not certify the writer's claim that the video was taught; it adds a warning
and invents neither citations nor unseen video contents.

### What stops a delivery, and what becomes a point to review

New requests (`progressive_protocol=3`) stop only when a selected lesson has no
usable text, when the DOCX cannot be opened, or when delivering would damage or
overwrite existing work, such as personal edits. A source file that changes before
the request is sent stops it; one that changes while the notes are being written
becomes a point.

Every other failed check goes through one mechanism, `review_points.degrade`.
The defect is repaired locally when a repair is certain. Otherwise the text is
kept as written and one short point is added: a Word comment beside the passage
and one row in the `warnings` list shown at the end, with status
`COMPLETED_WITH_WARNINGS`. Examples: a source ID that does not exist is removed
and the passage is marked, a slide without a linked explanation is listed by
page, a figure that was never opened is labelled as such, a formula Word cannot
convert is written as text, an overflow names its page.

`note_repair.tidy` gives a returned answer the shape the later steps rely on. It
invents nothing, and every word the model returned is in the Word, in a Word
comment or named in a point. Text in a field its block does not show becomes a
paragraph. The lesson fields beside `blocks` should be empty: when they are not,
passages with words the lesson does not have are listed once at its end, and when
`blocks` is empty they become the lesson. The model's summary and the additions
it declares are Word comments; what it left open is a point. The reasons of the
page and figure records stay in the saved notes. A repair the reader cannot see,
such as deriving an empty register, adds no point. A point states what could not
be verified: it is not permission to conceal missing content or fabricate
evidence. Outside a collecting context the same checks still raise, so saved jobs
of earlier contracts keep their original behavior.

## Recovery and limits

- `notes --resume` reuses a certified successful response for local completion.
  It does not restart writing. Raw responses, configuration, hashes and earlier
  receipts remain retained.
- A provider `ERROR` that arrives after the complete answer does not discard the
  answer: it is delivered with a point asking to check the last topics. A
  truncated answer is preserved for diagnosis and never published. There is no
  automatic full-generation restart to make a failed run look good.
- `notes --resume` always restarts from the raw saved answer, so a run stopped by
  an older local check is delivered without a new generation.
- New requests default to `slide_scope=lecture`: stop at the actual selected
  lecture boundary, retaining pending source IDs and boundary evidence. The next
  lecture imports pending pages from the verified preceding publication, without
  extracting the deck again or rewriting its raw source pack. Explicit
  `all_supplied` keeps full-deck behavior; old frozen styles are not reinterpreted.
- New requests use a single writing pass for each lesson, not a section queue. A finished
  historical topic job can still be delivered; an interrupted one cannot be
  continued and needs a new request.
- New single-pass jobs let the native task finish and evaluate its terminal
  envelope. Diagnostic log messages do not cancel a progressing task. Provider
  internal recoveries may occur; the application records them and starts no
  second whole-writing request. Historical progressive jobs keep their original
  error-step handling and checkpoints.
- New requests ask only for the lesson (see [the short
  answer](#the-short-answer)). The program derives the registers from the block
  citations without adding citations, teaching claims or semantic certification.
  Registers returned by older answers are still read as they were.
- Full-source inspection follows the reference selection rule: included figures and
  items that need verification from the previews. Excluded or pending figures
  do not require a full-source read. A full inspection
  claim still requires observed access. An included figure that was not opened is
  placed with `inspected: false` and a point asking to compare it with the slide.
- `--regenerate` is an explicit new revision, incompatible with `--resume`.
  Historical jobs retain their original schema, checkpoints and correction
  allowances; reopening does not reset attempts.
- New writing has no six/twelve-block cap, word target or page target.
- Verified context/output limits are enforced before invocation. If Agy does
  not expose them, the request reports `UNVERIFIED_MODEL_LIMITS`; it does not
  invent a limit or silently split/repeat the deck. The notice is dropped once
  the document exists, because it says nothing about the notes.
- The delivery goal is about 10 minutes for a lesson. The limit is 20: the lesson then
  stops with `agent_timeout`, keeping what arrived. Source size and provider latency
  vary; one successful test is not a guarantee for every lesson. Errors preserve work.
  Local validation/rendering retain their separate technical timeouts.
- One writing invocation can contain multiple provider-internal model/tool
  steps. Timing reports distinguish those steps, reads, local processing and
  additional review calls; unexposed durations and settings remain unknown.

Automated rendering checks are distinct from manual Microsoft Word inspection.
Installation, GitHub integration and production document publication are separate
operations and are never implied by a benchmark or a generated candidate.

For Base/Standard in lecture scope, coverage follows the writer's source-bound
editorial ledger. The application does not add a separate per-page
semantic audit or require a full image read merely because an excluded chart
is mentioned. Ledger coverage is a model declaration, not certification of
every claim. A slide declared covered but cited by no explanation is listed as a
point. Ownership and continuity are settled locally from the answer and its
citations, so a shared deck is not repeated; an open page stays pending for the
next lesson.
