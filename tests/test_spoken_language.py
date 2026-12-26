"""A lecture transcribed in the language it was not held in is said before the notes are paid. Only synthetic words."""
import json

import pytest

from mynotes.notes_run import run_notes
from mynotes.spoken_language import warnings
from test_autonomous_organization import prepared

ENGLISH = 'You have to know that this is what the demand of the market was, and we have to plan with it. '
ITALIAN = 'Il costo di questa scelta non è solo quello che si paga, perché anche il tempo della consegna conta di più. '


def pack(text, language='it'):
    return {'transcription': {'language': language}, 'evidence': [{'id': 'T001', 'text': text}, {'id': 'S001', 'content': ENGLISH * 50}]}


@pytest.mark.parametrize('text,language,said', [
    (ENGLISH * 40 + ITALIAN * 5, 'it', 'quasi tutta in inglese'), (ITALIAN * 40, 'en', 'quasi tutta in italiano'),
    (ENGLISH * 40, 'en', None), (ITALIAN * 40 + ENGLISH * 10, 'it', None),
    (ENGLISH * 20 + ITALIAN * 20, 'it', None),  # Two languages in one lesson: nothing certain to say.
    (ENGLISH, 'it', None),  # Too short to tell.
    (ENGLISH * 40, '', None), (ENGLISH * 40, 'pt', None)])
def test_only_a_lecture_clearly_in_another_language_is_reported(text, language, said):
    rows = warnings({'OPS-L01': pack(text, language)})
    assert [row['code'] for row in rows] == (['other_language'] if said else [])
    assert not said or said in rows[0]['reason']


def test_it_is_said_by_the_plan_and_stops_nothing(tmp_path):
    workspace = prepared(tmp_path)
    path = workspace.runs_dir / 'OPS-L01/source_pack.json'
    saved = json.loads(path.read_text())
    saved['transcription'] = {**(saved.get('transcription') or {}), 'language': 'it'}
    next(row for row in saved['evidence'] if row['id'] == 'T001')['text'] = ENGLISH * 40
    path.write_text(json.dumps(saved))
    plan = run_notes(workspace, 'OPS', [1], provider='codex', plan_only=True)
    assert plan['status'] == 'PLANNED' and [row['code'] for row in plan['warnings']] == ['other_language']
