"""Nothing MyNotes says to a student is in English, in jargon or the text of a crash.

`refusals.said` stands between the engine and the student: an error in English is for the log. Here the source is read
to check what each sentence would become, and the mistakes a student really makes must have a sentence of their own.
"""
import ast
import re
import subprocess
from pathlib import Path

import pytest

import mynotes
from mynotes import refusals
from mynotes.refusals import UNEXPECTED, Refusal, for_students, said
from mynotes.serve_methods import METHODS
from student_helpers import Student, plain

SOURCE = Path(mynotes.__file__).parent
SHORT = {'Lezione aggiornata.', 'Numerazione aggiornata.', 'Numerazione verificata.', 'Registrazione aggiornata.', 'Rinomina completata.', 'Tutto pronto.'}
# Words of the program: a student does not know them, whatever the language of the sentence.
JARGON = re.compile(r'\b(?:ASR|JSON|hash|manifest|batch|workspace|provider|queue|setup|worker|token|checkpoint|null|payload|id|ID|CLI|preview|SHA|PID|path|'
                    r'snapshot|source pack)\b|\b[A-Z0-9]{2,}-L\d|(?<!\w)--\w|\.(?:json|sqlite3|py)\b|\b[A-Z]{3,}_[A-Z_]+\b')
# Read by who develops MyNotes or by the agent in the chat, never shown.
NOT_SHOWN = {'evidence_refs.py', 'local_recovery.py', 'serve_methods.py'}


def words(node):
    """The literal text of a node; the values put in it are an X, and a lesson is its code."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return ''.join(part.value if isinstance(part, ast.Constant) else 'CORSO-L1' if ast.unparse(part.value) in {'lecture', 'lecture_id'} else 'X' for part in node.values)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        return (words(node.left) or 'X') + (words(node.right) or 'X')
    return None


def sentences():
    """(where, kind, text): `raised` errors, and the values that the apps show (`message`, `action`)."""
    for path in sorted(SOURCE.glob('*.py')):
        for node in ast.walk(ast.parse(path.read_text(encoding='utf-8'))):
            found = []
            if isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call):
                found = [('raised', argument) for argument in node.exc.args]
            elif isinstance(node, ast.Dict):
                found = [('shown', value) for key, value in zip(node.keys, node.values) if isinstance(key, ast.Constant) and key.value in {'message', 'action'}]
            elif isinstance(node, ast.Assign) and ast.unparse(node.targets[0]).endswith('_action'):  # What to do about a missing component.
                found = [('shown', node.value)]
            elif isinstance(node, ast.keyword) and node.arg in {'message', 'action'}:
                found = [('shown', node.value)]
            elif isinstance(node, ast.Call) and getattr(node.func, 'id', '') == 'degrade':  # What to check in a Word that came out.
                found = [('shown', reason) for reason in node.args[2:3]]
            for kind, value in found:
                for option in (value.body, value.orelse) if isinstance(value, ast.IfExp) else (value,):
                    if ' ' in (text := words(option) or '').replace('X: X', ''):
                        yield f'{path.name}:{option.lineno}', kind, text


def test_no_sentence_of_the_engine_reaches_the_student_in_english_or_in_jargon():
    wrong = []
    for where, kind, text in sentences():
        shown = said(RuntimeError(text)) if kind == 'raised' else text
        if kind == 'shown' and where.split(':')[0] in NOT_SHOWN:
            continue
        if JARGON.search(shown) or not (for_students(shown) or shown in SHORT):
            wrong.append(f'{where} {shown}')
    assert not wrong, '\n'.join(wrong)


# Everything these files say when they refuse something is for the student: no English to hide.
STUDENTS_ONLY = ('audio_sources.py', 'capture_courses.py', 'extraction.py', 'ingestion.py', 'lesson_registry.py', 'model_discovery.py',
                 'transcript_library.py', 'transcript_text.py', 'workspace.py')


def test_what_only_a_student_can_get_wrong_is_never_hidden_behind_a_general_sentence():
    hidden = [f'{where} {text}' for where, kind, text in sentences()
              if kind == 'raised' and where.split(':')[0] in STUDENTS_ONLY and not for_students(text)]
    assert not hidden, '\n'.join(hidden)


@pytest.mark.parametrize('error,shown,code', [
    (Refusal('ANY', 'La cartella non c’è.'), 'La cartella non c’è.', 'ANY'),
    (ValueError('ENGINE_MISSING: il motore non c’è.'), 'Il motore non c’è.', 'ENGINE_MISSING'),
    (ValueError('Il corso è cambiato.'), 'Il corso è cambiato.', 'REFUSED'),
    (ValueError('invalid literal for int()'), UNEXPECTED, 'UNEXPECTED'),
    (ValueError('L’audio non si legge: [Errno 5] Input/output error'), UNEXPECTED, 'UNEXPECTED'),
    (ValueError('Non trovo «JSON e 0x30c1»: rimettila in /Volumes/JSON.'), 'Non trovo «JSON e 0x30c1»: rimettila in /Volumes/JSON.', 'REFUSED'),
    (KeyError('lesson'), UNEXPECTED, 'UNEXPECTED'),
    (OSError(5, 'Input/output error', 'x.json'), UNEXPECTED, 'UNEXPECTED'),
    (FileNotFoundError(2, 'No such file', '/a/Slide 3.pdf'), 'Non trovo «Slide 3.pdf»: forse è stato spostato, rinominato o cancellato. '
     'Rimettilo dov’era, oppure sceglilo di nuovo.', 'FILE_GONE'),
], ids=['a refusal', 'a code first', 'without a code', 'of Python', 'half technical', 'a folder with a technical name', 'a key', 'a disk', 'a file of the student'])
def test_an_error_in_words(error, shown, code):
    record = refusals.record(error)
    assert said(error) == record['message'] == shown and record['code'] == code
    assert code != 'UNEXPECTED' or type(error).__name__ in record['detail']


# --- Every method of `mynotes serve` ----------------------------------------------------------------------

@pytest.fixture
def student(tmp_path, monkeypatch):
    started = subprocess.Popen.__init__

    def start(process, command, *args, **kwargs):
        assert 'launchctl' not in str(command), 'the recorder of this Mac is not for the tests'
        started(process, command, *args, **kwargs)

    monkeypatch.setattr(subprocess.Popen, '__init__', start)
    return Student(tmp_path, monkeypatch)


# They reach the network or the programs of this computer: their sentences are read from the source above.
OUTSIDE = {'capture.enable', 'capture.disable', 'capture.connect', 'models.refresh', 'provider.login', 'speech.installModel', 'speech.verify', 'word.installRenderer', 'word.verifyRenderer'}
NOWHERE = '/nessuno/Cartella che non c’è'
WRONG = {'code': 'TOLTO', 'course': 'TOLTO', 'lectureId': 'TOLTO-L09', 'lecture': 'GESTIONEOPER-L09', 'lesson': 9, 'lessons': '9', 'contextLessons': '9', 'language': 'xx',
         'paths': [NOWHERE], 'items': [{'path': NOWHERE}], 'parallel': 9, 'durationMinutes': 0, 'date': '1999-01-01', 'maxBytes': 1, 'quality': 'approfondito', 'budgets': {}, 'imageLimit': -1,
         **dict.fromkeys(('path', 'audio', 'transcript', 'candidate', 'materials', 'recordings', 'notes', 'notesFile', 'handoutFile', 'output'), NOWHERE)}
# No button of an app can ask for this: the general sentence is enough, and the log says the rest.
APP_MISTAKE = re.compile('Supply |Course scope requires|Course settings may include|Selection must map|Unknown style profile field')
RIGHT = {'code': 'GESTIONEOPER', 'course': 'GESTIONEOPER', 'lectureId': 'GESTIONEOPER-L01', 'lessons': '1'}


def wrong(param):
    kinds = {'int': -1, 'bool': True, 'json': {'no': 'no'}, 'file': {'no': 'no'}, 'list': ['no'], 'pairs': {'no': 'no'}, 'subcommand': 'retry'}
    return param.choices[0] if param.choices else kinds['file'] if param.kind == 'file' and param.name != 'budgets' else WRONG.get(param.name, kinds.get(param.kind, 'no'))


def requests(method):
    """The method with nothing that exists, then with one thing at a time that is wrong."""
    needed = [param for param in method.params if param.required or param.name in method.one_of[:1] or param.name == 'lessons']
    everything = {param.name: wrong(param) for param in needed}
    yield everything
    for param in method.params:
        yield {**{name: RIGHT.get(name, value) if type(value) is str else value for name, value in everything.items() if name not in method.one_of or param.name not in method.one_of}, param.name: wrong(param)}


@pytest.mark.parametrize('group', sorted({method.name.split('.')[0] for method in METHODS}))
def test_every_method_says_no_in_plain_words(student, group):
    student.call('library.importTranscript', path=str(student.text('Uno.txt', 'TEXTUNO')), course=student.course(), lesson=1)
    bad = []
    for method in METHODS:
        if method.name.split('.')[0] != group or method.name in OUTSIDE:
            continue
        for params in requests(method):
            reply = student.call(method.name, **params)
            assert not reply.error or reply.detail.get('code') or 'lectureId' in reply.detail or 'recordingId' in reply.detail, (method.name, params, reply)
            if reply.message and (not plain(reply.message) or JARGON.search(reply.message) or
                                  reply.message == UNEXPECTED and not APP_MISTAKE.search(reply.detail['stderr'])):
                bad.append(f'{method.name} {params}\n    {reply.message[:300]}\n    {str(reply.detail.get("detail") or reply.detail.get("stderr"))[-300:]}')
    assert not bad, '\n'.join(bad)


# --- What a student really gets wrong --------------------------------------------------------------------

MISTAKES = {
    # case: (method, parameters, a word of the answer, code)
    'a course without a name': ('course.add', {'name': ' '}, 'nome', 'REFUSED'),
    'a course that was removed: edited': ('course.edit', {'code': 'TOLTO', 'course': {'code': 'TOLTO'}}, 'Non trovo il corso', 'COURSE_NOT_FOUND'),
    'a course that was removed: linked': ('course.link', {'code': 'TOLTO', 'path': '~'}, 'Non trovo il corso', 'COURSE_NOT_FOUND'),
    'a course that was removed: its notes': ('notes.plan', {'course': 'TOLTO', 'lessons': '1'}, 'Non trovo il corso', 'COURSE_NOT_FOUND'),
    'a course that was removed: its preferences': ('memory.show', {'scope': 'course', 'area': 'notes', 'course': 'TOLTO'}, 'Non trovo il corso', 'COURSE_NOT_FOUND'),
    'a course that was removed: undone': ('notes.undo', {'course': 'TOLTO'}, 'Non trovo il corso', 'COURSE_NOT_FOUND'),
    'a course changed elsewhere': ('course.edit', {'code': 'GESTIONEOPER', 'course': {'code': 'GESTIONEOPER'}, 'expectedRevision': 'old'}, 'altra finestra', 'COURSE_CONFLICT'),
    'models changed elsewhere': ('preferences.saveModels', {'models': {'default': {'provider': 'claude', 'model': '', 'effort': ''}, 'overrides': {'chat': None, 'notes': None},
                                 'language': 'it'}, 'expectedRevision': 'old'}, 'altra finestra', 'CONFIGURATION_CONFLICT'),
    'a model with spaces': ('preferences.saveModels', {'models': {'default': {'provider': 'claude', 'model': 'x', 'effort': 'mai'}, 'overrides': {'chat': None, 'notes': None},
                            'language': 'it'}, 'expectedRevision': 'old'}, 'livello di ragionamento', 'REFUSED'),
    'an empty profile': ('profile.save', {'background': ' '}, 'salta questo passaggio', 'REFUSED'),
    'a folder that is not there': ('course.link', {'code': 'GESTIONEOPER', 'path': NOWHERE}, 'Non trovo la cartella', 'REFUSED'),
    'a recordings folder that is not there': ('library.folder', {'path': NOWHERE}, 'artella', 'REFUSED'),
    'an audio that is not there': ('library.importAudio', {'items': [{'path': '/nessuno/a.m4a'}]}, 'non trovato', 'REFUSED'),
    'a text that is not there': ('library.importTranscript', {'path': '/nessuno/a.txt', 'course': 'GESTIONEOPER', 'lesson': 1}, 'a.txt', 'REFUSED'),
    'a recording that was removed': ('library.transcript', {'recordingId': 'no'}, 'non c’è più', None),
    'a lesson without a text': ('library.transcript', {'lectureId': 'GESTIONEOPER-L09'}, 'non ha ancora una trascrizione', None),
    'nothing to undo': ('notes.undo', {'course': 'GESTIONEOPER'}, 'Non c’è un aggiornamento da annullare', 'NOTHING_TO_UNDO'),
    'a copy that is not there': ('notes.restore', {'backupId': 'no'}, 'copia', 'BACKUP_GONE'),
    'a calendar that was removed': ('capture.unsubscribe', {'source': 'no'}, 'calendario non è più collegato', 'REFUSED'),
    'a lesson of the calendar that was removed': ('capture.editLesson', {'event': 'no', 'patch': {'title': 'Nuovo'}}, 'non c’è più nel calendario', 'REFUSED'),
    'more recordings at once than allowed': ('queue.configure', {'parallel': 9}, 'da 1 a 4', 'REFUSED'),
}


@pytest.mark.parametrize('method,params,says,code', MISTAKES.values(), ids=MISTAKES)
def test_a_mistake_has_its_own_sentence(student, method, params, says, code):
    student.course()
    reply = student.call(method, **params)
    assert reply.error and plain(reply.error) and says in reply.error and reply.error != UNEXPECTED, reply.error
    assert reply.detail.get('code') == code and not JARGON.search(reply.error.replace('a.txt', '')), reply.detail


def test_a_folder_that_cannot_be_read_is_named_itself(tmp_path):
    """Its permissions are the ones to change, not those of the folder that holds it. Without the rest of the path."""
    folder = tmp_path / 'Statistica' / 'Registrazioni'
    folder.mkdir(parents=True)
    shown = Path('Statistica/Registrazioni')
    assert f'«{shown}»' in said(PermissionError(13, 'Permission denied', str(folder)))
    assert f'«{shown}»' in said(PermissionError(13, 'Permission denied', str(folder / 'lezione.wav')))
