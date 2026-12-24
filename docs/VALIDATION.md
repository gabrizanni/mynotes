# What was tried, and what was not

A passing test, a real request, a page seen in Microsoft Word and a real classroom are four different
proofs. This page says which one each part of 0.5.0 has. The records of earlier versions are in
`docs/VALIDATION.md` of tag `v0.4.1`.

| Part | Tried | Not tried |
| --- | --- | --- |
| Writing a lesson | One real lecture of 18,000 words with Gemini 4 Hydrogen, GPT Luna and GPT Terra; three real lessons one after the other; other long lectures replayed from saved answers | A comparison of the models on many lessons. The ten minutes are a target, not an average |
| Stops and resumes | A job stopped at each of its two hundred or so writes to disk, with a fake agent; full disk, lost network, crash, restart | Every way a real agent can fail |
| The course Word | Automatic tests on synthetic documents, rendered with LibreOffice | A complete review of the pages in Microsoft Word |
| Contract with the app | Every method that needs no agent, recorder or network, called by the app's own client on the real server | |
| Mac app | Used in its real window on real data | Many different Macs; recording a whole lecture in a classroom with this version |
| Linux | See the table in [LINUX.md](LINUX.md) | A real suspend, a lost microphone, a second distribution |
| Windows | Builds and tests in CI | Everything in [windows/PARITY.md](../windows/PARITY.md) that needs a real computer |
| Assistant in the chat | The limits of Claude Code and Codex, from their options and from `codex sandbox` | Codex and Antigravity held inside the workspace during a real reply |

## Before a release

```sh
uv run pytest
uv run python scripts/check_public_tree.py
uv run python scripts/validate_word_pipeline.py /tmp/mynotes-word-check
uv run python scripts/build_dmg.py
```

Then, on the DMG that will be published and not on another build:

1. Install it on a Mac account that never had MyNotes, and over a 0.4.x with courses.
2. Record a short test and listen to it.
3. Write one real lesson with each agent that is declared, and note minutes and requests.
4. Open the Word in Microsoft Word and read it all beside the slides.
5. Edit it by hand, write the next lesson, undo.

Write here what was done, with the commit. Leave out names, courses and private paths.
