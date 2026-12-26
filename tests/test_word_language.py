"""What MyNotes itself writes in a Word is in the language of the notes: titles, captions and comments."""
import ast
from pathlib import Path

from docx import Document
import pytest

import mynotes
from mynotes.publication import _append_block, _new_document
from mynotes.refusals import for_students
from mynotes.whole_lesson import missing
from mynotes.word_language import COMMENTS, FORMER, LABELS, OTHERS, PARTS, comment_in, language_of, supplement

ENGINE = Path(mynotes.__file__).parent
# The modules whose remarks go beside a passage of the Word. The others only fill the list of the app.
WRITERS = ('batch', 'note_assembly', 'note_repair', 'publication', 'review_points', 'simple_notes', 'workflow')
IN_THE_LIST_ONLY = {'layout_not_checked', 'layout_margin', 'layout_empty_page'}  # Known when the Word is already made.


def samples(node, names):
    """The sentences an expression can be, with a word in place of what is not known yet."""
    if isinstance(node, ast.Constant):
        return [node.value] if isinstance(node.value, str) else []
    if isinstance(node, ast.JoinedStr):
        return [''.join(part.value if isinstance(part, ast.Constant) else '7' for part in node.values)]
    if isinstance(node, ast.IfExp):
        return samples(node.body, names) + samples(node.orelse, names)
    if isinstance(node, ast.BoolOp):
        return [text for value in node.values for text in samples(value, names)]
    if isinstance(node, ast.Call) and getattr(node.func, 'id', '') == '_aside':
        return [text + 'Topic' for text in samples(node.args[0], names)]
    return names.get(getattr(node, 'id', None), [])


def remarks():
    """Every sentence the engine can write in a comment, read from its code."""
    trees = {name: ast.parse((ENGINE / f'{name}.py').read_text()) for name in WRITERS}
    names = {}
    for tree in trees.values():
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name) and (found := samples(node.value, {})):
                names.setdefault(node.targets[0].id, []).extend(found)
    for tree in trees.values():
        for node in ast.walk(tree):
            if isinstance(node, ast.Dict):
                keys = {getattr(key, 'value', None): value for key, value in zip(node.keys, node.values)}
                reason = keys.get('reason') if 'issue_code' in keys else None
            elif isinstance(node, ast.Call) and getattr(node.func, 'id', '') in {'degrade', 'advise'}:
                given = {keyword.arg: keyword.value for keyword in node.keywords}
                reason = given.get('reason') or (node.args[2] if node.func.id == 'degrade' and len(node.args) > 2 else None)
                if node.func.id == 'degrade' and len(node.args) > 1 and getattr(node.args[1], 'value', None) in IN_THE_LIST_ONLY:
                    continue
            else:
                continue
            # Its Italian ones: what is in English explains the job to who develops MyNotes.
            yield from filter(for_students, samples(reason, names) if reason is not None else ())


def test_every_remark_of_the_engine_has_words_in_each_language():
    said = set(remarks())
    assert len(said) > 25
    for sentence in said:
        for language in OTHERS:
            assert comment_in(language, sentence) != sentence, (language, sentence)
        assert comment_in('it', sentence) == sentence
    source = ''.join((ENGINE / f'{name}.py').read_text() for name in WRITERS)
    unsaid = {start for sentence in COMMENTS if not any(text.startswith(start := sentence.split('{}')[0]) for text in said) and start not in source}
    assert not unsaid, 'sentences nobody writes any more'


def test_two_remarks_about_one_answer_are_both_told():
    called, other = 'La risposta chiamava questa lezione «Intro»: controlla che il testo sia quello giusto.', 'La risposta conteneva anche testo per «L09», non richiesto: non è stato inserito.'
    assert comment_in('en', f'{called} {other}') == ('The answer called this lecture “Intro”: check that the text is the right one. '
                                                    'The answer also had text for «L09», which nobody asked for: it was left out.')


def test_the_tables_are_complete_and_keep_the_details():
    assert all(set(words) == set(LABELS['en']) for words in LABELS.values())
    for sentence, words in COMMENTS.items():
        assert len(words) == len(OTHERS) and all(text.count('{}') == sentence.count('{}') for text in words), sentence
    assert all(len(words) == len(OTHERS) for _, words in PARTS)
    assert set(FORMER.values()) <= set(COMMENTS)
    assert comment_in('en', 'Slide senza una spiegazione collegata negli appunti (2): deck.pdf 3–4.') == (
        'Slides with no explanation linked to them in the notes (2): deck.pdf 3–4.')
    assert comment_in('fr', 'A sentence that a model wrote.') == 'A sentence that a model wrote.'


@pytest.mark.parametrize('name, language', [('fr-CH', 'fr'), ('French', 'fr'), ('español', 'es'), ('Spanish', 'es'), ('Deutsch', 'de'), ('German', 'de'),
                                            ('Italiano', 'it'), ('English', 'en'), ('pt', 'en'), ('', 'en')])
def test_a_language_is_recognized_however_it_is_written(name, language):
    assert language_of(name) == language


def test_half_a_lesson_is_told_with_its_section_and_minutes():
    turns = [{'id': f'T{number:03}', 'text': 'x', 'end_seconds': number * 600.0} for number in range(1, 7)]
    topics = ['Demand and supply', 'Costs', 'Prices', 'Markets']
    blocks = [{'kind': 'overview', 'items': topics}, {'kind': 'heading', 'level': 3, 'text': topics[0]},
              {'kind': 'paragraph', 'text': 'Words.', 'evidence_ids': ['T001']}]
    italian = missing({'blocks': blocks}, turns, 'OPS-L01', {})
    assert comment_in('en', italian) == ('These notes are incomplete: they reach minute 10 of 60; they stop at the section “Demand and supply”; '
                                         'nothing is written about “Costs”, “Prices”, “Markets”; the review questions are missing; the recap is missing.')
    for language in OTHERS:
        told = comment_in(language, italian)
        assert 'Demand and supply' in told and 'Markets' in told and '60' in told and 'mancano' not in told and 'riepilogo' not in told


@pytest.mark.parametrize('language, spelling', [('it', 'it-IT'), ('en', 'en-US'), ('fr', 'fr-FR')])
def test_word_checks_the_spelling_in_the_language_of_the_notes(language, spelling):
    from docx.oxml.ns import qn
    styles = _new_document({'languages': {'lesson': 'en', 'notes': language}}, {}).styles.element
    assert {node.get(qn('w:val')) for node in styles.iter(qn('w:lang'))} == {spelling}


def test_a_remark_under_the_former_title_of_the_questions_stays_when_the_lesson_is_written_again(monkeypatch):
    """It said "Answers to my questions" over questions the student never asked. A Word that has it is not touched until
    the lesson is written again, and then a remark of the student under it stays there."""
    from docx.oxml.ns import qn
    from mynotes.course_update import merge_section

    def lesson():
        document = _new_document({}, {})
        _append_block(document, {'lecture_id': 'OPS-L03', 'title': 'Stock', 'blocks': [
            {'kind': 'paragraph', 'text': 'Text.'}, {'kind': 'qa', 'question': 'Why?', 'answer': 'Because.'}]}, {'visuals': []}, language='it')
        return document
    body = lambda document: [node for node in document._body._element if node.tag != qn('w:sectPr')]  # noqa: E731
    with monkeypatch.context() as before:
        before.setitem(LABELS['it'], 'questions', 'Risposte alle mie domande')
        base, current = lesson(), lesson()
    next(p for p in current.paragraphs if p.text == 'Why?').insert_paragraph_before('MY REMARK')
    written = lesson()
    nodes, _ = merge_section(body(base), body(current), body(written), base, current, written)
    texts = [''.join(text.text or '' for text in node.iter(qn('w:t'))) for node in nodes]
    assert texts[-5:-1] == ['Domande di ripasso', 'MY REMARK', 'Why?', 'Because.']


@pytest.mark.parametrize('language, title, overview, questions, recap, comment', [
    ('en', 'Lecture 3: Stock', 'Lecture overview', 'Review questions', 'Recap', 'A total in this table'),
    ('it', 'Lezione 3: Stock', 'Argomenti della lezione', 'Domande di ripasso', 'Riepilogo', 'In questa tabella un totale'),
    ('fr', 'Cours 3 : Stock', 'Plan du cours', 'Questions de révision', 'Résumé', 'Un total de ce tableau'),
    ('es', 'Clase 3: Stock', 'Temas de la clase', 'Preguntas de repaso', 'Resumen', 'Un total de esta tabla'),
    ('de', 'Vorlesung 3: Stock', 'Themen der Vorlesung', 'Wiederholungsfragen', 'Zusammenfassung', 'Eine Summe in dieser Tabelle'),
])
def test_a_word_is_all_in_the_language_of_its_notes(tmp_path, language, title, overview, questions, recap, comment):
    blocks = [{'kind': 'overview', 'items': ['One'], 'evidence_ids': []},
              {'kind': 'table', 'rows': [['A', 'B'], ['1', '2']], 'evidence_ids': [], 'review_comments': ['In questa tabella un totale non torna: ricontrolla i numeri.']},
              {'kind': 'qa', 'question': 'Q?', 'answer': 'A.', 'evidence_ids': []}, {'kind': 'recap', 'text': 'End.', 'evidence_ids': []}]
    document = _new_document({}, {})
    _append_block(document, {'lecture_id': 'OPS-L03', 'title': 'Stock', 'blocks': blocks}, {'visuals': []}, language=language, recap_language='same_as_notes')
    document.save(tmp_path / 'notes.docx')
    saved = Document(tmp_path / 'notes.docx')
    titles = [paragraph.text for paragraph in saved.paragraphs if paragraph.style.name.startswith('Heading')]
    assert titles == [title, overview, questions, recap]
    assert [note.text for note in saved.comments][0].startswith(comment)
    assert supplement(language).rstrip(' :') == LABELS[language]['supplement']
