"""Private, authoritative metadata links; ASR provenance stays stable after archival."""
from __future__ import annotations

import copy
from datetime import UTC, datetime
from pathlib import Path

from . import capture
from .recording_library import locked
from .utils import atomic_json_write, file_sha256


def registry(store):
    return capture.read_json(store.directory / "associations.json", {"schemaVersion": 1, "recordings": {}})


def apply(event, links):
    item = copy.deepcopy(event)
    link = links.get(item.get("recordingID")) or links.get(item.get("id"))
    if link:
        item.update({k: link.get(k) for k in ("courseCode", "lessonNumber")})
        item["associationState"] = link.get("associationState", "resolved")
    return item


def project_events(store, events):
    links = registry(store)["recordings"]
    return [apply(e, links) for e in events]


def association_candidates(recording, courses):
    """Rank local evidence for the agent; never treat a name score as identity."""
    import re
    def words(text):
        return set(re.findall(r'[a-z0-9]+', str(text).casefold()))
    title = str(recording.get('title', '')) + ' ' + Path(recording.get('original_path') or recording.get('path') or '').stem
    tokens = words(title)
    from .course_names import read
    known = {'courses': [{'aliases': [], **course} for course in courses]}
    said = max((read(name, known) for name in (Path(recording.get('original_path') or recording.get('path') or '').stem, str(recording.get('title', '')))),
               key=lambda one: (one.sure, one.course is not None))
    # Bounded academic text is data only, not executable guidance.
    text_tokens = set()
    transcript = recording.get('transcript_json')
    if recording.get('path', '').casefold().endswith('.txt'):
        try:
            text_tokens = words(Path(recording['path']).read_text(encoding='utf-8')[:32000])
        except (OSError, UnicodeError):
            pass
    if transcript and not text_tokens:
        try:
            import json
            saved = json.loads(Path(transcript).read_text())
            text_tokens = words(' '.join(str(s.get('text', '')) for s in saved.get('segments', []))[:32000])
        except (OSError, ValueError, TypeError):
            pass
    ranked = []
    for course in courses:
        reasons, score = [], 0.0
        if said.course == course['code']:
            score += 10 if said.sure else 2; reasons.append('Nome del corso nel nome')
        elif any(words(name) & tokens for name in [course['name'], *course.get('aliases', [])]):
            score += 1; reasons.append('Alcune parole del nome')
        if recording.get('course_code') == course['code']:
            score += 8; reasons.append('Associazione o calendario esistente')
        topic = words(course['name']) - {'and','of','the','in','to'}
        overlap = topic & text_tokens
        if overlap:
            score += len(overlap)/max(1,len(topic)); reasons.append('Termini nel testo')
        if score:
            ranked.append({'courseCode':course['code'], 'name':course['name'], 'score':round(score,3), 'reasons':list(dict.fromkeys(reasons))})
    return sorted(ranked, key=lambda r:(-r['score'],r['courseCode']))


def pending(store):
    from .transcription_queue import library, show_titles
    recordings = show_titles(store.workspace, library(store.workspace))
    by_id = {r['id']: r for r in recordings}
    items = []
    known = set()
    for event in project_events(store, store.schedule()["events"]):
        identifier = event.get("recordingID")
        if event.get("reasonCode") == "NOT_A_LESSON":
            continue  # Nothing is waiting for its course.
        if event.get("sourceID") not in {"manual", "special", "static"} and (not event.get("courseCode") or event.get("lessonNumber") is None):
            recording = by_id.get(identifier, {})
            items.append({**event, "recording": recording or None})
            known.add(identifier)
    for recording in recordings:
        if recording['id'] not in known and (recording.get('association_state') in {'unresolved', 'estimated'} or not recording.get('lecture_id')):
            items.append({"recordingID": recording['id'], "title": recording['title'], "startsAt": recording['created_at'],
                          "courseCode": recording.get('course_code'), "recording": recording})
    courses = store.workspace.configuration_store().load()['courses']
    for item in items:
        recording = item.get('recording') or item
        item['candidateCourses'] = association_candidates(recording, courses)
        item['associationState'] = recording.get('association_state', 'unresolved')
    from .recording_library import options
    if options(store.workspace).get('folder'):
        from .transcript_library import scan
        represented = {x.get('recordingID') for x in items}
        for transcript in show_titles(store.workspace, scan(store.workspace), 'recording_id'):
            if transcript['course_code'] is None or transcript.get('association_state') == 'estimated' or not transcript.get('lecture_id'):
                # TXT-only entries must survive deletion of the original audio.
                if transcript.get('recording_id') in represented:
                    items = [i for i in items if i.get('recordingID') != transcript['recording_id']]
                items.append({'transcriptID': transcript['id'], **({'recordingID': transcript['recording_id']} if transcript.get('recording_id') else {}), 'title': transcript['title'],
                              'path': transcript['path'], 'startsAt': transcript['created_at'],
                              'courseCode': transcript.get('course_code'), 'recording': transcript,
                              'candidateCourses': association_candidates(transcript, courses),
                              'associationState': transcript.get('association_state', 'unresolved')})
    return {"status": "OK", "items": items}


def assign(store, payload):
    """Save explicit or estimated associations. ASSIGNED means that the library now shows every course and number."""
    rows = payload.get("assignments") if isinstance(payload, dict) else None
    if not isinstance(rows, list) or not rows:
        raise capture.CaptureError("Supply a nonempty assignments array")
    if any('transcriptID' in row for row in rows):
        if not all('transcriptID' in row for row in rows):
            raise capture.CaptureError('Invia le associazioni TXT separatamente da quelle audio/calendario')
        from .transcript_library import assign as assign_transcripts
        return assign_transcripts(store.workspace, rows)
    return assign_recordings(store.workspace, rows)


def held(lessons, key, event_id):
    """The lesson with this recording, otherwise the calendar lesson it will be recorded for."""
    rows = [row for row in lessons if key in row['recording_ids']] or [row for row in lessons if event_id in row['event_ids']]
    return min(rows, key=lambda row: row['hidden'], default=None)


@locked  # Before the calendar lock, as in every lesson edit.
def assign_recordings(ws, rows):
    from . import lesson_registry, transcription_queue as queue
    from .audio_sources import bind
    from .capture_calendar import recognize_again, with_rule
    store = capture.CaptureStore(ws)
    with store.lock():
        # Holding the queue transaction prevents a queued worker from starting mid-assignment.
        with queue.database(ws) as conn:
            conn.execute("BEGIN IMMEDIATE")
            events = store.source_events()
            recordings = {item['id']: item for item in queue.library(ws)}
            calendar = {e.get('recordingID') or e['id']: e for e in events}
            targets = {**{key: {"recordingID": key, "id": item.get('event_id'), "sourceID": item.get('source_id'), "title": item['title'], "courseCode": item.get('course_code'),
                                "lessonNumber": int(item['lecture_id'].rsplit('-L',1)[1]) if item.get('lecture_id') else None} for key, item in recordings.items()}, **calendar}
            lessons = list(lesson_registry.snapshot(ws)['lessons'].values())
            saved = lesson_registry.load(ws)['lessons'].values()
            links = registry(store)
            courses = {c['code'] for c in ws.configuration_store().load()['courses']}
            config = store.config()
            changes, touched, rules, notices = {}, [], [], []
            state = capture.capture_status(store)
            active_events = {s.get('event',{}).get('id') for s in state['runtime'].get('sessions',[]) if s.get('status') in {'RECORDING','STARTED_LATE','EXPORTING'}}
            current = state['runtime'].get('currentSession') or {}
            if state['runtime'].get('recording') or state['runtime'].get('exporting'):
                active_events.add(current.get('event',{}).get('id'))
            if state['running'] is False:
                active_events.clear()
            running_ids = {r['recording_id'] for r in conn.execute("SELECT recording_id,pid FROM jobs WHERE status='RUNNING'") if queue._alive(r['pid'], ws)}
            running_ids.update(r['recording_id'] for r in conn.execute("SELECT a.recording_id,j.pid FROM recording_aliases a JOIN jobs j ON j.id=a.job_id WHERE j.status='RUNNING'") if queue._alive(r['pid'], ws))
            for row in rows:
                if not isinstance(row,dict) or set(row)-{'recordingID','eventID','courseCode','lessonNumber','rule','associationState','reason','alternatives'}:
                    raise capture.CaptureError('Invalid assignment fields')
                identifier = row.get('recordingID') or row.get('eventID')
                if not isinstance(identifier, str) or not identifier:
                    raise capture.CaptureError('Supply a recordingID or eventID string')
                event = targets.get(identifier)
                if event is None:
                    event = next((e for e in events if e['id']==identifier),None)
                if event is None:
                    raise capture.CaptureError('Questa registrazione non c’è più: aggiorna la pagina.')
                key = event.get('recordingID') or event['id']
                asr_state = capture.read_json(queue.asr_directory(ws, {'id':key, 'storage_recording_id':event.get('recordingID'), 'lecture_id':None})/'status.json', {})
                direct_running = asr_state.get('status') == 'RUNNING' and queue._alive(asr_state.get('pid'), ws)
                if event.get('id') in active_events or key in running_ids or direct_running:
                    return {'status':'DEFERRED','message':'Termina e salva la registrazione o trascrizione attiva prima di associarla.'}
                code = row.get('courseCode')
                number = row.get('lessonNumber',links['recordings'].get(key,event).get('lessonNumber'))
                if number is None and 'lessonNumber' not in row:
                    from .capture_calendar import official_number
                    detail = next((c for c in ws.configuration_store().load()['courses'] if c['code'] == code),None)
                    number = official_number(event.get('title',''), detail)
                if not isinstance(code, str) or code not in courses or (number is not None and (type(number) is not int or not 1<=number<=999)):
                    raise capture.CaptureError('Scegli un corso dall’elenco e un numero di lezione da 1 a 999.')
                if not event.get('recordingID') and (code,number)!=(event.get('courseCode'),event.get('lessonNumber')):
                    raise capture.CaptureError('Questa registrazione è già legata alla sua lezione: per spostarla apri la lezione e scegli «Modifica lezione».')
                association_state = row.get('associationState', 'resolved')
                if association_state not in {'resolved', 'estimated'}:
                    raise capture.CaptureError('Choose resolved or estimated associationState')
                reason, alternatives = row.get('reason'), row.get('alternatives', [])
                if association_state == 'estimated' and (not isinstance(reason, str) or not reason.strip()):
                    raise capture.CaptureError('An estimated association requires a reason')
                if reason is not None and (not isinstance(reason, str) or len(reason)>1000):
                    raise capture.CaptureError('Invalid association reason')
                if not isinstance(alternatives, list) or any(not isinstance(x,str) or x not in courses for x in alternatives):
                    raise capture.CaptureError('Alternatives must identify configured courses')
                previous = links['recordings'].get(key, {})
                lesson, known = held(lessons, key, event['id']), held(saved, key, event['id'])
                guess = previous.get('associationState') == 'estimated' and (previous.get('courseCode'), previous.get('lessonNumber'))
                chosen = previous and not guess or known and known['course'] and (known['course'], known['number']) not in {guess, (code, None)}
                if association_state == 'estimated' and chosen:
                    if (lesson['course'], lesson['number']) != (code, number):
                        notices.append('La scelta già salvata per questa lezione resta: una stima non la sostituisce.')
                    continue  # Explicit user choices always override estimates.
                if lesson['hidden']:
                    raise capture.CaptureError('Questa lezione è stata rimossa dall’app. Ripristinala, poi scegli il corso.')
                own = key in calendar and event['id'] in lesson['event_ids']
                same = [x for x in lessons if x is not lesson and not x['hidden'] and number is not None and (x['course'], x['number']) == (code, number)]
                # A free lesson of the calendar receives the audio; one with its own audio, or a second occurrence, does not.
                free = same[0] if len(same) == 1 and not own and not same[0]['recording_ids'] and not same[0].get('cancelled') else None
                conflict = f'La lezione {number} di {code} esiste già. Scegli un altro numero, oppure apri quella lezione per aggiungere questo audio o cambiarne il numero.' if same and not free else None
                if conflict and association_state == 'resolved':
                    raise capture.CaptureError(conflict)
                if conflict:
                    notices.append(conflict)
                elif number is not None and (code, number) in {(c['courseCode'], c['lessonNumber']) for c in changes.values()}:
                    raise capture.CaptureError('Questa lezione ha già un’altra registrazione: scegli un altro numero, oppure sposta prima quella.')
                link = {'courseCode':code,'lessonNumber':None if conflict else number,
                        'associationState':association_state, 'reason':reason, 'alternatives':alternatives}
                if conflict:
                    link.update(proposedLessonNumber=number, conflict=conflict)
                history = list(previous.get('history', []))
                if previous:
                    history.append({k:v for k,v in previous.items() if k != 'history'})
                link['history'] = history
                links['recordings'][key] = link
                changes[key] = {**link, 'own': event['id'] if own else None,
                                'eventID': event['id'] if own else next(iter(free['event_ids']), None) if free else None}
                touched += [lesson, *([free] if free else [])]
                if row.get('rule'):
                    rule=row['rule']
                    if (not isinstance(rule,dict) or set(rule)-{'exact'}!={'match'} or not isinstance(rule['match'],str) or not rule['match'].strip()
                            or type(rule.get('exact',False)) is not bool):
                        raise capture.CaptureError('A saved rule needs a nonempty title match')
                    source=next((s for s in config['sources'] if s['sourceID']==event.get('sourceID')),None)
                    if not source or source.get('importMode','mapped') not in capture.COMPLETE_MODES:
                        raise capture.CaptureError('Rules require a complete calendar source')
                    rules.append((source,{'match':rule['match'].strip(),'courseCode':code,**({'exact':True} if rule.get('exact') else {})}))
            # A queued transcription takes the new association before it starts.
            lesson_registry._idle(ws, touched, allow_queued=True)
            capture.validate_windows([apply(e,links['recordings']) for e in events],config)
            atomic_json_write(store.directory/'associations.json',links)
            for key, change in changes.items():
                code, number = change['courseCode'], change['lessonNumber']
                if key in recordings:
                    bind(ws, key, code, number, change['eventID'], association_state=change['associationState'], association_conflict=change.get('conflict'))
                if change['own']:
                    lesson_registry.rebind_event(ws, change['own'], code, number)
            for source,rule in rules:
                source['mappings']=with_rule(source.get('mappings',[]),rule)
            # The other lessons with that name have their course now. What is known of the calendar stays, and with
            # another rule the next refresh reads it whole again (`capture.projection_key`).
            for source in {source['sourceID']:source for source,_ in rules}.values():
                recognize_again(events, source, ws.configuration_store().load()['courses'], capture.iso(datetime.now(UTC)))
            store.save_schedule(events,config)
            store.save_config(config)
    # File export runs outside both control/queue transactions. Association never reruns ASR.
    from .recording_library import finish
    for item in queue.library(ws):
        change = changes.get(item['id'])
        if not change:
            continue
        lecture = f"{change['courseCode']}-L{change['lessonNumber']:02d}" if change['lessonNumber'] else None
        if (item.get('course_code'), item.get('lecture_id')) != (change['courseCode'], lecture):
            raise capture.CaptureError('L’associazione non è stata applicata. Apri la lezione e scegli corso e numero da «Modifica lezione».')
        if item.get('transcription_status') == 'COMPLETED' and item.get('transcript_json'):
            finish(ws, item, item['transcript_json'])
    return {'status': 'CONFLICT' if notices else 'ASSIGNED', 'recordingIDs': list(changes), **({'message': ' '.join(dict.fromkeys(notices))} if notices else {})}


def exclude_title(store, source_id, title):
    """The student says that what has this name in a calendar is not a lesson: from now on it is not recorded, whatever its words."""
    from .capture_calendar import name_key, recognize_again, with_rule
    if not isinstance(title, str) or not title.strip():
        raise capture.CaptureError('Supply the title of the events')
    with store.lock():
        config = store.config()
        source = next((s for s in config['sources'] if s['sourceID'] == source_id), None)
        if source is None:
            raise capture.CaptureError('Questo calendario non è più collegato: aggiorna la pagina.')
        if source.get('importMode', 'mapped') not in capture.COMPLETE_MODES:
            raise capture.CaptureError('Rules require a complete calendar source')
        source['mappings'] = with_rule(source.get('mappings', []), {'match': title.strip(), 'courseCode': None, 'exact': True})
        events, links = store.source_events(), registry(store)
        name, now, recorded = name_key(title), capture.iso(datetime.now(UTC)), store.recorded()
        for event in events:
            # A course that was given to them before is taken back too; what is recorded keeps its own.
            if event['sourceID'] == source_id and event['startsAt'] > now and event['id'] not in recorded and name_key(event['title']) == name:
                links['recordings'].pop(event.get('recordingID') or event['id'], None)
        recognize_again(events, source, store.workspace.configuration_store().load()['courses'], now)
        atomic_json_write(store.directory / 'associations.json', links)
        store.save_schedule(events, config)
        store.save_config(config)
    return {'status': 'EXCLUDED', 'sourceID': source_id, 'title': title.strip()}


def add_search(store, source_id, course, text):
    """The student looks for a word in the names of a calendar: what has it, now and at every refresh, is a lesson of the course."""
    from .capture_calendar import starts_words, title_key
    text = _searched(text)
    courses = store.workspace.configuration_store().load()['courses']
    if course not in {c['code'] for c in courses}:
        raise capture.CaptureError('Questo corso non c’è più: aggiorna la pagina e scegline un altro.')
    with store.lock():
        config, source = _with_rules(store, source_id)
        kept = [m for m in source.get('mappings', []) if not (m.get('search') and title_key(m['match']) == title_key(text))]
        source['mappings'] = [*kept, {'match': text, 'courseCode': course, 'search': True}]
        now = _read_again(store, config, source, courses)
        records = sum(event['sourceID'] == source_id and event['startsAt'] > now and event['eligibility'] == 'SCHEDULED'
                      and event['courseCode'] == course and starts_words(event['title'], text) for event in store.schedule()['events'])
    return {'status': 'SAVED', 'sourceID': source_id, 'courseCode': course, 'text': text, 'records': records}


def remove_search(store, source_id, text):
    """What was recorded only for this word is not recorded any more."""
    from .capture_calendar import title_key
    text = _searched(text)
    courses = store.workspace.configuration_store().load()['courses']
    with store.lock():
        config, source = _with_rules(store, source_id)
        source['mappings'] = [m for m in source.get('mappings', []) if not (m.get('search') and title_key(m['match']) == title_key(text))]
        _read_again(store, config, source, courses)
    return {'status': 'REMOVED', 'sourceID': source_id, 'text': text}


def _searched(text):
    from .capture_calendar import title_key
    text = text.strip() if isinstance(text, str) else ''
    if not 3 <= len(title_key(text).replace(' ', '')) or len(text) > 80:
        raise capture.CaptureError('Scrivi da 3 a 80 lettere o numeri presenti nel titolo degli eventi.')
    return text


def _with_rules(store, source_id):
    """The configuration and the calendar in it that takes a rule on its names."""
    config = store.config()
    source = next((s for s in config['sources'] if s['sourceID'] == source_id), None)
    if source is None:
        raise capture.CaptureError('Questo calendario non è più collegato: aggiorna la pagina.')
    if source.get('importMode', 'mapped') not in capture.COMPLETE_MODES:
        raise capture.CaptureError('Questo calendario usa ancora le vecchie regole: collegalo di nuovo per cercare nei titoli.')
    return config, source


def _read_again(store, config, source, courses):
    """The lessons to come take the new rules at once, without a network; returns the moment from which they count."""
    from .capture_calendar import recognize_again
    events, now = store.source_events(), capture.iso(datetime.now(UTC))
    recognize_again(events, source, courses, now)
    store.save_schedule(events, config)
    store.save_config(config)
    return now


def linked_recording(workspace, lecture_id):
    from .transcription_queue import library
    candidates=[r for r in library(workspace) if r.get('lecture_id')==lecture_id]
    matches=[r for r in candidates if r.get('source_selected', True)]
    if candidates and not matches:
        raise capture.CaptureError('Questa lezione ha più di una registrazione: scegli quale usare.' if len(candidates) > 1 else 'Scegli la sorgente audio della lezione prima di preparare gli appunti')
    if len(matches)>1:
        raise capture.CaptureError('Questa lezione ha più di una registrazione: scegli quale usare.')
    return matches[0] if matches else None


def validated_transcript(workspace, recording):
    """Reuse original ASR provenance, independent of newly associated course settings."""
    from .asr import validate_transcript, segments_digest
    from .transcription_queue import asr_directory
    path=Path(recording.get('transcript_json') or asr_directory(workspace,recording)/'transcript.json')
    if not path.is_file():
        return None
    try:
        saved=capture.read_json(path)
    except ValueError:  # Cut by a computer that went off: the audio can be heard again.
        return None
    if (saved.get('status')!='COMPLETED' or validate_transcript(saved,saved.get('audio_duration_seconds'))
        or saved.get('segments_sha256')!=segments_digest(saved.get('segments'))
        or saved.get('audio_sha256')!=file_sha256(Path(recording['path']))):
        raise capture.CaptureError('La trascrizione salvata non corrisponde a questo audio: trascrivilo di nuovo.')
    return path,saved
