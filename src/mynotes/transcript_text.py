"""The text of a transcript, whatever program wrote it. The file itself is never changed."""
from __future__ import annotations

import codecs
import re
from html import unescape
from pathlib import Path

FORMATS = {'.txt', '.md', '.srt', '.vtt', '.docx', '.pdf'}
BOMS = ((codecs.BOM_UTF8, 'utf-8-sig'), (codecs.BOM_UTF32_LE, 'utf-32'), (codecs.BOM_UTF32_BE, 'utf-32'),
        (codecs.BOM_UTF16_LE, 'utf-16'), (codecs.BOM_UTF16_BE, 'utf-16'))
CLOCK = r'(?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?'
CUE = re.compile(rf'^\s*{CLOCK}\s*--?>\s*{CLOCK}')
HEADER = re.compile(r'(?:NOTE|STYLE|REGION)(?:\s|$)')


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
    """The words of a subtitle file, without numbers, times, tags and the lines that rolling captions repeat.

    Programs disagree on the empty lines: only the times say where a caption starts, so no word is lost with them.
    A file without times is a text with the wrong extension.
    """
    lines = [line.strip() for line in text.split('\n')]
    times = [number for number, line in enumerate(lines) if CUE.match(line)]
    if not times:
        return text
    web = text.startswith('WEBVTT')
    # Captions have a name each, or none has: a number, or in web captions any code alone after an empty line.
    first = next((line for line in reversed(lines[:times[0]]) if line), '')
    named = bool(first) and not first.startswith('WEBVTT') and ' ' not in first
    words: list[str] = []
    for start, end in zip(times, [*times[1:], len(lines)]):
        block = lines[start + 1:end]
        if named and end < len(lines):
            while block and not block[-1]:
                block.pop()
            if block and (block[-1].isdigit() if first.isdigit() else ' ' not in block[-1] and block[-2:-1] in ([], [''])):
                block.pop()
        comment = False
        for before, line in zip(lines[start:end], block):
            comment = web and bool(line) and (comment or not before and bool(HEADER.match(line)))
            line = unescape(re.sub(r'<[^>\n]*>', '', line)).replace('\xa0', ' ').strip()
            if line and not comment and line != (words[-1] if words else None):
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
            if suffix in {'.srt', '.vtt'} or text.startswith('WEBVTT') or sum(bool(CUE.match(line)) for line in text[:4000].split('\n')) > 1:
                text = _captions(text)
    except OSError as error:
        raise ValueError(f'MyNotes non riesce ad aprire {name}. Controlla che tu possa aprirlo e che non sia ancora in copia, poi riprova.') from error
    except ValueError:
        raise
    except Exception as error:  # python-docx and PDFium have their own classes for a damaged or locked file.
        raise ValueError(f'MyNotes non riesce a leggere {name}: è rovinato o protetto da password. '
                         'Aprilo con il suo programma, copia il testo in un file TXT e scegli quello.') from error
    if not re.search(r'\w', text):  # Spaces, invisible marks or dashes are nothing to pay a request for.
        raise ValueError(f'{name} è vuoto: non c’è testo da cui scrivere gli appunti. Scegli un altro file.')
    return text.strip()
