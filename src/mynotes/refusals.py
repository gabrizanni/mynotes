"""What a student reads when MyNotes cannot do something: one plain sentence, and a code that the apps can rely on."""
from __future__ import annotations

import errno
import json
import os
import re
import sqlite3
import sys
from pathlib import Path

DENIED = {errno.EACCES, errno.EPERM, errno.EROFS, errno.EBUSY}
PROGRAM_FILES = {'.json', '.sqlite3', '.lock', '.tmp', '.pid'}
UNEXPECTED = ('MyNotes si è fermato per un errore imprevisto. Quello che era già salvato è intatto: riprova. '
              'Se succede di nuovo, chiudi e riapri MyNotes.')
# In Italian it is for the student; in English, or with the words of a program, it is a check for who develops MyNotes.
ITALIAN = re.compile(r"\b(?:il|lo|la|le|gli|un|una|di|del|dello|della|dei|degli|delle|dal|dalla|al|alla|ai|agli|alle|nel|nella|nei|sul|sulla|che|non(?!-)|è|"
                     r"sono|già|più|da|con|se|si|ancora|prima|dopo|puoi|questo|questa|questi|nessun|nessuna|scegli|riprova|hai|ha)\b|\b(?:l|un|d|c|dell|all|nell|dall|sull|quest)’", re.I)
TECHNICAL = re.compile(r"Traceback|Errno|\b\w+(?:Error|Exception)\b|\bJSON\b|0x[0-9a-f]{4}|(?:^|\s)--[a-z]")
CODE = re.compile(r"([A-Z][A-Z_]{3,}): (?=\S)")
NO_AGENT = 'AGENT_NOT_CHOSEN: Non hai ancora scelto l’assistente AI che scrive gli appunti: sceglilo nelle Impostazioni, poi riprova. Le lezioni sono al loro posto.'
TOO_HIGH = ('MyNotes scrive gli appunti delle lezioni da 1 a 99. Se la tua ha un numero più alto, cambialo dalla scheda della lezione: '
            'trascrizione e file restano dove sono.')
DAMAGED = 'Un file di lavoro di MyNotes è rovinato, forse per una copia o una sincronizzazione interrotta. I tuoi Word non sono stati toccati.'


class Refusal(ValueError):
    """The message says what happened, that nothing was lost and what to do. The code never changes with the wording.

    An error of another class can start with the code instead: `ASRError('ENGINE_MISSING: Il motore…')`.
    """

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def no_course(code: str) -> str:
    return f'COURSE_NOT_FOUND: Non trovo il corso «{code}»: forse è stato tolto. Aggiungilo di nuovo con lo stesso nome e ritrovi le sue lezioni.'


def without_names(text: str) -> str:
    """The sentence alone: a folder of the student may well be called "JSON" or "0x30c1"."""
    return re.sub(r"«[^«»]*»|(?:\b[A-Za-z]:)?[\\/][^\s»)]+", "", text)


def for_students(text: str) -> bool:
    text = without_names(text)
    return bool(ITALIAN.search(text)) and not TECHNICAL.search(text)


def disk_full(error: BaseException) -> bool:
    """The database has an error of its own for it, that is no damaged file; Windows has three, and Python knows only one of them."""
    return (isinstance(error, OSError) and (error.errno in {errno.ENOSPC, errno.EDQUOT} or getattr(error, 'winerror', None) in {39, 112, 1295})
            or isinstance(error, sqlite3.Error) and getattr(error, 'sqlite_errorcode', None) == sqlite3.SQLITE_FULL)


def told(error: BaseException) -> tuple[str, str]:
    """The code for the apps and the sentence for the student. MyNotes' own errors in Italian speak for themselves, the others are for the log.

    An error class can have `in_plain_words`: what to say in place of its English.
    """
    chain = [error]
    while (chain[-1].__cause__ or chain[-1].__context__) and len(chain) < 10:
        chain.append(chain[-1].__cause__ or chain[-1].__context__)
    if any(map(disk_full, chain)):
        return 'DISK_FULL', 'Lo spazio sul disco è finito: libera spazio. Quello che era già salvato è intatto: poi riprova.'
    if isinstance(error, OSError) and error.errno:
        path = Path(str(error.filename)) if error.filename else None
        if error.errno in DENIED and path:
            # With the folder it is in: every course may have its «Slide».
            place = Path(*(path if os.path.isdir(path) else path.parent).parts[-2:])
            return 'NO_PERMISSION', (f'Non posso scrivere o leggere in «{place}»: se il file è aperto in un altro programma chiudilo, '
                                     'altrimenti controlla i permessi della cartella.')
        if error.errno == errno.ENOENT and path and path.suffix.casefold() not in PROGRAM_FILES:
            return 'FILE_GONE', f'Non trovo «{path.name}»: forse è stato spostato, rinominato o cancellato. Rimettilo dov’era, oppure sceglilo di nuovo.'
        return 'UNEXPECTED', UNEXPECTED
    if isinstance(error, sqlite3.OperationalError) and 'locked' in str(error):
        return 'SAVING_ELSEWHERE', 'Un’altra finestra di MyNotes sta salvando: riprova tra qualche secondo.'
    if isinstance(error, (json.JSONDecodeError, UnicodeError, sqlite3.DatabaseError)):
        return 'FILE_DAMAGED', DAMAGED
    code, text = getattr(error, 'code', None), str(error)
    from .asr import ASRError
    if isinstance(error, ASRError):
        from .asr_outcome import CAUSES, explain
        if (cause := explain(error))[0] in {row[0] for row in CAUSES}:
            return cause
    if prefix := CODE.match(text):
        code, text = prefix[1], text[prefix.end():]
        text = text[0].upper() + text[1:]
    code = code if isinstance(code, str) else 'REFUSED'
    if for_students(text):
        return code, text
    from .providers import ProviderError
    if agent := next((link for link in chain if isinstance(link, ProviderError)), None):
        from .notes_outcome import CAUSES, cause
        return cause(agent), CAUSES[cause(agent)]
    if words := getattr(error, 'in_plain_words', None):
        return code, words
    return 'UNEXPECTED', UNEXPECTED


def said(error: BaseException) -> str:
    return told(error)[1]


def details(sentence: str) -> dict:
    """The names and the lesson in a sentence, for an app that says it in another language."""
    names, lesson = re.findall(r'«([^«»]+)»', sentence), re.search(r'\blezione (\d+)', sentence)
    return {**({'names': names} if names else {}), **({'lesson': int(lesson[1])} if lesson else {})}


def record(error: BaseException) -> dict:
    """The sentence and the code for the apps, the technical words for the log."""
    code, message = told(error)
    cause = error.__cause__ or error
    detail = f'{type(cause).__name__}: {cause}'
    return {'code': code, 'message': message, **details(message), **({'detail': detail} if message not in detail else {})}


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
