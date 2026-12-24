"""Which course and which lesson the name of a file says. The only rule: the library, the queue, imports, texts and the apps ask here.

Many students keep the recordings of all their courses in one folder. A wrong course is much worse than none, so a file is given
to a course by itself only when nothing else in its name could make it another one («Storia dell'arte» is not «Storia»).
What is only likely is a proposal, that the student sees and confirms.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, replace
from functools import lru_cache
from typing import Any

_LESSON = 'vorlesung|leccion|lezione|lecture|lesson|clase|class|lecon|lez|lec|l'
LESSONS = frozenset(_LESSON.split('|'))
# "STATL07" is STAT, L, 07.
TOKEN = re.compile(rf'[0-9]+|[^\W\d_]+?(?=(?:{_LESSON})[0-9])|[^\W\d_]+')
NUMBERED = frozenset('n no nr num numero number'.split())
OF = frozenset('di del dello della dell dei degli delle d da de du des der of the'.split())
# After or before the name of a course they make a longer one: «Economia e società», «Analisi II», «Introduzione alla statistica».
ROMAN = frozenset('i ii iii iv v vi'.split())
JOINS = OF | ROMAN | frozenset('e ed et y und and al allo alla all ai agli alle per for in to su sul sulla sull con with nel nella il lo la gli le un una a an'.split())
DAYS = ('lunedi martedi mercoledi giovedi venerdi sabato domenica lun mar mer gio ven sab dom '
        'monday tuesday wednesday thursday friday saturday sunday mon tue wed thu fri sat sun')
STREETS = frozenset('via viale piazza piazzale largo vicolo street st road rd avenue ave'.split())
MONTH = ('(?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre|gen|feb|mar|apr|mag|giu|lug|ago|sett?|ott|nov|dic|'
         'january|february|march|april|may|june|july|august|september|october|november|december|jan|jun|jul|aug|sept?|oct|dec|'
         'enero|febrero|abril|mayo|junio|julio|septiembre|octubre|noviembre|diciembre|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|decembre|'
         'januar|februar|marz|juni|juli|oktober|dezember)')
# What recorders, phones and students write around a course, and says nothing of which one it is.
RECORDER = frozenset(('registrazione registrazioni recording recordings rec audio aud voce voice vocale vn memo memos ptt wa whatsapp nuova nuovo new file '
    'sd ds dm gmt zoom track traccia').split())
NEUTRAL = LESSONS | NUMBERED | OF | RECORDER | frozenset((DAYS + ' lezioni lessons lectures corso course prof professor professore professoressa '
    'parte part pt copia copy am pm at ore alle h mattina pomeriggio sera').split()) | frozenset(MONTH[3:-1].replace('?', '').split('|'))
# Too ordinary to be the short form of a course, or a course by themselves.
COMMON = NEUTRAL | frozenset(('lab laboratorio prova prove test esame exam esercitazione esercizi intro info nota note notes appunti modulo '
    'demo foto video interview meeting riunione ripasso aula telefono').split())
_TIME = r'[0-2]?\d[-.: h][0-5]\d(?:[-.: m][0-5]\d)?(?!\d)'
WHEN = re.compile('|'.join((
    rf'(?<!\d)(?:19|20)\d\d([-./ ]?)(?:0?[1-9]|1[0-2])\1(?:3[01]|[12]\d|0?[1-9])(?!\d)(?:[ t,-]+(?:at |alle |ore )?{_TIME})?',
    rf'(?<!\d)(?:3[01]|[12]\d|0?[1-9])([-./ ])(?:0?[1-9]|1[0-2])\2(?:19|20)?\d\d(?![-./ ]?\d)(?:[ ,-]+(?:at |alle |ore )?{_TIME})?',
    rf'(?<!\d)(?:3[01]|[12]\d|0?[1-9])(?:st|nd|rd|th|°)?[-. ]*(?:(?:de|of) )?{MONTH}\b(?:[-,. ]*(?:del? )?(?:19|20)?\d\d(?!\d))?',
    rf'\b{MONTH}[-. ]*(?:(?:19|20)\d\d|(?:3[01]|[12]\d|0?[1-9])(?:st|nd|rd|th)?(?:[-,. ]+(?:19|20)\d\d)?)(?!\d)',
    r'\b(?:ore|at|alle|h) ?[0-2]?\d(?:[-.:h ]?[0-5]\d)?(?!\d)', r'(?<!\d)[0-2]?\d ?(?:h(?:[0-5]\d)?|am|pm)\b',
    r'(?<![\d.:])[0-2]?\d[.:][0-5]\d(?:[.:][0-5]\d)?(?![\d])')))
TITLE = re.compile(r'\s-+\s|[–—:]')  # What follows is what the lesson is about.


@dataclass(frozen=True)
class Read:
    course: str | None = None
    lesson: int | None = None
    sure: bool = False  # Otherwise only a proposal.
    maybe: int | None = None  # The number to show to the student, who can change it: never used by itself.


@dataclass(frozen=True)
class _Course:
    code: str
    names: tuple[tuple[str, ...], ...]  # In words: the code first, then the name.
    signed: bool  # Its code is not a word of its name: in capitals it can only be that course.


def _plain(text: str) -> str:
    """Without accents and underscores, as long as it is in lower case."""
    return ''.join(char for char in unicodedata.normalize('NFKD', text) if not unicodedata.combining(char)).replace('_', ' ')


def _words(text: str) -> tuple[str, ...]:
    return tuple(TOKEN.findall(_plain(text).lower()))


def _initials(words: tuple[str, ...], skip: frozenset[str]) -> str:
    """NSD is «Network systems design»; EGI, or EEGDI, «Economia e gestione delle imprese». A number of the name stays."""
    return ''.join(word if word.isdigit() or word in ROMAN and at else '' if word in skip else word[0] for at, word in enumerate(words))


@lru_cache(maxsize=8)
def _courses(rows: tuple[tuple[str, ...], ...]) -> tuple[tuple[_Course, ...], dict[str, frozenset[str]], re.Pattern]:
    courses, index = [], {}
    short: dict[str, frozenset[str]] = {}
    for code, name, *aliases in rows:
        names = tuple(words for words in map(_words, (code, name, *aliases)) if words)
        for initials in {_initials(words, skip) for words in names[1:] for skip in (ROMAN, JOINS)} - COMMON - JOINS:
            if sum(map(str.isalpha, initials)) > 2:
                short[initials] = short.get(initials, frozenset()) | {code}
        joined, word = ''.join(_words(code)), _words(name)
        courses.append(_Course(code, names, joined != ''.join(word) and joined not in word))
        for words in names:
            index[''.join(words)] = index.get(''.join(words), frozenset()) | {code}
    index = {**short, **index}  # The name of a course counts more than the initials of another.
    # A code like GEN9 or MAR3 is not a day.
    codes = [re.escape(name) for name in index if re.fullmatch(r'[^\W\d_]+[0-9]+', name)]
    return tuple(courses), index, re.compile(rf"(?<![^\W_])({'|'.join(codes) or '(?!)'})(?![0-9])")


def _known(configuration: dict[str, Any]):
    return _courses(tuple((course['code'], course['name'], *course['aliases']) for course in configuration['courses']))


def named(name: str, configuration: dict[str, Any]) -> str | None:
    """The course that has exactly this name: a folder called «Storia»."""
    codes = _known(configuration)[1].get(''.join(_words(name)), frozenset())
    return next(iter(codes)) if len(codes) == 1 else None


class _File:
    def __init__(self, stem: str, codes: re.Pattern) -> None:
        # The code in the copies that MyNotes makes, and Finder's copy suffix, are not of the lesson.
        stem = re.sub(r'--[0-9a-f]{12}$', '', stem.strip())
        copy = re.search(r'\s+\(([0-9]+)\)$', stem)
        self.copy = bool(copy and int(copy[1]) >= 2)
        self.plain = _plain(stem[:copy.start()] if self.copy else stem)
        self.text = ''.join(part if at % 2 else WHEN.sub(lambda day: '~' * len(day[0]), part) for at, part in enumerate(codes.split(self.plain.lower())))
        found = list(TOKEN.finditer(self.text))
        self.words, self.spans = [word[0] for word in found], [word.span() for word in found]

    def between(self, left: int, right: int) -> str:
        return self.text[self.spans[left][1]:self.spans[right][0]]

    def lesson(self, start: int = -1, end: int = -1) -> tuple[int | None, bool]:
        """The number of the lesson, and whether the word «lezione» says so. Alone it counts only right after the course, or as the whole name."""
        said, words, last = set(), self.words, len(self.words) - 1
        for at, word in enumerate(words):
            glued = at != end and self.spans[at][0] and self.text[self.spans[at][0] - 1].isalpha()  # The end of «vol3».
            if word not in LESSONS or start <= at < end or glued:
                continue
            number = at + 2 if at < last and words[at + 1] in NUMBERED else at + 1
            if number > last or not words[number].isdigit() or any(re.search(r'[^\s.#°-]', self.between(one, one + 1)) for one in range(at, number)):
                continue
            after = number + 2 if number < last and words[number + 1] in JOINS else number + 1
            two = after <= last and words[after].isdigit() and len(words[after]) < 4 and '~' not in self.between(after - 1, after)
            said.add(None if two or len(words[number]) > 3 else int(words[number]))
        if said:
            return (said.pop() or None if len(said) == 1 else None), True
        numbers = [at for at, word in enumerate(words) if word.isdigit() and len(word) < 4 and not start <= at < end]
        if end < 0:
            return (int(words[0]) or None if numbers and not last and '~' not in self.text else None), False
        # «Statistica 3», and not «Statistica 3 esercizi».
        alone = numbers == [end] and self.numbered(end) and (end == last or words[end + 1] in NEUTRAL or re.search(rf'~|{TITLE.pattern}', self.between(end, end + 1)))
        return (int(words[end]) or None if alone else None), False

    def only_number(self, taken: set[int]) -> int | None:
        """The only short number there is. A phone counts its own, «Nuova registrazione 12», or writes where it was, «Via Roma 3»."""
        numbers = [word for at, word in enumerate(self.words) if word.isdigit() and len(word) < 4 and at not in taken]
        counted = self.copy or len(self.words) > 1 and all(word in RECORDER or word.isdigit() for word in self.words)
        return int(numbers[0]) or None if len(numbers) == 1 and not counted and STREETS.isdisjoint(self.words) else None

    def numbered(self, end: int) -> bool:
        """True when a short number is just after the name."""
        return end < len(self.words) and self.words[end].isdigit() and len(self.words[end]) < 4 and not re.search(r'[^\s.-]', self.between(end - 1, end))

    def around(self, start: int, end: int, signed: bool) -> str:
        """'clear': nothing else says a course; 'words': others may; 'longer': the name goes on, and is another one."""
        left, right = self.words[:start], self.words[end:]
        # «Lezione 3 analisi 2»: that 2 is of the course, and this one does not have it.
        if self.numbered(end) and self.lesson(start, end)[1]:
            return 'words'
        for at in range(end, len(self.words)):  # The name ends where a day, a number or a title begins.
            gap = self.between(at - 1, at)
            if TITLE.search(gap) or '~' in gap or self.words[at].isdigit() and (at == end or self.words[at - 1] in LESSONS):
                right = self.words[end:at]
                break
        if signed and (rest := self.plain[self.spans[end - 1][1]:]).upper() != rest:
            right = []
        clear = [all(word in NEUTRAL or word.isdigit() for word in side) for side in (left, right)]
        if not clear[0] and left[-1] in JOINS or not clear[1] and right[0] in JOINS:
            return 'longer'
        return 'clear' if all(clear) else 'words'


def _in_full(file: _File, index: dict[str, frozenset[str]]) -> list[tuple[int, int, frozenset[str]]]:
    found, longest = [], max(map(len, index), default=0)
    for start in range(len(file.words)):
        joined = ''
        for end in range(start + 1, len(file.words) + 1):
            joined += file.words[end - 1]
            if len(joined) > longest:
                break
            if joined in index:
                found.append((start, end, index[joined]))

    def covered(start, end):
        for first, last, _ in found:
            if first <= start and end <= last and (first, last) != (start, end):
                # «Statistica 2», with both «Statistica» and «Statistica 2»: a lesson of one, or the other?
                numbered = first == start and all(word.isdigit() for word in file.words[end:last]) and file.between(end - 1, end)
                if not numbered or file.lesson(first, last)[0]:
                    return True
        return False
    return [match for match in found if not covered(*match[:2])]


def _shortened(file: _File, courses: tuple[_Course, ...]) -> Read:
    """«STAT L07», «Network systems 3» for «Network systems design»: the beginning of the name of one course only."""
    best: dict[tuple[int, str], int] = {}
    for start, word in enumerate(file.words):
        if len(word) < 3 or word.isdigit() or word in COMMON or word in JOINS:
            continue
        for course in courses:
            for words in course.names:
                if any(other.startswith(word) for other in words):
                    same = 0
                    while start + same < len(file.words) and same < len(words) and words[same].startswith(file.words[start + same]):
                        same += 1
                    best[start, course.code] = max(best.get((start, course.code), 0), same)
    if len({start for start, _ in best}) > 1:
        length = max(best.values())
        best = {key: same for key, same in best.items() if same == length}  # «network», then «systems».
    top = [key for key, same in best.items() if same == max(best.values())]
    if len(top) != 1 or not best[top[0]]:
        return Read()
    (start, code), same = top[0], best[top[0]]
    if file.around(start, start + same, False) != 'clear':
        return Read()
    number, said = file.lesson(start, start + same)
    word, name = file.words[start], next(course.names[1:2] for course in courses if course.code == code)
    first, last = file.spans[start]
    sure = said and len(best) == 1 and len(word) > 3 and file.plain[first:last].isupper() and bool(name) and len(name[0]) == 1 and name[0][0].startswith(word)
    return Read(code, number, sure)


def read(stem: str, configuration: dict[str, Any], *, home: str | None = None, declared: bool = False) -> Read:
    """`home` is the course that the folder of the file is of. A file there is of another course when its name begins with that one or,
    in a folder with any name that the student `declared` of one course, when it clearly says another."""
    courses, index, codes = _known(configuration)
    file = _File(stem, codes)
    matches = _in_full(file, index)
    several = len(frozenset().union(*(match[2] for match in matches))) > 1
    found = Read()
    if matches and not several:
        found = max((_full(file, courses, *match) for match in matches), key=lambda one: (one.sure, one.course is not None))
    elif not matches:
        found = _shortened(file, courses)
    if home and not (found.sure and found.course != home and (declared or matches and matches[0][0] == 0)):
        number = found.lesson if found.course == home else file.lesson()[0] if file.around(0, 0, False) == 'clear' else None
        found = Read(home, number, True)
    said, clear = file.lesson()
    return replace(found, maybe=found.lesson or (said if clear else file.only_number({at for start, end, _ in matches for at in range(start, end)})))


def _full(file: _File, courses: tuple[_Course, ...], start: int, end: int, codes: frozenset[str]) -> Read:
    if len(codes) != 1:
        return Read()
    code, words = next(iter(codes)), file.words[start:end]
    course = next(course for course in courses if course.code == code)
    written = file.plain[file.spans[start][0]:file.spans[end - 1][1]]
    signed = course.signed and written == code
    around, (number, said) = file.around(start, end, signed), file.lesson(start, end)
    # One or two letters, a number or «Audio» are in many names: only at the start, and never with other words.
    ordinary = (all(word in COMMON or word.isdigit() for word in words) and not all(map(str.isdigit, words))
                and not (signed and (said or words[-1].isdigit())))
    weak = ordinary or sum(char.isalpha() for word in words for char in word) < 3
    initials = ''.join(words) not in map(''.join, course.names)
    if around == 'longer' or around != 'clear' and (weak or initials and not written.isupper()) or weak and start:
        return Read()
    return Read(code, number if said or around == 'clear' else None, around == 'clear' and not ordinary)
