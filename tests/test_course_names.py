"""A file goes to a course by itself only when its name says it without a doubt: a wrong course is much worse than none."""
import json
import os
from pathlib import Path
import shutil
import time

import pytest

from mynotes import recording_library, transcription_queue as queue
from mynotes.course_names import read
from mynotes.ingestion import recording_name_association
from mynotes.lesson_registry import load, save as save_lessons, snapshot
from test_linked_recordings import folders, link, make_audio  # noqa: F401


def courses(*rows):
    return {'courses': [{'code': code, 'name': name, 'aliases': aliases} for code, name, *aliases in rows]}


STUDENT = courses(
    ('STATISTICA', 'Statistica'), ('STATISTICAAV', 'Statistica avanzata'), ('ECONOMIA', 'Economia'), ('ECONOMIAAZIE', 'Economia aziendale'),
    ('NETWORKSYSTE', 'Network systems design'), ('ARTE', 'Storia dell’arte'), ('IMPRESE', 'Economia e gestione delle imprese'),
    ('ANALISIII', 'Analisi II'), ('30001', 'Diritto privato'), ('QUALITA', 'Gestione della qualità'), ('AI', 'Responsible AI'),
    ('MKT', 'Marketing'), ('PSICOLOGIA', 'Psicologia'), ('GEN9', 'Predictive models'), ('LAB', 'Lab'))
NOBODY = (None, None)


@pytest.mark.parametrize('name,expected', [
    # The course after, before and between; days and hours are never a lesson.
    ('Lezione 10 statistica', ('STATISTICA', 10)), ('Statistica 10', ('STATISTICA', 10)), ('statistica_L07', ('STATISTICA', 7)),
    ('2026-10-05 Statistica', ('STATISTICA', None)), ('20261005_101502 Statistica', ('STATISTICA', None)),
    ('05.10.2026 Statistica lezione 3', ('STATISTICA', 3)), ('5 ottobre statistica', ('STATISTICA', None)),
    ('Statistica del 5 ottobre 2026', ('STATISTICA', None)), ('Oct 5 at 10-30 AM Marketing', ('MKT', None)),
    ('Zoom statistica 5 ottobre ore 10.30', ('STATISTICA', None)), ('Statistica 10.30', ('STATISTICA', None)),
    ('Lezione del 3 marzo marketing', ('MKT', None)), ('Lezione 3-4 statistica', ('STATISTICA', None)),
    ('Lezione 3 statistica parte 2', ('STATISTICA', 3)), ('Statistica 3 (2)', ('STATISTICA', 3)), ('03 - Marketing', ('MKT', None)),
    ('Statistica lezione 3 regressione lineare', ('STATISTICA', 3)), ('Lezione 3 - Statistica - Regressione', ('STATISTICA', 3)),
    ('Registrazione 12 Statistica', ('STATISTICA', None)), ('Statistica 3 esercizi', ('STATISTICA', None)),
    # Accents, capitals, dashes and underscores.
    ('Lezione 4 GESTIONE DELLA QUALITA', ('QUALITA', 4)), ('gestione-della-qualita\u0300_4', ('QUALITA', 4)),
    ("lezione_5_storia_dell'arte", ('ARTE', 5)), ('Storia dell arte 05-10-2026', ('ARTE', None)),
    # Similar courses: the longest name, when all of it is there.
    ('Lezione 3 Economia aziendale', ('ECONOMIAAZIE', 3)), ('economia-aziendale_4', ('ECONOMIAAZIE', 4)), ('Lezione 3 economia', ('ECONOMIA', 3)),
    ('STATISTICA AVANZATA L3', ('STATISTICAAV', 3)), ('Lezione 3 analisi II', ('ANALISIII', 3)),
    # Codes, short names and initials.
    ('NSD 11', ('NETWORKSYSTE', 11)), ('nsd_L04', ('NETWORKSYSTE', 4)), ('Lezione 4 NSD', ('NETWORKSYSTE', 4)), ('EGI 3', ('IMPRESE', 3)),
    ('EEGDI lezione 2', ('IMPRESE', 2)), ('MKT 07', ('MKT', 7)), ('Lezione 3 MKT segmentazione', ('MKT', 3)), ('PSICO L07', ('PSICOLOGIA', 7)),
    ('GEN9 12', ('GEN9', 12)), ('AI 3', ('AI', 3)), ('30001 L3', ('30001', 3)),
    # Other languages.
    ('Lecture 7 - Marketing', ('MKT', 7)), ('Clase 4 marketing', ('MKT', 4)), ('Leçon 3 marketing', ('MKT', 3)), ('Vorlesung 3 Statistica', ('STATISTICA', 3)),
    # What phones and recorders write.
    *((name, NOBODY) for name in ('Nuova registrazione', 'Nuova registrazione 12', 'New Recording 4', 'Registrazione 3 (2)', 'Voce 001', 'Voice 003',
                                  'Recording_20261005_101502', 'AUD-20261005-WA0003', 'PTT-20261005-WA0001', 'REC001', 'Via Roma 25', 'DS_0032',
                                  '250105_001', 'GMT20261005-081530_Recording', '2026-10-05 10-30', 'Lezione 3', '04', 'Audio 7')),
    # Another course, two courses, or a word anybody uses.
    *((name, NOBODY) for name in ("Storia dell'arte moderna 3", 'Economia e società 3', 'Introduzione alla statistica 3', 'Statistica medica 3',
                                  'Lezione 2 statistica ed economia', 'Economia politica 3', 'ECONOMIA POLITICA 3', 'Economia_politica_3', 'Lezione 3 storia', 'Lezione 3 analisi',
                                  'Analisi III 3', 'STAT L07', 'Lezione 3 AI', 'Lezione 3 30001', 'Lab 3', 'Prova 3', 'Esercitazione 3 statistica',
                                  'Biostatistica 3', 'Statisticamente 3', 'Lezione 10 statistica 2', 'Mark lezione 3', 'Psico 3', 'Network systems 3',
                                  'Lezione 3 statistica regressione', 'Regressione - Statistica 5')),
])
def test_only_a_name_without_doubts_gives_the_course(name, expected):
    assert recording_name_association(Path(name + '.m4a'), STUDENT) == expected


@pytest.mark.parametrize('name,known,expected', [
    ('STAT L07', courses(('STATISTICA', 'Statistica'), ('STORIA', 'Storia')), ('STATISTICA', 7)),
    ('Stat L07', courses(('STATISTICA', 'Statistica')), NOBODY),
    ('ECON L07', courses(('ECONOMIAAZIE', 'Economia aziendale')), NOBODY),
    ('Lezione 4 Network systems', courses(('NETWORKSYS', 'Network systems')), ('NETWORKSYS', 4)),
    ('Registrazione Network systems 3', courses(('NETWORKSYS', 'Network systems')), ('NETWORKSYS', 3)),
    ('NSD 3', courses(('A1', 'Network systems design'), ('B1', 'Nuclear structure and decay')), NOBODY),
    ('NSD 3', courses(('A1', 'Network systems design'), ('NSD', 'Neuroscienze di base')), ('NSD', 3)),
    ('Per 3', courses(('A1', 'Politica economica regionale')), NOBODY), ('Set 3', courses(('A1', 'Storia economica dei trasporti')), NOBODY),
    ('Lezione 3 analisi 2', courses(('ANALISI', 'Analisi')), NOBODY),
    ('Registrazione statistica 2', courses(('S', 'Statistica'), ('S2', 'Statistica 2')), NOBODY),
    ('Lezione 5 statistica 2', courses(('S', 'Statistica'), ('S2', 'Statistica 2')), ('S2', 5)),
    ('Lezione 3 Storia', courses(('A1', 'Storia'), ('B1', 'Storia')), NOBODY),
])
def test_it_depends_on_the_other_courses(name, known, expected):
    assert recording_name_association(Path(name + '.m4a'), known) == expected


@pytest.mark.parametrize('name,course,lesson', [
    ('Registrazione Network systems 3', 'NETWORKSYSTE', 3), ('Lezione 3 statistica regressione', 'STATISTICA', 3), ('Psico 3', 'PSICOLOGIA', 3),
    ('Prof. Rossi Statistica 5', 'STATISTICA', 5), ('Lab 3', 'LAB', 3), ('03 - Marketing', 'MKT', 3), ('NSD 11', 'NETWORKSYSTE', 11),
    ("Storia dell'arte moderna 3", 'ARTE', 3), ('Economia e società 3', None, 3), ('Lezione 2 statistica ed economia', None, 2),
    # The course is chosen by the student: the only short number is the lesson, unless it is a day, an hour, a counter or a street.
    ('scorte 4', None, 4), ('04', None, 4), ('Analisi II', 'ANALISIII', None), ('GEN9', 'GEN9', None),
    *((name, None, None) for name in ('2026-10-12', 'Registrazione 3 (2)', '14.30', 'Registrazione 12', 'Voce 003', 'Via Roma 3', 'Lezione 3-4', 'Lezione 4 marzo',
                                      'Lezione 04-03-2026', 'Lezione 0', 'Lezione 1234', 'scorte 4 parte 2')),
])
def test_what_is_likely_is_proposed(name, course, lesson):
    said = read(name, STUDENT)
    assert (said.course, said.maybe) == (course, lesson)


def names_in(ws, audio):
    return {Path(row['path']).relative_to(audio).as_posix(): (row['course_code'], row['lecture_id']) for row in queue.library(ws)}


MIXED = ('HIST 1', 'Lezione 2', 'appunti 3', 'Nuova registrazione 4', 'Lezione 5 economia', 'Economia/lez 6')


def test_a_folder_is_all_of_a_course_only_when_the_student_says_so(folders):  # noqa: F811
    ws, audio = folders
    for name in MIXED:
        make_audio(audio / f'{name}.wav')
    assert link(ws, 'HIST', audio, dry_run=True)['recordings_found'] == {'folder': str(audio), 'total': 6, 'by_course': {'ECON': 2, 'HIST': 1}, 'unknown': 3}
    preview = link(ws, 'HIST', audio, dry_run=True, recordings_of='course')['recordings_found']
    assert preview == {'folder': str(audio), 'total': 6, 'by_course': {'ECON': 2, 'HIST': 4}, 'unknown': 0, 'whole': True}
    assert link(ws, 'HIST', audio, recordings_of='course')['recordings_found'] == preview
    expected = {'HIST 1.wav': ('HIST', 'HIST-L01'), 'Lezione 2.wav': ('HIST', 'HIST-L02'), 'appunti 3.wav': ('HIST', None),
                'Nuova registrazione 4.wav': ('HIST', None), 'Lezione 5 economia.wav': ('ECON', 'ECON-L05'), 'Economia/lez 6.wav': ('ECON', 'ECON-L06')}
    assert names_in(ws, audio) == expected
    recording_library.sync(ws)
    make_audio(audio / 'lezione 7.wav')  # And the ones that arrive later.
    expected['lezione 7.wav'] = ('HIST', 'HIST-L07')
    assert names_in(ws, audio) == expected
    # The same folder again, without a word about it.
    assert link(ws, 'HIST', audio)['recordings_found']['whole']
    # Another course uses it now: what was there stays, and a new file is asked about.
    recording_library.sync(ws)
    assert link(ws, 'ECON', audio, recordings_of='course')['recordings_found'] == {
        'folder': str(audio), 'total': 7, 'by_course': {'ECON': 2, 'HIST': 5}, 'unknown': 0, 'shared': True}
    make_audio(audio / 'lezione 8.wav')
    assert names_in(ws, audio) == {**expected, 'lezione 8.wav': (None, None)}


def test_a_folder_declared_by_mistake_goes_back_to_the_names(folders):  # noqa: F811
    ws, audio = folders
    make_audio(audio / 'Lezione 2.wav'); make_audio(audio / 'HIST 1.wav')
    link(ws, 'HIST', audio, recordings_of='course')
    recording_library.sync(ws)
    link(ws, 'HIST', audio, recordings_of='names')
    assert names_in(ws, audio) == {'Lezione 2.wav': (None, None), 'HIST 1.wav': ('HIST', 'HIST-L01')}


def test_the_declaration_reaches_what_the_library_already_had_and_no_choice_of_the_student(folders):  # noqa: F811
    from mynotes.capture_associations import assign_recordings
    ws, audio = folders
    for name in ('Lezione 1', 'Lezione 2', 'Lezione 2 bis', 'Lezione 3 economia', 'scelta'):
        make_audio(audio / f'{name}.wav')
    link(ws, 'HIST', audio)
    recording_library.sync(ws)
    chosen = next(row for row in queue.library(ws) if row['title'] == 'scelta')
    assign_recordings(ws, [{'recordingID': chosen['id'], 'courseCode': 'ECON', 'lessonNumber': 9}])
    save_lessons(ws, snapshot(ws))
    link(ws, 'HIST', audio, recordings_of='course')
    names = names_in(ws, audio)
    assert names.pop('scelta.wav') == ('ECON', 'ECON-L09') and names['Lezione 1.wav'] == ('HIST', 'HIST-L01')
    assert names.pop('Lezione 3 economia.wav') == ('ECON', 'ECON-L03')
    assert sorted(names.values(), key=str) == [('HIST', 'HIST-L01'), ('HIST', 'HIST-L02'), ('HIST', None)]  # Two files say 2: the student chooses.
    assert all(row['course'] for row in load(ws)['lessons'].values())


def test_a_recording_already_in_its_course_does_not_move(folders):  # noqa: F811
    """Before this rule «Storia_moderna 4» was of Storia: where it is already, it stays."""
    ws, audio = folders
    path = make_audio(audio / 'Storia_moderna 4.wav')
    link(ws, 'HIST', audio)
    item, = queue.library(ws)
    assert item['course_code'] is None
    recording_library.save(ws, {**item, 'course_code': 'HIST', 'association_source': 'filename'})
    assert names_in(ws, audio) == {'Storia_moderna 4.wav': ('HIST', None)}
    path.rename(audio / 'Economia 4.wav')  # Its new name counts, as always.
    assert names_in(ws, audio) == {'Economia 4.wav': ('ECON', 'ECON-L04')}


def test_thousands_of_names_are_read_at_once(folders):  # noqa: F811
    start = time.monotonic()
    for n in range(5000):
        recording_name_association(Path(f'2026-10-05 Lezione {n % 90} gestione della qualità, scorte e reti {n}.m4a'), STUDENT)
    assert time.monotonic() - start < 2
    ws, audio = folders
    exemplar = make_audio(audio / 'Lezione 0 storia.wav')
    for n in range(1, 2000):
        shutil.copy2(exemplar, audio / f'Lezione {n % 90} storia {n}.wav')
    start = time.monotonic()
    assert link(ws, 'HIST', audio, dry_run=True, recordings_of='course')['recordings_found']['total'] == 2000
    assert time.monotonic() - start < 5


def test_the_app_asks_the_engine_what_a_name_says(folders):  # noqa: F811
    from serve_helpers import Client
    ws, _ = folders
    client = Client(ws.root, os.environ.copy())
    try:
        said = client.call('library.readNames', {'names': ['Lezione 3 economia.m4a', 'Prof. Bianchi storia 4.txt', '2026-10-12.m4a']})['data']
    finally:
        client.close()
    assert said['names'] == [{'name': 'Lezione 3 economia.m4a', 'course': 'ECON', 'lesson': 3, 'sure': True},
                             {'name': 'Prof. Bianchi storia 4.txt', 'course': 'HIST', 'lesson': 4, 'sure': False},
                             {'name': '2026-10-12.m4a', 'course': None, 'lesson': None, 'sure': False}]
    assert json.dumps(said)
