"""Real local persistence and CLI contracts for the Capture interface."""
import json
import os
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from mynotes import capture, capture_dashboard as dashboard, lesson_registry as lessons
from mynotes.cli import main
from mynotes.utils import atomic_json_write
from test_capture import store, event, subscription, feed, component


def future(number=5, **extra):
    start=datetime.now(UTC)+timedelta(days=2)
    return {'courseCode':'MATH','lessonNumber':number,'startsAt':capture.iso(start),'endsAt':capture.iso(start+timedelta(hours=1)),
            'timezone':'UTC','title':'Special lesson',**extra}


def test_dashboard_does_not_configure_enable_sync_or_expose_link(store, monkeypatch):
    capture.subscribe(store,subscription(label='Teaching calendar'))
    before=store.config_path.read_bytes()
    monkeypatch.setattr(capture,'download',lambda *_:pytest.fail('dashboard must not download'))
    monkeypatch.setattr(capture.subprocess,'run',lambda *_a,**_k:pytest.fail('dashboard must not launch'))
    result=dashboard.dashboard(store)
    assert result['schemaVersion']==1 and not result['enabled'] and not result['running']
    assert result['sources'][0]['label']=='Teaching calendar'
    assert 'private-token' not in json.dumps(result) and 'https://' not in json.dumps(result)
    assert store.config_path.read_bytes()==before


@pytest.mark.parametrize('source,paused,waits',[('calendar',False,True),('calendar',True,False),('manual',True,True)])
def test_a_paused_recorder_waits_only_for_what_was_started_by_hand(store,source,paused,waits):
    config=store.config();config['paused']=paused;store.save_config(config)
    atomic_json_write(store.directory/'runtime.json',{'pid':os.getpid(),'updatedAt':capture.iso(datetime.now(UTC)),'recording':False,'waitingSession':{'id':'one','event':{'id':'lesson','sourceID':source}}})
    assert bool(dashboard.dashboard(store)['runtime'].get('waitingSession')) is waits


def test_a_failed_recording_says_why_and_the_others_do_not(store):
    sessions=[{'id':'one','event':{'id':'a'},'status':'FAILED','reason':'Microphone recorder stopped','segments':['one.caf']},
              {'id':'two','event':{'id':'b'},'status':'COMPLETED','reason':'Scheduled end','segments':['two.caf']}]
    atomic_json_write(store.directory/'runtime.json',{'recording':False,'sessions':sessions})
    failed,done=dashboard.dashboard(store)['runtime']['sessions']
    assert (failed['failure']['code'],failed['failure']['audioSaved'])==('RECORDING_MICROPHONE_LOST',True)
    assert done=={**sessions[1],'failure':None}


def test_special_lesson_survives_static_reimport_and_course_defaults(store):
    added=dashboard.add_lesson(store,future())
    capture.import_schedule(store,[event()])
    capture.import_schedule(store,[event(2)])
    capture.configure(store,{'recordAfterSeconds':60})
    special=next(e for e in store.schedule()['events'] if e['id']==added['eventID'])
    assert special['eligibility']=='SCHEDULED' and special['sourceID']=='special'
    assert dashboard.dashboard(store)['events'][-1]['special']


def test_schedule_changes_notify_native_only_after_publication(store, monkeypatch):
    capture.import_schedule(store, [event()])
    save_config = store.save_config
    observed = []
    def notify(config):
        observed.append(store.schedule()['events'][0]['title'])
        save_config(config)
    monkeypatch.setattr(store, 'save_config', notify)
    revision = store.config()['revision']
    dashboard.edit_lesson(store, 'static:MATH-L01', {'title': 'Local'})
    assert observed == ['Local'] and store.config()['revision'] == revision + 1
    dashboard.reset_lesson(store, 'static:MATH-L01')
    assert observed[-1] != 'Local' and store.config()['revision'] == revision + 2
    dashboard.dashboard(store)
    assert store.config()['revision'] == revision + 2
    capture.subscribe(store, subscription())
    observed.clear()
    monkeypatch.setattr(capture, 'download', lambda *_: (feed(component()), {}))
    revision = store.config()['revision']
    capture.sync(store)
    assert len(observed) == 1 and store.config()['revision'] == revision + 1
    capture.sync(store, if_due=True)
    assert len(observed) == 1 and store.config()['revision'] == revision + 1


def test_override_survives_calendar_refresh_and_reset_uses_latest_provider(store,monkeypatch):
    capture.subscribe(store,subscription())
    monkeypatch.setattr(capture,'download',lambda *_:(feed(component()),{}))
    capture.sync(store)
    original=store.schedule()['events'][0]
    dashboard.edit_lesson(store,original['id'],{'startsAt':'2026-10-12T12:00:00Z','endsAt':'2026-10-12T13:00:00Z','title':'Local title','recordingEnabled':False})
    monkeypatch.setattr(capture,'download',lambda *_:(feed(component(start='20261012T110000Z',end='20261012T120000Z')),{}))
    capture.sync(store)
    effective=store.schedule()['events'][0]
    assert effective['startsAt']=='2026-10-12T12:00:00Z' and effective['title']=='Local title' and effective['eligibility']=='CANCELLED'
    assert dashboard.dashboard(store)['events'][0]['localChanges']
    dashboard.reset_lesson(store,original['id'])
    restored=store.schedule()['events'][0]
    assert restored['startsAt']=='2026-10-12T11:00:00Z' and restored['eligibility']=='SCHEDULED'
    assert not dashboard.dashboard(store)['events'][0]['localChanges']


@pytest.mark.parametrize('kind',['cancelled','disappeared'])
def test_local_edit_cannot_resurrect_provider_cancellation_or_disappearance(store,monkeypatch,kind):
    capture.subscribe(store,subscription())
    monkeypatch.setattr(capture,'download',lambda *_:(feed(component()),{}));capture.sync(store)
    identity=store.schedule()['events'][0]['id']
    dashboard.edit_lesson(store,identity,{'recordingEnabled':True,'title':'Local'})
    value=feed(component(extra='STATUS:CANCELLED\r\n')) if kind=='cancelled' else feed()
    monkeypatch.setattr(capture,'download',lambda *_:(value,{}));capture.sync(store)
    assert store.schedule()['events'][0]['eligibility']==('CANCELLED' if kind=='cancelled' else 'NEEDS_REVIEW')


def test_only_requested_calendar_is_downloaded_and_unknown_id_is_rejected(store,monkeypatch):
    capture.subscribe(store,subscription())
    capture.subscribe(store,subscription(sourceID='other',url='https://other.example.invalid/feed'))
    calls=[]
    monkeypatch.setattr(capture,'download',lambda source,_:(calls.append(source['sourceID']) or feed(component()),{}))
    result=capture.sync(store,source_id='teaching')
    assert calls==['teaching'] and len(result['sources'])==1
    with pytest.raises(capture.CaptureError,match='non è più collegato'):capture.sync(store,source_id='missing')


def test_sync_all_refreshes_every_calendar(store, monkeypatch):
    capture.subscribe(store, subscription())
    capture.subscribe(store, subscription(sourceID='other', url='https://other.example.invalid/feed'))
    calls = []
    monkeypatch.setattr(capture, 'download', lambda source, _: (calls.append(source['sourceID']) or feed(component()), {}))
    result = capture.sync(store)
    assert calls == ['teaching', 'other']
    assert [r['sourceID'] for r in result['sources']] == calls
    assert set(capture.read_json(store.directory / 'sync.json')['sources']) == set(calls)


def saved_by_an_earlier_version(store, **overrides):
    """A lesson of the calendar whose times and title are still in lessons.json."""
    value = lessons.snapshot(store.workspace)
    row, = value['lessons'].values()
    row.update(overrides)
    atomic_json_write(lessons.path(store.workspace), value)
    return row


def test_an_earlier_edit_equal_to_the_calendar_follows_it_again(store, monkeypatch):
    capture.subscribe(store, subscription())
    monkeypatch.setattr(capture, 'download', lambda *_: (feed(component()), {}))
    capture.sync(store)
    event = store.schedule()['events'][0]
    # The Mac app sent date, end and timezone with every edit, also when only the number changed.
    saved_by_an_earlier_version(store, date_override=event['startsAt'], end_override=event['endsAt'], timezone_override=event['timezone'])
    assert not dashboard.dashboard(store)['events'][0]['localChanges']
    monkeypatch.setattr(capture, 'download', lambda *_: (feed(component(start='20261012T140000Z', end='20261012T150000Z')), {}))
    for _ in range(2):
        capture.sync(store)
        assert store.schedule()['events'][0]['startsAt'] == '2026-10-12T14:00:00Z'


@pytest.mark.parametrize('end', [None, '2026-10-21T10:00:00Z'])
def test_an_earlier_edit_without_a_usable_end_never_blocks_the_calendar(store, monkeypatch, end):
    capture.subscribe(store, subscription())
    monkeypatch.setattr(capture, 'download', lambda *_: (feed(component()), {}))
    capture.sync(store)
    saved_by_an_earlier_version(store, date_override='2026-10-20T10:00:00+02:00', end_override=end)
    assert capture.sync(store)['status'] == 'SYNCED'
    event = store.schedule()['events'][0]
    assert (event['startsAt'], event['endsAt']) == ('2026-10-20T08:00:00Z', '2026-10-20T09:00:00Z')
    assert dashboard.dashboard(store)['events'][0]['localChanges']


def test_failed_or_unchanged_sync_preserves_overrides(store,monkeypatch):
    capture.subscribe(store,subscription());monkeypatch.setattr(capture,'download',lambda *_:(feed(component()),{}));capture.sync(store)
    dashboard.edit_lesson(store,store.schedule()['events'][0]['id'],{'title':'Local'})
    monkeypatch.setattr(capture,'download',lambda *_:(None,{}));capture.sync(store)
    assert store.schedule()['events'][0]['title']=='Local'
    def fail(*_):raise OSError('unavailable')
    monkeypatch.setattr(capture,'download',fail);assert capture.sync(store)['status']=='SYNC_FAILED'
    assert store.schedule()['events'][0]['title']=='Local'


def test_unsubscribe_cancels_only_its_events_and_preserves_specials(store,monkeypatch):
    capture.subscribe(store,subscription());monkeypatch.setattr(capture,'download',lambda *_:(feed(component()),{}));capture.sync(store)
    dashboard.add_lesson(store,future());dashboard.unsubscribe(store,'teaching')
    assert not store.config()['sources']
    assert next(e for e in store.schedule()['events'] if e['sourceID']=='teaching')['eligibility']=='CANCELLED'
    assert next(e for e in store.schedule()['events'] if e['sourceID']=='special')['eligibility']=='SCHEDULED'


@pytest.mark.parametrize('patch',[{'startsAt':'2026-10-12T12:00:00Z'}, {'recordingEnabled':'false'}, {'title':''}, {'lessonNumber':5}, {'timezone':'Unknown/Zone'}])
def test_invalid_edit_leaves_schedule_and_overrides_untouched(store,patch):
    capture.import_schedule(store,[event()]);before=store.schedule_path.read_bytes()
    with pytest.raises((capture.CaptureError,ValueError)):dashboard.edit_lesson(store,'static:MATH-L01',patch)
    assert store.schedule_path.read_bytes()==before
    assert not (store.directory/'overrides.json').exists()


def test_edit_validation_uses_authoritative_association_for_historical_source_code(store):
    recording_id = 'c' * 32
    old = capture.normalize_event({**event(), 'recordingID': recording_id, 'title': 'MATH 1'}, {'MATH'}, 'teaching')
    old['courseCode'] = 'OBSOLETE'
    atomic_json_write(store.directory / 'associations.json', {'schemaVersion': 1, 'recordings': {
        recording_id: {'courseCode': 'MATH', 'lessonNumber': 1, 'associationState': 'resolved'}}})
    store.save_schedule([old], store.config())
    dashboard.edit_lesson(store, old['id'], {'title': 'Local title'})
    effective = store.schedule()['events'][0]
    assert effective['title'] == 'Local title' and effective['courseCode'] == 'MATH'
    assert store.source_events()[0]['courseCode'] == 'OBSOLETE'


def test_edit_rechecks_overlap_and_can_resolve_it(store):
    capture.import_schedule(store,[event(),event(2,'2026-10-12T12:00:00Z','2026-10-12T13:00:00Z')])
    dashboard.edit_lesson(store,'static:MATH-L02',{'startsAt':'2026-10-12T10:30:00Z','endsAt':'2026-10-12T11:30:00Z'})
    assert all(e['eligibility']=='CONFLICT' for e in store.schedule()['events'])
    dashboard.reset_lesson(store,'static:MATH-L02')
    assert all(e['eligibility']=='SCHEDULED' for e in store.schedule()['events'])


@pytest.mark.parametrize('action',['edit','reset','unsubscribe'])
def test_active_recording_cannot_be_changed(store,monkeypatch,action):
    capture.subscribe(store,subscription());monkeypatch.setattr(capture,'download',lambda *_:(feed(component()),{}));capture.sync(store)
    identity=store.schedule()['events'][0]['id']
    atomic_json_write(store.runtime_path,{'pid':os.getpid(),'updatedAt':capture.iso(datetime.now(UTC)), 'recording':True,'currentSession':{'event':{'id':identity}}})
    with pytest.raises(capture.CaptureError,match='Ferma e salva'):
        if action=='edit':dashboard.edit_lesson(store,identity,{'title':'Changed'})
        elif action=='reset':dashboard.reset_lesson(store,identity)
        else:dashboard.unsubscribe(store,'teaching')


def test_duplicate_number_past_start_and_bad_title_are_rejected(store):
    dashboard.add_lesson(store,future())
    with pytest.raises(capture.CaptureError,match='ha già una lezione'):dashboard.add_lesson(store,future())
    with pytest.raises(capture.CaptureError,match='orario futuro'):dashboard.add_lesson(store,event())
    with pytest.raises(capture.CaptureError,match='titolo'):dashboard.add_lesson(store,future(6,title=''))


def test_dashboard_cli_uses_json_contract_and_add_edit_reset_commands(store,tmp_path,capsys):
    root=str(store.workspace.root);payload=tmp_path/'lesson.json';payload.write_text(json.dumps(future()))
    assert main(['capture','add-lesson','--workspace',root,'--file',str(payload)])==0
    identity=json.loads(capsys.readouterr().out)['eventID']
    payload.write_text(json.dumps({'title':'Edited'}))
    assert main(['capture','edit-lesson','--workspace',root,'--event',identity,'--file',str(payload)])==0;capsys.readouterr()
    assert main(['capture','dashboard','--workspace',root])==0
    value=json.loads(capsys.readouterr().out);assert value['events'][0]['title']=='Edited'
    assert main(['capture','reset-lesson','--workspace',root,'--event',identity])==0


def test_dashboard_response_polling_keeps_ack_and_skips_corrupt_response(store):
    response=store.directory/'responses';response.mkdir(exist_ok=True)
    atomic_json_write(response/'one.json',{'requestID':'a'*32,'status':'RECORDING','message':'Started'})
    (response/'bad.json').write_text('not json')
    atomic_json_write(response/'empty.json',{})
    value=dashboard.dashboard(store)
    assert value['responses']==[{'requestID':'a'*32,'status':'RECORDING','message':'Started'}]


def test_concurrent_calendar_refresh_and_local_edit_both_survive(store,monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    capture.subscribe(store,subscription())
    monkeypatch.setattr(capture,'download',lambda *_:(feed(component()),{}));capture.sync(store)
    identity=store.schedule()['events'][0]['id']
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs=[pool.submit(capture.sync,store),pool.submit(dashboard.edit_lesson,store,identity,{'title':'Concurrent local'})]
        for job in jobs:job.result(timeout=10)
    assert store.schedule()['events'][0]['title']=='Concurrent local'


def test_a_lesson_deleted_by_mistake_can_be_made_again(store):
    ws = store.workspace
    first = dashboard.add_lesson(store, future())
    old = lessons.listing(ws)[0]
    with pytest.raises(capture.CaptureError, match='già una lezione con questo numero'):
        dashboard.add_lesson(store, future())
    lessons.action(ws, {'id': old['id'], 'action': 'delete', 'files': []})

    again = dashboard.add_lesson(store, future())
    shown = {e['id']: e['eligibility'] for e in store.schedule()['events']}
    assert shown == {first['eventID']: 'CANCELLED', again['eventID']: 'SCHEDULED'}
    rows = {row['hidden']: row for row in lessons.listing(ws)}
    assert rows[False]['event_ids'] == [again['eventID']] and rows[False]['number'] == 5
    with pytest.raises(ValueError, match='ha già questo numero'):
        lessons.action(ws, {'id': old['id'], 'action': 'restore'})

    # The number of the new one is taken; without it, the one deleted comes back as it was.
    with pytest.raises(capture.CaptureError):
        dashboard.add_lesson(store, future())
    lessons.action(ws, {'id': rows[False]['id'], 'action': 'delete', 'files': []})
    lessons.action(ws, {'id': old['id'], 'action': 'restore'})
    assert [row['id'] for row in lessons.listing(ws) if not row['hidden']] == [old['id']]


def test_the_audio_of_a_lesson_made_again_is_its_own(store, tmp_path):
    from mynotes.recording_library import save
    from mynotes.transcription_queue import library
    from test_recording_library import audio
    ws = store.workspace
    dashboard.add_lesson(store, future())
    lessons.action(ws, {'id': lessons.listing(ws)[0]['id'], 'action': 'delete', 'files': []})
    again = dashboard.add_lesson(store, future())
    audio(Path(store.config()['outputDirectory']), 'MATH_L05.wav')
    item = library(ws)[0]
    item['recorded_at'] = next(e['startsAt'] for e in store.schedule()['events'] if e['id'] == again['eventID'])
    save(ws, item)
    assert library(ws)[0]['lecture_id'] == 'MATH-L05'
    row = next(row for row in lessons.listing(ws) if row['recording_ids'])
    assert not row['hidden'] and row['event_ids'] == [again['eventID']]


def test_a_number_left_by_a_lesson_is_free_and_its_new_one_is_not(store):
    ws = store.workspace
    dashboard.add_lesson(store, future())
    lessons.renumber(ws, [{'id': lessons.listing(ws)[0]['id'], 'number': 6}])
    with pytest.raises(capture.CaptureError):
        dashboard.add_lesson(store, future(6))
    start = datetime.now(UTC) + timedelta(days=4)
    dashboard.add_lesson(store, future(startsAt=capture.iso(start), endsAt=capture.iso(start + timedelta(hours=1))))
    assert sorted(row['number'] for row in lessons.listing(ws)) == [5, 6]
    assert {e['eligibility'] for e in store.schedule()['events']} == {'SCHEDULED'}


def test_a_recorder_that_died_is_not_shown_as_recording(store):
    """Killed or without power in the middle of a lesson: what it wrote last is not under way any more."""
    session = {'event': {'id': 'one', 'title': 'Lesson'}}
    status = {'pid': os.getpid(), 'updatedAt': capture.iso(datetime.now(UTC)), 'recording': True, 'exporting': True, 'currentSession': session, 'sessions': [session]}
    atomic_json_write(store.runtime_path, status)
    assert dashboard.dashboard(store)['runtime']['recording']
    ended = subprocess.Popen([sys.executable, '-c', '']); ended.wait()
    atomic_json_write(store.runtime_path, {**status, 'pid': ended.pid})
    shown = dashboard.dashboard(store)
    assert shown['running'] is False and shown['runtime']['sessions'] == [{**session, 'failure': None}]
    assert not any(shown['runtime'][key] for key in ('recording', 'exporting', 'currentSession', 'waitingSession'))


def test_a_recording_is_not_asked_to_a_recorder_that_is_off(store, monkeypatch, capsys):
    """Nobody would answer: the student would believe that the lesson is being recorded."""
    monkeypatch.setattr(capture, 'require_standalone', lambda _: None)
    start = ['capture', 'start', '--workspace', str(store.workspace.root), '--unassigned', '--title', 'Lecture', '--duration-minutes', '60', '--wait-seconds', '0']
    assert main(start) != 0 and 'spento' in capsys.readouterr().err
    assert not list((store.directory / 'requests').glob('*.json'))
    # Back from a sleep, the recorder is there and has not written yet.
    atomic_json_write(store.runtime_path, {'pid': os.getpid(), 'updatedAt': capture.iso(datetime.now(UTC) - timedelta(hours=1))})
    assert main(start) == 0 and json.loads(capsys.readouterr().out)['status'] == 'PENDING'
