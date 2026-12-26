"""A lecture held in another language than the one saved for the course.

The recognizer writes the language it is told. An English lecture of a course saved as Italian came back one third in
invented Italian, and the notes lost those minutes. So before a transcription five short samples are listened to, and only
if they agree the lecture is written in the language it is in. Of a text made before that check, or that it did not
correct, the plan of the notes says it: never a block, only the student knows.
"""
from __future__ import annotations

import array
import json
import math
import re
import shutil
import sys
import time
import wave
from pathlib import Path

from .utils import atomic_json_write

# Short words that no other language here has.
COMMON = {
    'en': 'the of and is that you we this are was have with what they from'.split(),
    'it': 'il di che non sono questo questa della gli anche più perché quindi nel allora'.split(),
    'fr': 'les des est vous nous dans pour avec ça qui sur donc mais cette être'.split(),
    'es': 'el los las pero está esto muy porque cuando también entonces hay para como más'.split(),
    'de': 'der die das und ist nicht ein eine wir sie mit für auf auch dass'.split()}
CALLED = {'en': 'inglese', 'it': 'italiano', 'fr': 'francese', 'es': 'spagnolo', 'de': 'tedesco'}
FEWEST, TIMES = 100, 3  # Of those words, and how many more than in the language it was transcribed in: that lecture had 4 times as many.
SAMPLES, SECONDS, SURE = 5, 20, 3  # Of the lecture, how long each, and how many must be beyond doubt.
SHORTEST = 300  # Seconds: a recording that is over sooner is transcribed again in the time this check would take.
SPOKEN = 12  # Words in a sample: of silence or noise the recognizer names a language too, and writes a phrase of its own.
LISTENED = 'language-check.json'


def _counted(text):
    words = re.findall(r"[^\W\d_]+", text.casefold())
    return len(words), {language: sum(word in common for word in words) for language, common in ((name, set(list_)) for name, list_ in COMMON.items())}


def _clearly(language, text):
    """True when the words are of that language too: what the recognizer says of itself is not enough."""
    _, count = _counted(text)
    return language in count and count[language] >= max(4, TIMES * max(value for name, value in count.items() if name != language))


def agreed(heard):
    """The one language of all the samples, [(language, text)], or None: a lesson in two languages, or too little to tell."""
    spoken = [(language, text) for language, text in heard if _counted(text)[0] >= SPOKEN]
    languages = {language for language, _ in spoken}
    return languages.pop() if len(languages) == 1 and sum(_clearly(*sample) for sample in spoken) >= SURE else None


def _loudness(lecture, start):
    lecture.setpos(int(start * lecture.getframerate()))
    samples = array.array('h', lecture.readframes(SECONDS * lecture.getframerate()))
    if sys.byteorder != 'little':
        samples.byteswap()
    few = samples[::37]
    return math.fsum(map(abs, few)) / max(1, len(few))


def _cut(audio, duration, directory):
    """[(second, file)]: from each fifth of the lecture the loudest of a few moments, so not the silence before it nor a break."""
    from .asr import extract_audio_clip
    part, cut = duration / SAMPLES, []
    with wave.open(str(audio), 'rb') as lecture:
        if lecture.getsampwidth() != 2:
            return []
        for number in range(SAMPLES):
            moments = [number * part + (part - SECONDS) * step / 6 for step in range(1, 6)]
            start = max(moments, key=lambda moment: _loudness(lecture, moment))
            clip = directory / f'sample-{number + 1}.wav'
            extract_audio_clip(audio, clip, start=start, duration=SECONDS)
            cut.append((round(start), clip))
    return cut


def in_another(language):
    """What the student reads: it proposes to correct the course, and leaves it as it is."""
    return (f'Questa lezione è in {CALLED[language]}: l’ho trascritta in {CALLED[language]}. Se lo sono anche le altre, '
            'correggi «Lingua delle lezioni» nel profilo del corso.')


def told_in(text):
    """The language that sentence names, at the head of a transcript (`asr.write_transcript_text`), or None."""
    return next((language for language in CALLED if in_another(language) in text[:1000]), None)


def listen(engine, audio, attempt, *, model, configured, duration):
    """The `language_check` of a transcription that is about to start, or None when there is nothing to check.

    `used` is another language than `configured` only if the samples agree. Whatever goes wrong here, the lecture is
    transcribed as the student said."""
    from .asr import ASRError
    recognize = getattr(engine, 'recognize', None)
    if recognize is None or configured == 'auto' or not duration or duration < SHORTEST:
        return None
    began, directory = time.monotonic(), Path(attempt) / 'language'
    try:
        cut = _cut(audio, duration, directory)
        heard = recognize([clip for _, clip in cut], directory, model=model)
        language = agreed(heard)
        check = {'configured': configured, 'used': configured, 'seconds': round(time.monotonic() - began, 1),
                 'samples': [{'at_seconds': at, 'language': said, 'words': _counted(text)[0]} for (at, _), (said, text) in zip(cut, heard)]}
        if language and language != configured.split('-')[0].casefold():
            check.update(used=language, message=in_another(language))
        atomic_json_write(Path(attempt) / LISTENED, check)
        return check
    except (ASRError, OSError, ValueError, TypeError, KeyError, AttributeError, EOFError, wave.Error):
        return None
    finally:
        shutil.rmtree(directory, ignore_errors=True)


def listened(attempt):
    """The check of an earlier attempt, whose words are used again."""
    try:
        check = json.loads((Path(attempt) / LISTENED).read_text(encoding='utf-8'))
        return check if isinstance(check, dict) and isinstance(check.get('used'), str) else None
    except (OSError, ValueError):
        return None


def warnings(packs):
    """One row for each lesson that MyNotes transcribed in a language, while most of its words are of another.

    When most of the samples were in that language too, but not all as the correction wants, more words than the other are enough."""
    found = []
    for lecture, pack in packs.items():
        told = str((pack.get('transcription') or {}).get('language') or '')[:2].casefold()
        if told not in COMMON:  # A text the student brought: nobody chose a language for it.
            continue
        _, count = _counted(' '.join(str(row.get('text') or '') for row in pack['evidence'] if row['id'].startswith('T')))
        heard = max(count, key=count.get)
        samples = ((pack['transcription'].get('language_check') or {}).get('samples') or [])
        most = sum(row.get('language') == heard and row.get('words', 0) >= SPOKEN for row in samples) >= SURE
        if heard != told and count[heard] >= max(FEWEST, (1 if most else TIMES) * count[told]):
            found.append({'lecture_id': lecture, 'code': 'other_language', 'reason': (
                f'La lezione è {"quasi tutta" if count[heard] >= TIMES * count[told] else "in gran parte"} in {CALLED[heard]}, ma è stata trascritta come se fosse in {CALLED[told]}: alcuni passaggi possono mancare o essere sbagliati. '
                'Correggi la lingua delle lezioni nel corso, poi scegli «Trascrivi di nuovo…» dal menu della lezione, prima di creare gli appunti.')})
    return found
