"""A request that MyNotes turns down: a sentence for the student, and a code that the apps can rely on."""
from __future__ import annotations

import sys

MARK = 'mynotes-code: '


class Refusal(ValueError):
    """The message says what happened, that nothing was lost and what to do. The code never changes with the wording."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def show(error: BaseException) -> None:
    """The last words of a command that failed. The code is for `mynotes serve`, not for a person at a terminal."""
    print(f'mynotes: {error}')
    if isinstance(code := getattr(error, 'code', None), str) and not sys.stdout.isatty():
        print(MARK + code, file=sys.stderr)


def code_in(stderr: str) -> str | None:
    return next((line[len(MARK):].strip() for line in reversed(stderr.splitlines()) if line.startswith(MARK)), None)
