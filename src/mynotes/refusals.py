"""What a student reads when MyNotes cannot do something: one plain sentence, and a code that the apps can rely on."""
from __future__ import annotations

import errno
import json
import sqlite3
import sys
from pathlib import Path

PROGRAM_FILES = {'.json', '.sqlite3', '.lock', '.tmp', '.pid'}
UNEXPECTED = ('MyNotes si è fermato per un errore imprevisto. Quello che era già salvato è intatto: riprova. '
              'Se succede di nuovo, chiudi e riapri MyNotes.')
DAMAGED = 'Un file di lavoro di MyNotes è rovinato, forse per una copia o una sincronizzazione interrotta. I tuoi Word non sono stati toccati.'


class Refusal(ValueError):
    """The message says what happened, that nothing was lost and what to do. The code never changes with the wording."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def said(error: BaseException) -> str:
    """The sentence for the student. MyNotes' own errors speak for themselves; those of Python and of the computer do not."""
    chain = [error]
    while (chain[-1].__cause__ or chain[-1].__context__) and len(chain) < 10:
        chain.append(chain[-1].__cause__ or chain[-1].__context__)
    if any(isinstance(link, OSError) and link.errno in {errno.ENOSPC, errno.EDQUOT} for link in chain):
        return 'Lo spazio sul disco è finito: libera spazio. Quello che era già salvato è intatto: poi riprova.'
    if isinstance(error, OSError):
        path = Path(str(error.filename)) if error.filename else None
        if error.errno in {errno.EACCES, errno.EPERM, errno.EROFS, errno.EBUSY} and path:
            return (f'Non posso scrivere o leggere in «{path.parent}»: se il file è aperto in un altro programma chiudilo, '
                    'altrimenti controlla i permessi della cartella.')
        if error.errno == errno.ENOENT and path and path.suffix.casefold() not in PROGRAM_FILES:
            return f'Non trovo «{path.name}»: forse è stato spostato, rinominato o cancellato. Rimettilo dov’era, oppure sceglilo di nuovo.'
        return UNEXPECTED if error.errno or not str(error) else str(error)
    if isinstance(error, sqlite3.OperationalError) and 'locked' in str(error):
        return 'Un’altra finestra di MyNotes sta salvando: riprova tra qualche secondo.'
    if isinstance(error, (json.JSONDecodeError, UnicodeError, sqlite3.DatabaseError)):
        return DAMAGED
    # Python's own errors carry a word of the program, never a sentence.
    return str(error) if isinstance(error, (ValueError, RuntimeError)) and str(error) else UNEXPECTED


def record(error: BaseException) -> dict:
    """The sentence and the code for the apps, the technical words for the log."""
    code, message = getattr(error, 'code', None), said(error)
    cause = error.__cause__ or error
    detail = f'{type(cause).__name__}: {cause}'
    return {**({'code': code} if isinstance(code, str) else {}), 'message': message, **({'detail': detail} if message not in detail else {})}


def show(error: BaseException) -> None:
    """The last words of a command that failed. A program that reads them also gets the record, as one line of JSON."""
    print(f'mynotes: {said(error)}')
    if not sys.stdout.isatty():
        print(json.dumps(record(error), ensure_ascii=False), file=sys.stderr)


def shown(stderr: str) -> dict:
    """The record that `show` left in the output of a command."""
    for line in reversed(stderr.splitlines()):
        try:
            found = json.loads(line)
        except ValueError:
            continue
        if isinstance(found, dict) and 'message' in found and 'stage' not in found:
            return found
    return {}
