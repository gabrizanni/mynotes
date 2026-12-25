"""Whoever uses the app in English never reads Italian: every code the engine can give has English words there.

The engine writes its sentences in Italian, each with a stable code. Here the codes are read from its source and
compared with the tables of the app, so a new code without its English words fails.
"""
import ast
from pathlib import Path
import re

import pytest

import mynotes
from mynotes import asr_outcome, capture_links, capture_outcome, notes_outcome, whole_lesson
from mynotes.refusals import CODE, details, record, told

ENGINE = Path(mynotes.__file__).parent
APP = ENGINE.parents[1] / 'desktop' / 'src'
SETUP = ENGINE.parents[1] / 'scripts' / 'setup_runtime.py'
INSTALLER = ENGINE.parents[1] / 'desktop' / 'src-tauri' / 'src' / 'installer.rs'
# Refusals without a sentence of their own in English: the screen says what did not work.
SCREEN_SAYS = {
    'REFUSED': 'any error without a code',
    'NEEDS_REVIEW': 'an answer that did not pass a check: `told` changes it into the code of the agent',
    'CODEX_LAUNCH_DENIED': 'the same', 'ENGINE_START': 'ENGINE_FAILED for the student', 'ENGINE_ERROR': 'ENGINE_FAILED for the student',
    'TIMEOUT': 'ENGINE_TIMEOUT for the student',
    'RECOVERY_BINDING_CHANGED': 'a command of the terminal only', 'RECOVERY_IDENTITY_MISMATCH': 'the same',
    'RECOVERY_INTEGRITY_MISMATCH': 'the same', 'RECOVERY_REPORT_CHANGED': 'the same',
}
# Codes that are not remarks about the notes: what the app does with each.
NOT_POINTS = {
    'same_lecture': 'said with the numbers of both lessons (`sameLecture`)',
    'another_lesson': 'the reason of a conflict (`personal_edits_kept`)', 'not_ours': 'the reason of a conflict (`outcome.notOurs`)', 'marks': 'the same (`outcome.marksLost`)',
    'older_word': 'no English words of its own yet: the app says to look closer (`lookCloser`)',
    'word_open': 'the same: on the page of the course there is `courses.files.wordOpen`',
    'renumbered': 'why a lesson is written again (`generate.renumbered`)', 'sources_unknown': 'the same (`generate.rewritten`)',
}
GENERIC = 'the setup page says to try again (`failedGeneric`)'
LOUD = {'batch.py', 'generation_diagnostics.py', 'notes_run.py'}  # Their warnings have codes in capitals too.
SMALL = re.compile(r'[a-z]+(?:_[a-z]+)*')


def trees():
    return {path.name: ast.parse(path.read_text(encoding='utf-8')) for path in sorted(ENGINE.glob('*.py'))}


def text(node):
    return node.value if isinstance(node, ast.Constant) and isinstance(node.value, str) else None


def coded(tree):
    """The `code` of every dictionary written in this source."""
    return {text(value) for node in ast.walk(tree) if isinstance(node, ast.Dict)
            for key, value in zip(node.keys, node.values) if text(key) == 'code'} - {None}


def refusals():
    """`Refusal('CODE', …)`, the sentences that begin with their code, and the errors that the server writes by itself."""
    found = set()
    for name, tree in trees().items():
        if name.startswith('serve'):
            found |= coded(tree)
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and getattr(node.func, 'id', '') == 'Refusal' and node.args:
                found.add(text(node.args[0]))
            elif value := text(node):
                if match := CODE.match(value + 'x'):
                    found.add(match[1])
    told_by = next(node for node in ast.walk(trees()['refusals.py']) if isinstance(node, ast.FunctionDef) and node.name == 'told')
    found |= {value for node in ast.walk(told_by) if (value := text(node)) and re.fullmatch(r'[A-Z]+(?:_[A-Z]+)*', value)}
    return found - {'None', None}


def recordings():
    """Why a recording failed, and how the recovery of its audio ended."""
    told = [value for value in vars(capture_outcome).values() if isinstance(value, tuple) and len(value) == 2 and value[0].isupper()]
    return {row[0] for row in (*capture_outcome.FAILURES, *told)}


def points():
    """The codes of the remarks and warnings: `degrade(error, 'code', …)`, `code='…'`, `{'code': '…', 'reason': …}`."""
    found, loud = {whole_lesson.CODE}, set()
    for name, tree in trees().items():
        for node in ast.walk(tree):
            if name in LOUD and isinstance(node, ast.Dict):
                loud |= {text(value) for key, value in zip(node.keys, node.values) if text(key) == 'code'} - {None}
            if isinstance(node, ast.Call) and getattr(node.func, 'id', '') == 'degrade' and len(node.args) > 1:
                found.add(text(node.args[1]))
            elif isinstance(node, ast.Call) and getattr(node.func, 'id', '') == 'advise':
                found |= {text(keyword.value) for keyword in node.keywords if keyword.arg == 'code'}
            elif isinstance(node, ast.Dict):
                found |= {text(value) for key, value in zip(node.keys, node.values) if text(key) in {'code', 'issue_code'}}
    return {code for code in found if code and SMALL.fullmatch(code)} | loud


def blocks():
    """Why a recording cannot be transcribed yet (`blocking_reasons`), and the causes of a failed transcription."""
    found = {cause for cause, _, _ in asr_outcome.CAUSES}
    for tree in trees().values():
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and getattr(node.func, 'attr', '') == 'append' and 'blocking_reasons' in ast.unparse(node.func):
                found |= {text(value) for argument in node.args if isinstance(argument, ast.Dict)
                          for key, value in zip(argument.keys, argument.values) if text(key) == 'code'}
            elif isinstance(node, ast.Dict):
                found |= {text(value) for key, value in zip(node.keys, node.values) if text(key) == 'cause'}
    return found - {None, 'ASR_RESULT_INVALID'}  # Only its attempt knows why: `cause` says it.


def setup():
    """Why the setup did not start or finish: the codes of its script, and of the app that starts it."""
    tree = ast.parse(SETUP.read_text(encoding='utf-8'))
    causes = {text(node.value) for node in ast.walk(tree) if isinstance(node, ast.Return) and node.value and re.fullmatch('[A-Z_]{4,}', text(node.value) or '')}
    given = {text(keyword.value) for node in ast.walk(tree) if isinstance(node, ast.Call) for keyword in node.keywords if keyword.arg == 'code'}
    return (causes | given | coded(tree) | set(re.findall(r'=> "([A-Z_]+)"', INSTALLER.read_text(encoding='utf-8')))) - {None}


def table(path, name):
    """The keys of one object of the app's words, whatever their values."""
    source = (APP / path).read_text(encoding='utf-8')
    opening = re.search(rf'^( *)(?:export const )?{name}\b[^\n]*\{{\n', source, re.M)
    assert opening, (path, name)
    body = source[opening.end():source.index(f'\n{opening[1]}}}', opening.end())]
    return set(re.findall(rf'^{opening[1]}  (\w+):\s', body, re.M))


@pytest.mark.parametrize('codes, words, elsewhere', [
    (lambda: refusals() | recordings() | set(notes_outcome.CAUSES) | {cause for cause, _, _ in asr_outcome.CAUSES}, ('i18n/engine.en.ts', 'refusalsInEnglish'), SCREEN_SAYS),
    (points, ('i18n/en/lesson.ts', 'points'), NOT_POINTS),
    (blocks, ('i18n/en/activity.ts', 'causes'), {}),
    (lambda: set(capture_links.ERRORS), ('i18n/en/settings.ts', 'problems'), {'INTERNAL_ERROR': 'said by `generic`'}),
    (setup, ('i18n/en/onboarding.ts', 'reasons'), dict.fromkeys(('OTHER', 'INVALID_WORKSPACE', 'SPAWN_FAILED'), GENERIC)),
], ids=['refusals', 'points to check', 'recordings', 'calendars', 'setup'])
def test_every_code_of_the_engine_has_english_words(codes, words, elsewhere):
    codes, known = codes(), table(*words)
    assert len(codes) > 10
    assert not codes - known - set(elsewhere), f'codes without English words in desktop/src/{words[0]}, `{words[1]}`'
    assert not set(elsewhere) & known and set(elsewhere) <= codes, 'an exception that is not needed any more'


def test_the_app_knows_every_reason_a_job_stops_and_a_lesson_is_written_again():
    from mynotes.notes_scope import AGAIN
    stops = (APP / 'features/lesson/generate/model.ts').read_text(encoding='utf-8')
    assert not {code for code in notes_outcome.CAUSES if code != 'stopped' and f'  {code}: {{ kind:' not in stops}
    assert not {code for code in AGAIN if code not in {'text_corrected', 'not_ours', 'unread', 'renumbered'}} - table('i18n/en/lesson.ts', 'rewritten')


def test_a_refusal_carries_its_names_and_lesson_for_the_english_sentence(tmp_path):
    from mynotes.refusals import Refusal
    missing = FileNotFoundError(2, 'No such file', str(tmp_path / 'Lecture 4.m4a'))
    assert record(missing)['names'] == ['Lecture 4.m4a'] and told(missing)[0] == 'FILE_GONE'
    assert record(Refusal('LESSON_REMOVED', 'La lezione 7 è stata tolta dal corso.'))['lesson'] == 7
    assert details('Riprova.') == {}


def test_the_warnings_about_a_file_have_its_name_in_english():
    """`names` and `why` of `notes_sources`: a sentence for each, as in Italian."""
    named, rows = table('i18n/en/lesson.ts', 'pointsNamed'), set()
    for node in ast.walk(trees()['notes_sources.py']):
        if isinstance(node, ast.Dict) and 'names' in (keys := {text(key): text(value) for key, value in zip(node.keys, node.values)}) and keys.get('code'):
            rows.add((keys['code'], keys.get('why')))
    assert {code for code, _ in rows} == {'file_missing', 'file_unreadable', 'part_left_out'}
    # A damaged file has the sentence of the code alone.
    assert not {f'{code}_{why}' if why not in {None, 'damaged'} else code for code, why in rows} ^ named


def test_the_app_still_knows_why_an_audio_file_was_refused():
    """The import screen recognises those refusals by their words (`REFUSALS` in library/model.ts): they have no code."""
    source = (APP / 'features/library/model.ts').read_text(encoding='utf-8')
    known = dict(re.findall(r'^  (\w+): "([^"]+)",$', source[source.index('const REFUSALS'):source.index('} as const')], re.M))
    known['damaged'] = re.search(r'DAMAGED = "([^"]+)"', source)[1]
    said = [part.value for name in ('audio_sources.py', 'asr_outcome.py', 'ingestion.py') for part in ast.walk(trees()[name]) if text(part)]
    assert len(known) == 9 and not {name for name, words in known.items() if not any(words in sentence for sentence in said)}
