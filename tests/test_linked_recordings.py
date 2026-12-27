"""Existing recordings stay in place when a course connects to their folder."""
import os
from pathlib import Path
import shutil
import sys
import time
import uuid

import av
import pytest

from mynotes import audio_sources, capture, recording_library, transcription_queue as queue
from mynotes.configuration import ConfigurationError, course_template
from mynotes.course_links import link_course_folder
from mynotes.ingestion import discover_recordings
from mynotes.serve_watch import Watcher
from mynotes.utils import atomic_json_write
from mynotes.workspace import Workspace
from test_audio_types import READY
from test_path_links import _create_alias


@pytest.fixture
def folders(tmp_path):
    ws = Workspace.from_value(tmp_path / 'workspace')
    ws.initialize()
    config = ws.configuration_store().load()
    for code, name in [('HIST', 'Storia'), ('ECON', 'Economia')]:
        course = course_template()
        course.update(code=code, name=name)
        config['courses'].append(course)
        (tmp_path / code).mkdir()
    ws.configuration_store().save(config)
    audio = tmp_path / 'Audio'
    audio.mkdir()
    return ws, audio


def make_audio(path, *, seconds=0.2):
    path.parent.mkdir(parents=True, exist_ok=True)
    codec = {'.mp3': 'libmp3lame', '.m4a': 'aac'}.get(path.suffix, 'pcm_s16le')
    if READY and codec == 'libmp3lame':
        shutil.copyfile(Path(READY) / 'tone.mp3', path)
        os.utime(path, (1_700_000_000, 1_700_000_000))
        return path
    with av.open(str(path), 'w') as container:
        stream = container.add_stream(codec, rate=16000)
        frame = av.AudioFrame(format='s16', layout='mono', samples=int(16000 * seconds))
        frame.sample_rate = 16000
        frame.planes[0].update(bytes(frame.planes[0].buffer_size))
        for packet in stream.encode(frame) + stream.encode(None):
            container.mux(packet)
    os.utime(path, (1_700_000_000, 1_700_000_000))
    return path


def link(ws, code, audio, **kwargs):
    return link_course_folder(ws, code, ws.root.parent / code, recordings=audio, **kwargs)


def test_mixed_folder_summary_matches_library(folders, monkeypatch):
    ws, audio = folders
    for name in ('Storia 3.m4a', 'ECON lezione 2.mp3', '2026-11-04 10-15.m4a', 'Registrazione 12.m4a',
                 'Nuova registrazione 4.m4a', 'Sociologia 2.m4a', "Storia dell'arte 4.m4a",
                 'Storia/lez 1.m4a', 'Storia/2026-10-01 09-00.m4a', 'ECON/L01.caf', 'Altro/ECON 5.m4a'):
        make_audio(audio / name)
    shutil.copyfile(audio / 'Storia 3.m4a', audio / 'Storia 3 (2).m4a')
    (audio / 'Storia 5.wav').touch()
    os.utime(audio / 'Storia 5.wav', (1_700_000_000, 1_700_000_000))
    (audio / 'notes.pdf').touch()
    (audio / 'unsupported.dss').touch()
    (audio / '.hidden.m4a').touch()
    (audio / 'shortcut.m4a').symlink_to(audio / 'Storia 3.m4a')
    make_audio(audio / 'deep' / 'folder' / 'Storia 8.m4a')
    before = {p: p.read_bytes() for p in audio.rglob('*') if p.is_file()}
    open_file = Path.open

    def protect(path, *args, **kwargs):
        assert path not in before, f'Audio content opened during discovery: {path.name}'
        return open_file(path, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Path, 'open', protect)
        report = link(ws, 'HIST', audio)
        rows = {Path(r['path']).relative_to(audio).as_posix(): r for r in queue.library(ws)}

    assert '(.dss)' in report['recordings_found'].pop('message')
    assert report['recordings_found'] == {'folder': str(audio), 'total': 13, 'by_course': {'ECON': 3, 'HIST': 5}, 'unknown': 5, 'unsupported': {'.dss': 1}}
    assert len(rows) == 13
    assert rows['Storia 3.m4a']['lecture_id'] == rows['Storia 3 (2).m4a']['lecture_id'] == 'HIST-L03'
    assert rows['Storia 3.m4a']['source_selection_required']
    assert rows['ECON lezione 2.mp3']['lecture_id'] == 'ECON-L02'
    assert rows['Storia/lez 1.m4a']['lecture_id'] == 'HIST-L01'
    assert rows['ECON/L01.caf']['lecture_id'] == 'ECON-L01' and rows['Altro/ECON 5.m4a']['lecture_id'] == 'ECON-L05'
    dated = rows['Storia/2026-10-01 09-00.m4a']
    assert (dated['course_code'], dated['lecture_id']) == ('HIST', None)
    assert not rows['Storia 5.wav']['can_transcribe']
    assert rows['Storia 5.wav']['blocking_reasons'][0]['code'] == 'AUDIO_EMPTY'
    assert {name for name, row in rows.items() if not row['course_code']} == {
        '2026-11-04 10-15.m4a', 'Registrazione 12.m4a', 'Nuova registrazione 4.m4a', 'Sociologia 2.m4a', "Storia dell'arte 4.m4a"}
    assert {p: p.read_bytes() for p in audio.rglob('*') if p.is_file()} == before


def test_large_link_never_populates_the_queue(folders, monkeypatch):
    ws, audio = folders
    exemplar = make_audio(audio / 'Registrazione 0.wav')
    for n in range(1, 300):
        shutil.copy2(exemplar, audio / f'Registrazione {n}.wav')
    monkeypatch.setattr(queue.subprocess, 'Popen', lambda *args, **kwargs: pytest.fail('A worker must not start'))
    start = time.monotonic()
    report = link(ws, 'HIST', audio)
    elapsed = time.monotonic() - start
    assert elapsed < 1
    assert report['recordings_found']['total'] == len(queue.library(ws)) == 300
    queue.ui_lease(ws, str(uuid.uuid4()))
    assert not queue.status(ws)['jobs']
    assert not queue.runner_needed(ws)
    assert queue.launch_runner(ws) is None


def test_putting_a_large_folder_in_order_reads_the_catalogue_a_fixed_number_of_times(folders, monkeypatch):
    """Read once for each file, 2500 recordings held the library for thirty seconds at the end of every transcription."""
    ws, audio = folders
    exemplar = make_audio(audio / 'Registrazione 0.wav')
    link(ws, 'HIST', audio)
    reads, records = [], recording_library.records
    monkeypatch.setattr(recording_library, 'records', lambda ws: reads.append(1) or records(ws))
    recording_library.sync(ws)
    few = len(reads)
    for n in range(1, 40):
        shutil.copy2(exemplar, audio / f'Registrazione {n}.wav')
    reads.clear()
    recording_library.sync(ws)
    assert len(reads) == few and len(records(ws)) == 40


def test_a_subfolder_already_given_to_mynotes_keeps_its_names_once_the_folder_is_linked(folders):
    ws, audio = folders
    path = make_audio(audio / 'Storia' / 'Storia 1.wav')
    ws.configuration_store().update(lambda s: (s['paths']['recording_dirs'].insert(0, str(path.parent)), s)[1])
    link(ws, 'HIST', audio)
    row, = discover_recordings(ws, ws.configuration_store().load(), apply_renames=True)
    assert (row['path'], row['status'], row['lecture_id']) == (str(path), 'DISCOVERED', 'HIST-L01') and path.is_file()


def test_shared_and_replaced_folder_updates_watcher(folders):
    ws, audio = folders
    path = make_audio(audio / 'Storia' / 'lez 1.wav')
    other = audio.parent / 'Replacement'
    other.mkdir()
    link(ws, 'HIST', audio)
    link(ws, 'ECON', audio)
    watcher = Watcher(str(ws.root), lambda *_: None)
    try:
        def paths():
            return {r['path'] for r in watcher.snapshot('library')['data']['recordings']}

        assert paths() == {str(path)}
        extra = make_audio(audio / 'Storia' / 'lez 2.wav')
        assert paths() == {str(path), str(extra)}
        new_child = make_audio(audio / 'Economia' / 'lez 3.wav')
        assert paths() == {str(path), str(extra), str(new_child)}
        link(ws, 'HIST', other)
        assert paths() == {str(path), str(extra), str(new_child)}
        report = link(ws, 'ECON', other)
        assert report['recordings_detached'] == str(audio)
        assert paths() == set() and path.is_file() and extra.is_file()
        assert 'restano' in report['action'] and audio not in watcher._recording_dirs()
        link(ws, 'HIST', audio / 'Storia')
        assert link(ws, 'HIST', audio)['recordings_detached'] is None  # Its folder is inside the new one.
        assert paths() == {str(path), str(extra), str(new_child)}
    finally:
        watcher.close()


@pytest.mark.parametrize('contains_course', [False, True])
def test_overlapping_course_and_audio_folders(folders, contains_course):
    ws, _ = folders
    course = ws.root.parent / 'HIST'
    audio = course.parent if contains_course else course / 'Audio'
    path = make_audio((course if contains_course else audio) / 'Storia 1.wav')
    report = link(ws, 'HIST', audio)
    assert report['status'] == 'LINKED'
    assert report['recordings_found']['total'] == 1
    assert [(r['path'], r['lecture_id']) for r in queue.library(ws)] == [(str(path), 'HIST-L01')]


def test_cloud_and_absent_disk_are_safe(folders, monkeypatch):
    ws, audio = folders
    path = make_audio(audio / 'Storia 1.wav')
    monkeypatch.setattr(recording_library, 'local_audio', lambda p: p != path)
    monkeypatch.setattr('mynotes.ingestion.hydrate', lambda _: pytest.fail('Must not hydrate placeholder'))
    report = link(ws, 'HIST', audio)
    assert report['recordings_found']['total'] == 1
    item, = queue.library(ws)
    assert item['actions'] == ['download']
    config = ws.configuration_store().load()
    inventory = discover_recordings(ws, config)
    assert inventory[0]['status'] == 'WAITING_DOWNLOAD'
    recording_library.sync(ws)
    audio.rename(audio.with_name('offline'))
    item, = queue.library(ws)
    assert item['path'] == str(path) and not item['audio_available']
    assert discover_recordings(ws, config)[0]['status'] == 'MISSING_DIRECTORY'
    with pytest.raises(ConfigurationError, match='disco'):
        link(ws, 'HIST', audio)
    assert ws.configuration_store().load() == config


def test_managed_folder_preserves_capture_identity(folders):
    ws, _ = folders
    store = capture.CaptureStore(ws)
    audio = Path(store.config()['outputDirectory'])
    path = make_audio(audio / 'Registrazione 12.wav')
    identifier = uuid.uuid4().hex
    session = {'outputPath': str(path), 'status': 'COMPLETED',
               'event': {'recordingID': identifier, 'courseCode': 'ECON', 'lessonNumber': 2}}
    atomic_json_write(store.directory / 'sessions' / f'{identifier}.json', session)
    report = link(ws, 'HIST', audio)
    assert report['recordings_found']['by_course'] == {'ECON': 1}
    item, = queue.library(ws)
    assert item['id'] == identifier and item['lecture_id'] == 'ECON-L02'
    link(ws, 'HIST', ws.root.parent / 'Audio')
    assert [r['id'] for r in queue.library(ws)] == [identifier]
    assert not queue.status(ws)['jobs']


def test_absent_linked_disk_holds_only_its_jobs(folders, monkeypatch):
    ws, audio = folders
    managed = audio.parent / 'MyNotes audio'
    recording_library.set_folder(ws, managed)
    make_audio(audio / 'Storia 1.wav')
    make_audio(managed / 'ECON 2.wav', seconds=0.4)
    link(ws, 'HIST', audio)
    assert queue.enqueue(ws)['added'] == 2
    recordings = {item['id']: item['lecture_id'] for item in queue.library(ws)}
    jobs = {recordings[job['recording_id']]: job['id'] for job in queue.status(ws)['jobs']}
    audio.rename(audio.with_name('offline'))
    monkeypatch.setattr('mynotes.asr.engine_ready', lambda *_: True)
    monkeypatch.setattr(queue, '_no_room', lambda *_: False)
    assert queue._obstacle(ws, jobs['HIST-L01']) == 'FOLDER_AWAY'
    assert queue._obstacle(ws, jobs['ECON-L02']) is None
    with queue.database(ws) as conn:  # The one that cannot start is the first of the queue.
        conn.execute('UPDATE jobs SET created=0 WHERE id=?', (jobs['HIST-L01'],))
    started = []

    class Child:
        pid = 99999999

        def poll(self):
            queue.ui_lease(ws, session, opened=False)
            return 0

    def start(workspace, identifier):
        started.append(identifier)
        return Child(), None

    monkeypatch.setattr(queue, '_start_worker', start)
    monkeypatch.setattr(queue.subprocess, 'run', lambda *a, **k: type('Pressure', (), {'stdout': 'free percentage: 80%'})())
    session = str(uuid.uuid4())
    queue.ui_lease(ws, session)
    queue.run(ws, tick=0)
    assert started == [jobs['ECON-L02']]


def test_ingestion_detects_subfolder_without_renaming_linked_audio(folders):
    ws, audio = folders
    path = make_audio(audio / 'Storia' / 'lez 1.wav')
    link(ws, 'HIST', audio)
    row, = discover_recordings(ws, ws.configuration_store().load(), apply_renames=True)
    assert row['lecture_id'] == 'HIST-L01' and row['path'] == str(path) and path.is_file()


def test_linked_audio_transcribes_on_request_and_stays_outside_managed_folder(folders, monkeypatch):
    from mynotes import asr
    from test_transcription_reliability import Fake

    ws, audio = folders
    path = make_audio(audio / 'Storia' / 'lez 1.wav', seconds=4)
    before = path.read_bytes()
    link(ws, 'HIST', audio)
    managed = audio.parent / 'MyNotes audio'
    assert recording_library.set_folder(ws, managed)['moved'] == 0
    item, = queue.library(ws)
    fake = Fake()
    fake.name = 'argmax'
    monkeypatch.setattr(asr, 'default_engines', lambda *_: {'argmax': fake})
    assert queue.enqueue(ws, recording_id=item['id'])['added'] == 1
    job, = queue.status(ws)['jobs']
    with queue.database(ws) as conn:
        conn.execute("UPDATE jobs SET status='RUNNING', pid=? WHERE id=?", (os.getpid(), job['id']))
    assert queue.run_job(ws, job['id'], engines={'argmax': fake})['status'] == 'COMPLETED'
    text, = queue.library_view(ws)['transcripts']
    assert Path(text['path']).is_relative_to(managed) and fake.calls == 1
    assert path.read_bytes() == before and not (managed / 'processate').exists()

    replacement = audio.parent / 'Replacement'
    replacement.mkdir()
    link(ws, 'HIST', replacement)
    recording_library.sync(ws)
    view = queue.library_view(ws)
    assert not view['recordings'] and [r['id'] for r in view['transcripts']] == [text['id']]
    assert path.read_bytes() == before


def test_rpc_preview_and_link_report_the_same_audio(folders, tmp_path):
    from serve_helpers import Client

    ws, audio = folders
    path = make_audio(audio / 'Economia' / 'lez 2.wav')
    params = {'code': 'HIST', 'path': str(tmp_path / 'HIST'), 'recordings': str(audio)}
    client = Client(ws.root, os.environ.copy())
    try:
        before = ws.configuration_path.read_bytes()
        preview = client.call('course.link', {**params, 'dryRun': True})['data']
        assert preview['status'] == 'READY' and ws.configuration_path.read_bytes() == before
        saved = client.call('course.link', params)['data']
        assert saved['status'] == 'LINKED'
        assert preview['recordings_found'] == saved['recordings_found']
        row, = client.call('library.list')['data']['recordings']
        assert row['path'] == str(path) and row['lecture_id'] == 'ECON-L02'
    finally:
        client.close()


@pytest.mark.parametrize('name,expected', [
    ('Storia 3', ('HIST', 3)), ('Storia lez. 3', ('HIST', 3)), ('storia_lezione_3', ('HIST', 3)), ('Storia3', ('HIST', 3)),
    ("Storia dell'arte 4", (None, None)), ('Storia moderna lezione 4', (None, None)), ('Storiaccia 4', (None, None)),
    ('HIST Rivoluzione francese', ('HIST', None)), ('Storia - la rivoluzione', ('HIST', None)), ('Storia 2026-11-04', ('HIST', None)),
])
def test_a_longer_name_is_another_course(folders, name, expected):
    from mynotes.ingestion import recording_name_association
    ws, _ = folders
    assert recording_name_association(Path(name + '.m4a'), ws.configuration_store().load()) == expected


def test_the_collection_chosen_later_leaves_linked_files_in_place(folders):
    ws, audio = folders
    recording_library.folder(ws).mkdir(parents=True)
    ours = make_audio(recording_library.folder(ws) / 'ECON 2.wav', seconds=0.4)
    path = make_audio(audio / 'Storia 1.wav')
    link(ws, 'HIST', audio)
    assert recording_library.set_folder(ws, audio.parent / 'Raccolta')['moved'] == 1
    assert path.is_file() and not ours.exists()
    assert {r['lecture_id'] for r in queue.library(ws)} == {'HIST-L01', 'ECON-L02'}


def test_an_original_already_copied_in_the_collection_is_listed_once(folders):
    from mynotes.audio_sources import import_audio
    ws, audio = folders
    recording_library.set_folder(ws, audio.parent / 'Raccolta')
    path = make_audio(audio / 'Storia 1.wav')
    make_audio(audio / 'Storia 2.wav', seconds=0.4)
    import_audio(ws, [str(path)], course='HIST', lesson=1)
    assert link(ws, 'HIST', audio)['recordings_found']['total'] == 1
    rows = {r['lecture_id']: r for r in queue.library(ws)}
    assert set(rows) == {'HIST-L01', 'HIST-L02'} and not rows['HIST-L01']['source_selection_required']
    Path(rows['HIST-L01']['path']).unlink()  # The copy is gone: the original counts again.
    assert {r['path'] for r in queue.library(ws)} == {str(path), str(audio / 'Storia 2.wav')}


def test_recordings_that_moved_with_the_course_folder_stay_the_same(folders):
    ws, _ = folders
    course = ws.root.parent / 'HIST'
    make_audio(course / 'Registrazioni' / 'Storia 1.wav')
    link_course_folder(ws, 'HIST', course)
    recording_library.sync(ws)
    before, = queue.library(ws)
    moved = course.rename(ws.root.parent / 'Secondo anno')
    report = link_course_folder(ws, 'HIST', moved, notes_file=moved / 'Appunti personali.docx')
    assert report['status'] == 'LINKED' and report['recordings_detached'] is None
    after, = queue.library(ws)
    assert after['id'] == before['id'] and after['path'] == str(moved / 'Registrazioni' / 'Storia 1.wav')


def test_linking_the_course_folder_again_keeps_the_recordings_chosen_apart(folders):
    ws, audio = folders
    path = make_audio(audio / 'Storia 1.wav')
    link(ws, 'HIST', audio)
    course = ws.root.parent / 'HIST'
    make_audio(course / 'intervista.wav')
    report = link_course_folder(ws, 'HIST', course)
    assert report['connections']['recordings'] == str(audio) and report['recordings_detached'] is None
    assert [r['path'] for r in queue.library(ws)] == [str(path)]


@pytest.mark.skipif(os.name == 'nt' or hasattr(os, 'geteuid') and os.geteuid() == 0, reason='needs file permissions')
def test_a_folder_that_cannot_be_opened_does_not_close_the_library(folders):
    ws, audio = folders
    make_audio(audio / 'Storia 1.wav')
    make_audio(audio / 'Chiusa' / 'Storia 2.wav')
    (audio / 'Chiusa').chmod(0)
    try:
        assert link(ws, 'HIST', audio)['recordings_found']['total'] == 1
        recording_library.sync(ws)
        audio.chmod(0)
        with pytest.raises(ConfigurationError, match='permessi'):
            link(ws, 'HIST', audio)
        row, = queue.library(ws)
        assert not row['audio_available'] and not row['can_transcribe']
    finally:
        audio.chmod(0o755)
        (audio / 'Chiusa').chmod(0o755)


def test_a_linked_disk_gone_before_any_action_is_said_and_comes_back(folders, monkeypatch):
    ws, audio = folders
    disk = audio.parent / 'Volumes' / 'Registratore'
    path = make_audio(disk / 'Audio' / 'Storia 1.wav')
    link(ws, 'HIST', disk / 'Audio')
    watcher = Watcher(str(ws.root), lambda *_: None)
    try:
        def shown():
            data = watcher.snapshot('library')['data']
            return [item['path'] for item in data['recordings']], data['unavailable']

        assert shown() == ([str(path)], [])  # Only looked at: nothing was saved.
        monkeypatch.setattr('mynotes.note_files.VOLUMES', disk.parent)
        monkeypatch.setattr(os.path, 'ismount', lambda place: Path(place) == disk and disk.is_dir())
        disk.rename(audio.parent / 'staccato')
        found, (gone,) = shown()
        assert found == [] and gone['folder'] == str(disk / 'Audio')
        assert gone['message'].startswith('Il disco «Registratore» non è collegato.') and 'non ho cancellato nulla' in gone['message']
        (audio.parent / 'staccato').rename(disk)
        assert shown() == ([str(path)], [])
        (disk / 'Audio').rename(disk / 'Altro nome')
        assert 'Non trovo la cartella «Audio»' in shown()[1][0]['message']
        report = link_course_folder(ws, 'HIST', ws.root.parent / 'HIST', dry_run=True)
        assert report['recordings_found'] is None and report['connections']['recordings'] == str(disk / 'Audio')
    finally:
        watcher.close()


def test_recordings_that_are_only_links_are_named_until_the_library_has_them(folders):
    ws, audio = folders
    away = audio.parent / 'Chiavetta'
    here = make_audio(audio / 'Storia 1.wav')
    link(ws, 'HIST', audio)
    (audio / 'Dispensa.pdf').symlink_to(away / 'Dispensa.pdf')
    (audio / 'Altro corso').symlink_to(audio.parent / 'ECON', target_is_directory=True)
    (audio / 'Di nuovo.wav').symlink_to(here)
    watcher = Watcher(str(ws.root), lambda *_: None)
    try:
        def shown():
            data = watcher.snapshot('library', force=True)['data']
            assert not any('Chiavetta' in item['path'] for item in data['recordings'])
            return len(data['recordings']), data['unavailable']

        assert shown() == (1, [])  # Not audio, or a recording that is here already.
        second = make_audio(away / 'Storia 2.wav', seconds=0.5)
        (audio / 'Storia 2.wav').symlink_to(second)
        assert shown() == (1, [{'folder': str(audio), 'links': {'names': ['Storia 2.wav'], 'more': 0}, 'message':
            '«Storia 2.wav», nella cartella «Audio», è solo un collegamento a un altro file, e MyNotes non lo legge. '
            'Metti lì il file vero, oppure importalo.'}])
        for number in range(3, 7):  # They lead to nothing.
            (audio / f'Storia {number}.wav').symlink_to(away / f'Storia {number}.wav')
        assert shown() == (1, [{'folder': str(audio), 'links': {'names': ['Storia 2.wav', 'Storia 3.wav', 'Storia 4.wav'], 'more': 2}, 'message':
            'Nella cartella «Audio» MyNotes non legge questi file, perché sono solo collegamenti ad altri: '
            '«Storia 2.wav», «Storia 3.wav», «Storia 4.wav» e altri 2. Metti lì i file veri, oppure importali.'}])
        audio_sources.import_audio(ws, [str(second)])
        for number in (3, 4):
            (audio / f'Storia {number}.wav').unlink()
            make_audio(audio / f'Storia {number}.wav', seconds=number / 10)
        count, (left,) = shown()
        assert count == 4 and left['links'] == {'names': ['Storia 5.wav', 'Storia 6.wav'], 'more': 0}
    finally:
        watcher.close()


@pytest.mark.skipif(sys.platform != 'darwin', reason='Finder aliases are of the Mac')
def test_a_finder_alias_of_a_recording_is_a_link_whatever_its_name(folders, capsys):
    ws, audio = folders
    away = audio.parent / 'Chiavetta'
    make_audio(audio / 'Storia 1.wav')
    link(ws, 'HIST', audio)
    (away / 'x').mkdir(parents=True)
    (away / 'Dispensa.pdf').touch()
    _create_alias(away / 'Dispensa.pdf', audio / 'Dispensa.pdf alias')
    _create_alias(away / 'x', audio / 'Cartella alias')
    for name, alias in [('Storia 2.wav', 'Storia 2.wav alias'), ('Storia 3.wav', 'Storia 3.wav'), ('Storia 4.wav', 'La quarta')]:
        _create_alias(make_audio(away / name), audio / alias)

    def shown():
        view = queue.library_view(ws)
        return [Path(item['path']).name for item in view['recordings']], [item['links']['names'] for item in view['unavailable']]

    assert shown() == (['Storia 1.wav'], [['La quarta', 'Storia 2.wav alias', 'Storia 3.wav']])
    with pytest.raises(ValueError, match='non un collegamento'):
        audio_sources.import_audio(ws, [str(audio / 'Storia 3.wav')])
    shutil.rmtree(away)  # Now they lead nowhere: only their names tell what they were.
    capsys.readouterr()
    assert shown() == shown() == (['Storia 1.wav'], [['Storia 2.wav alias', 'Storia 3.wav']])
    assert capsys.readouterr().err.count('Storia 3.wav') == 1


@pytest.mark.skipif(os.name == 'nt' or hasattr(os, 'geteuid') and os.geteuid() == 0, reason='needs folder permissions')
def test_a_linked_folder_that_cannot_be_opened_is_said(folders):
    ws, audio = folders
    make_audio(audio / 'Storia 1.wav')
    link(ws, 'HIST', audio)
    audio.chmod(0)
    try:
        gone, = queue.library_view(ws)['unavailable']
        assert 'permessi' in gone['message']
        assert link_course_folder(ws, 'HIST', ws.root.parent / 'HIST', dry_run=True)['recordings_found'] is None  # Not zero.
    finally:
        audio.chmod(0o700)


def test_a_collection_not_made_yet_is_not_a_folder_that_is_away(folders, monkeypatch):
    ws, _ = folders
    config = {**capture.CaptureStore(ws).config(), 'outputDirectory': str(ws.root.parent / 'non ancora creata')}
    monkeypatch.setattr(capture.CaptureStore, 'config', lambda _: config)
    assert recording_library.away(ws) and queue.library_view(ws)['unavailable'] == []
