"""The text of a transcript, whatever program wrote it. The file itself is never changed."""
from __future__ import annotations

import codecs
import re
from pathlib import Path

FORMATS = {'.txt', '.md', '.srt', '.vtt', '.docx', '.pdf'}
BOMS = ((codecs.BOM_UTF8, 'utf-8-sig'), (codecs.BOM_UTF32_LE, 'utf-32'), (codecs.BOM_UTF32_BE, 'utf-32'),
        (codecs.BOM_UTF16_LE, 'utf-16'), (codecs.BOM_UTF16_BE, 'utf-16'))
CUE = re.compile(r'^\s*(?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3}\s*-->')


def declared(content: bytes) -> str | None:
    """The encoding that the first bytes of a text tell, if they do."""
    named = next((name for mark, name in BOMS if content.startswith(mark)), None)
    if named is None and b'\0' in content[:4000]:
        named = 'utf-16-le' if content[1:4000:2].count(0) > content[:4000:2].count(0) else 'utf-16-be'
    return named


def decode(content: bytes) -> str:
    """UTF-8 and UTF-16 as declared or as found; anything else is an old Windows text file."""
    for name in filter(None, (declared(content), 'utf-8', 'cp1252')):
        try:
            return content.decode(name)
        except UnicodeDecodeError:
            continue
    return content.decode('latin-1')


def _captions(text: str) -> str:
    """The words of a subtitle file, without numbers, times, tags and the lines that rolling captions repeat."""
    words: list[str] = []
    for block in re.split(r'\n\s*\n', text):
        lines = block.split('\n')
        cue = next((number for number, line in enumerate(lines) if CUE.match(line)), None)
        for line in lines[cue + 1:] if cue is not None else ():
            line = re.sub(r'<[^>\n]*>', '', line).strip()
            if line and line != (words[-1] if words else None):
                words.append(line)
    return '\n'.join(words)


def read_transcript(path: Path) -> str:
    """The text, or a ValueError that tells the student what is wrong with this file and what to do."""
    suffix, name = path.suffix.casefold(), f'«{path.name}»'
    if not path.is_file():
        raise ValueError(f'{name} non è un file leggibile: forse è stato spostato, rinominato o eliminato. Scegli di nuovo la trascrizione.')
    if suffix not in FORMATS:
        raise ValueError(f'{name} non è una trascrizione che MyNotes sa leggere. Salvala come TXT, DOCX, PDF, SRT o VTT e riprova.')
    try:
        if suffix == '.docx':
            from .extraction import extract_docx
            text = '\n'.join(item['content'] for item in extract_docx(path)[0])
        elif suffix == '.pdf':
            from .extraction import extract_pdf
            text = '\n'.join(page['content'] for page in extract_pdf(path)[0])
            if not text.strip():
                raise ValueError(f'{name} è un PDF di sole immagini, forse una scansione: non contiene testo. Serve un file con il testo della lezione.')
        else:
            text = decode(path.read_bytes()).replace('\r\n', '\n').replace('\r', '\n')
            if sum(ord(char) < 32 and char not in '\n\t\f' for char in text[:4000]) > 10:
                raise ValueError(f'{name} non contiene testo leggibile. Aprilo per controllarlo, poi salvalo di nuovo come TXT.')
            if suffix in {'.srt', '.vtt'}:
                text = _captions(text)
    except OSError as error:
        raise ValueError(f'MyNotes non riesce ad aprire {name}. Controlla che tu possa aprirlo e che non sia ancora in copia, poi riprova.') from error
    except ValueError:
        raise
    except Exception as error:  # python-docx and PDFium have their own classes for a damaged or locked file.
        raise ValueError(f'MyNotes non riesce a leggere {name}: è rovinato o protetto da password. '
                         'Aprilo con il suo programma, copia il testo in un file TXT e scegli quello.') from error
    if not text.strip():
        raise ValueError(f'{name} è vuoto: non c’è testo da cui scrivere gli appunti. Scegli un altro file.')
    return text.strip()
