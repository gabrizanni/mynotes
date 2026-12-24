"""A lecture transcribed in the language it was not held in.

The recognizer writes the language it is told. An English lecture of a course saved as Italian came back one third in
invented Italian, and the notes lost those minutes. Said before paying, and never a block: only the student knows.
"""
from __future__ import annotations

import re

# Short words that no other language here has.
COMMON = {
    'en': 'the of and is that you we this are was have with what they from'.split(),
    'it': 'il di che non sono questo questa della gli anche più perché quindi nel allora'.split(),
    'fr': 'les des est vous nous dans pour avec ça qui sur donc mais cette être'.split(),
    'es': 'el los las pero está esto muy porque cuando también entonces hay para como más'.split(),
    'de': 'der die das und ist nicht ein eine wir sie mit für auf auch dass'.split()}
CALLED = {'en': 'inglese', 'it': 'italiano', 'fr': 'francese', 'es': 'spagnolo', 'de': 'tedesco'}
FEWEST, TIMES = 100, 3  # Of those words, and how many more than in the language it was transcribed in: that lecture had 4 times as many.


def warnings(packs):
    """One row for each lesson that MyNotes transcribed in a language, while most of its words are of another."""
    found = []
    for lecture, pack in packs.items():
        told = str((pack.get('transcription') or {}).get('language') or '')[:2].casefold()
        if told not in COMMON:  # A text the student brought: nobody chose a language for it.
            continue
        words = re.findall(r"[^\W\d_]+", ' '.join(str(row.get('text') or '') for row in pack['evidence'] if row['id'].startswith('T')).casefold())
        count = {language: sum(word in common for word in words) for language, common in ((name, set(list_)) for name, list_ in COMMON.items())}
        heard = max(count, key=count.get)
        if heard != told and count[heard] >= max(FEWEST, TIMES * count[told]):
            found.append({'lecture_id': lecture, 'code': 'other_language', 'reason': (
                f'La lezione è quasi tutta in {CALLED[heard]}, ma è stata trascritta come se fosse in {CALLED[told]}: alcuni passaggi possono mancare o essere sbagliati. '
                'Correggi la lingua delle lezioni nel corso e trascrivi di nuovo l’audio prima di creare gli appunti.')})
    return found
