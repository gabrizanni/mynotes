# Contributing

Read [the principles](docs/PRINCIPLES.md) first: they decide what to build, what may stop a
delivery and what counts as done.

## Set up and check

You need Python 3.12 and `uv`; the app also needs Node 22.12 and Rust.

```sh
git clone https://github.com/gabrizanni/mynotes.git
cd mynotes
git switch develop
uv sync --locked
uv run pytest
uv run python scripts/check_public_tree.py
git diff --check
```

Try things on a workspace of your own, never on your real courses: set `MYNOTES_HOME`,
`MYNOTES_CAPTURE_HOME`, `MYNOTES_USER_HOME` and `MYNOTES_WORKSPACE` to temporary folders.
Tests use synthetic lessons and fake agents: passing tests do not prove a real request, a
microphone or a page in Microsoft Word.
Say in the pull request what you did not try.

This repository is public. Never commit credentials, recordings, transcripts, course documents,
calendar links or personal paths.

## Branches and pull requests

| Branch | For |
| --- | --- |
| `main` | Stable releases, only through a pull request from `develop` |
| `develop` | Integrated development; every topic branch starts here and comes back here |
| `feat/`, `fix/`, `docs/`, `test/`, `chore/` | One coherent change |

Write commit messages that say the result, such as `fix: preserve transcript identity during
recovery`. Open the pull request into `develop` with the problem, the new behavior, the checks you
ran and the known limits. Both shared branches ask for a green `test-build-audit` check and closed
review conversations. They are merged with a merge commit; never force-push them or rewrite what is
published, use `git revert`. A release is a pull request from `develop` to `main`, then a tag.

## Where things are

| To change | Read |
| --- | --- |
| How notes are written and what may stop them | [NOTES_FLOW.md](docs/NOTES_FLOW.md) |
| Commands, models, study guides, memory | [GENERATION.md](docs/GENERATION.md) |
| What the app and the engine say to each other: a contract | [SERVE.md](docs/SERVE.md) |
| The app | [desktop/README.md](desktop/README.md) |
| Recorder, calendars, transcription | [CAPTURE.md](docs/CAPTURE.md) |
| Linux and Windows | [LINUX.md](docs/LINUX.md), [windows/PARITY.md](windows/PARITY.md) |
| Packages and scripts | [scripts/README.md](scripts/README.md) |
| The service that receives the reports | [feedback/README.md](feedback/README.md) |
| Speed of the engine | [PERFORMANCE.md](docs/PERFORMANCE.md) |
| What was really tried | [VALIDATION.md](docs/VALIDATION.md) |
| Name, logo, colors | [BRAND.md](docs/BRAND.md) |

The shared desktop app lives in `desktop/`. Build resources and dependency locks are in `setup/`.
