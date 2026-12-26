# How the notes are written

One request to the agent for each lesson, then everything else on this computer. The principles
behind these choices are in [PRINCIPLES.md](PRINCIPLES.md), the commands in
[GENERATION.md](GENERATION.md), what the apps receive in [SERVE.md](SERVE.md).

1. **Prepare**, free. The transcript, the slides and the notebook of the lesson are read once and
   kept. Only what is new or changed is read again.
2. **Write**, one request. The agent gets the whole transcript, each slide page once, small previews
   of the pages and the notes of the earlier lessons. It returns the lesson, not a report about it.
3. **Check and repair**, free. MyNotes works out which lesson explains each slide, checks every
   citation and turns what it cannot verify into a point to review.
4. **Build the Word**, free. The lesson's own Word and the course Word, rendered once to look at the
   layout, then an update with a backup.

A lesson is meant to take about ten minutes and may take twenty of writing at most; the time the
computer sleeps does not count. Then it stops with `agent_timeout` and keeps what arrived.
Local work has its own limits. These are targets and limits, not measurements of every lesson.

## Several lessons together

They are written one at a time, in the order of their numbers, and the course Word grows after
each. The writer can read the last two earlier lessons in full and the others as headings, key
terms and recap (`earlier_lessons.py`). They are context, never a source, so writing lesson 2 again
leaves lesson 3 as it is. Notes stop where the teacher stopped: slides that no passage explains
wait for the next lesson, and a shared deck is not explained twice. If a lesson stops, the ones
before it are already in the Word and one resume writes the rest.

## What the agent returns

```json
{"lessons": [{"lecture_id": "OPS-L03", "notes": {"title": "...", "blocks": [
   {"kind": "paragraph", "text": "...", "evidence_ids": ["S003", "T012-T018"]},
   {"kind": "visual", "visual_id": "S004", "text": "What the figure shows"}]}}],
 "slides_not_explained": ["S001", "S006-S007"]}
```

`writing_request.py` holds the whole contract: schema, prompt and layout of the sources. The program
works out the rest, in `lesson_organization.settle_pages` and `source_inspection.register`:

| Worked out | From |
| --- | --- |
| The lesson that explains a slide | The passages that cite it together with speech; between two lessons, the one with more speech about it |
| Slides left for the next lesson | `slides_not_explained`; it wins over a passage that only announces the slide |
| The point `slides_not_mentioned` | A slide that is neither cited nor listed |
| Slides the teacher never mentioned | A cited slide without speech: labelled as extra material |
| Figures and coverage | The figures placed, the files opened and the citations |

Codex gets one schema for each kind of block, with `kind` first; Agy and Claude get one flat block.
An imported transcript can be a single source of an hour: it is sent in rows with the same id.

The agent that writes can only read. Codex and Claude start without the user's configuration,
plugins and MCP servers; Agy has no switch for them, so launchers such as `npx` are skipped on Mac
and Linux and every tool except reading is denied. With Codex and Agy MyNotes sees which files were
opened; Claude Code does not report it, so there a placed figure is the writer's own statement.

## What stops a delivery, and what becomes a point to review

Only three things stop it: no usable text, a DOCX that cannot be opened, or a risk for existing
work. A source that changes before the request stops it too, because nothing has been spent.

Everything else goes through `review_points.degrade`: it is repaired when the repair is certain,
otherwise the text stays as written and gets a Word comment and a row in `warnings`, with status
`COMPLETED_WITH_WARNINGS`. Examples: a citation that does not exist is removed and the passage marked,
a formula Word cannot convert is written as text, a figure that was never opened is labelled so.

`note_repair.tidy` gives the answer the shape the later steps need. It invents nothing, and every word
the agent returned is in the Word, in a comment or named in a point.

An answer that covers only part of the lesson never replaces a complete one
(`whole_lesson.py`, `INCOMPLETE_ANSWER`). Checks do not certify the meaning of every sentence: the
student is asked to compare the notes with the slides.

| Quality | Requests for each lesson |
| --- | --- |
| `base`, `standard` (default) | One. Local checks only |
| `approfondito` | One, plus a review against the sources |
| `revisione` | One, plus a check of the evidence and an editorial review |

## Nothing is paid twice

- The raw answer is saved before anything looks at it. `--resume` starts again from it, for free.
- An attempt that started and left no answer may have been charged: it is never repeated unasked.
- An error that arrives after a complete answer does not throw the answer away.
- There is no automatic second generation, no other agent and no other model.
- `--regenerate` is the student's choice to write again. The earlier jobs stay.

## The course Word

A lesson is replaced only if MyNotes can prove it wrote what is there: its own last update, from the
index or the journal. Without that proof the text is the student's. An edit is what a reader sees
(text, formatting, pictures, formulas, comments), not the XML that Word rewrites when it saves. When
the student edited a lesson, the course Word keeps it and the new version is in the lesson's own
Word (`PARTIALLY_PUBLISHED`). A course Word that is missing is never replaced by an empty one.

Layout: native tables and equations; a new Word has 1.5 cm margins and styles from the packaged template, and then keeps the look the student gives it. The render
finds empty pages and overflow; it is not a review in Microsoft Word.

## Correcting a saved job by hand

For the assistant in the chat, when the student points out defects. None of these edits saved
answers; hashes are SHA-256 of sorted compact UTF-8 JSON, indexes start from zero.

- **`notes OPS --resume BATCH --review-defects FILE`**: `base_notes_sha256` and `defects`, each with
  `lecture_id`, `path` (`blocks[N]`), `evidence_id` and `reason`. It spends the single correction of
  that job, one more request, and changes only those blocks.
- **`notes OPS --resume BATCH --review-references FILE`**: free, for a stopped job with wrong citations.
  `version: 1`, `base_notes_sha256`, `reason` and up to 12 `changes`, each with `target` (`organization` or
  `block`), `index`, `lecture_id`, `before_sha256`, `evidence_ids` and `reason`. Text and slide owners
  cannot change. Version 2 can also attach a missing slide to a paragraph that already explains it.
- **`visual-review BATCH --file FILE`**: free, puts back a figure in a stopped section-by-section job.
  `source_proof_sha256` (hash of the saved `request.json`), `accepted_units`, `reason` and 1–12 `changes`,
  each with `evidence_id`, `image_sha256`, `before_sha256`, `owner`, `content_kind` (`chart` or `diagram`),
  `placement` (`before_footer`), `label` and `reason`.

## Jobs of earlier versions

A saved job keeps the contract it was made with (`progressive_protocol`): a finished one can still be
delivered, an interrupted section-by-section one of 0.4.1 needs a new request. How those contracts
worked is in the documents of tag `v0.4.1`.
