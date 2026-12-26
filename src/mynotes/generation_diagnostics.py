"""Independent local checks, reported together without editing source content."""
from .evidence_refs import normalize_references, EvidenceReferenceError


def recap_language_defects(response, plan, lectures, maps):
    """Flag only strongly English long recaps when Italian was requested.

    Conservative local diagnostic, not general language or semantic detection.
    Short, mixed or uncertain passages require actual editorial review.
    """
    import re
    from .batch import _remap_notes
    wanted = plan['style'].get('recap_language', 'it')
    if wanted == 'same_as_notes':
        wanted = (plan.get('course') or {}).get('languages', {}).get('notes', 'en')
    if wanted != 'it':
        return []
    english = set('the this these those which that within through between without while where whose their them both rather however although therefore'.split())
    italian = set('il lo la gli le dei degli delle nel nella nelle che questo questa questi queste per della sono viene perché quindi tuttavia attraverso'.split())
    # A short recap is only pointed out, never a reason to stop, so fewer signs are enough.
    advice = plan.get('progressive_protocol') == 3
    if advice:
        english |= set('and is of they can are with from how into'.split())
        italian |= set('e di è un una con non si al alla dal dei come sono più ma'.split())
    least, signs = (20, 4) if advice else (60, 12)
    defects = []
    for row in response.notes.get('lessons', []):
        lecture = row.get('lecture_id')
        if lecture not in lectures:
            continue
        notes = _remap_notes(row['notes'], maps[lecture])
        for index, block in enumerate(notes.get('blocks', [])):
            if block.get('kind') != 'recap':
                continue
            words = re.findall(r'\b\w+\b', block.get('text', '').casefold())
            en = sum(w in english for w in words); it = sum(w in italian for w in words)
            if len(words) >= least and en >= signs and en >= 4 * max(1, it):
                defects.append({'lecture_id': lecture, 'path': f'blocks[{index}]',
                    'evidence_id': next(iter(block['evidence_ids']), None),
                    'reason': 'The long recap is strongly English while the saved recap language is Italian; translate only this recap, preserving its supported facts.'})
    return defects


def group_defects(response,plan,lectures,maps):
    from .batch import _remap_notes
    defects=[]
    valid={value for mapping in maps.values() for value in mapping.values()}
    try:
        normalized,_=normalize_references(response.notes,valid)
    except EvidenceReferenceError as error:
        return [{'phase':'REFERENCES',**row} for row in error.defects]
    entries=normalized.get('lessons',[])
    for row in entries:
        lecture=row.get('lecture_id')
        if lecture not in lectures:continue
        notes=_remap_notes(row.get('notes',{}),maps[lecture]);pack=plan['packs'][lecture]
        evidence={r['id']:r for r in pack['evidence']}
        for i,block in enumerate(notes.get('blocks',[])):
            foreign=[]
            for identifier in block.get('evidence_ids',[]):
                canonical=evidence.get(identifier,{}).get('canonical_slide_id')
                choice=plan['ownership'].get(canonical,{})
                if choice.get('owner') and choice['owner']!=lecture:
                    foreign.append({'evidence_id':identifier,'owner':choice['owner']})
            # Cross-lesson citations are legal in summaries of any length.
            # Substantive coverage and linked-use support are checked by batch.
    return defects


def speaker_warning(pack,focus):
    if focus!='professor':return None
    turns=[e for e in pack.get('evidence',[]) if e.get('id','').startswith('T')]
    roles=[str(e.get('speaker_role','UNKNOWN')).upper() for e in turns]
    if 'PROFESSOR' not in roles or any(role not in {'PROFESSOR','STUDENT'} for role in roles):
        return {'code':'PROFESSOR_NOT_ISOLATED','message':'La trascrizione non distingue tutte le voci: negli appunti possono esserci parole degli studenti.'}
    return None


def source_read_audit(stdout):
    """Read recorded tool events, deduplicating event replay but not real reads."""
    import json
    events=[];seen_events=set();reads={};repeated=[]
    for line in stdout.splitlines():
        try:event=json.loads(line)
        except ValueError:continue
        if not isinstance(event, dict):continue
        step=event.get('step_update',{})
        if not isinstance(step, dict):continue
        if step.get('state')!='DONE' or step.get('tool_name') not in {'view_file', 'read_file'}:continue
        identity=(step.get('conversation_id'),step.get('step_index'))
        if identity in seen_events:continue
        seen_events.add(identity)
        info=step.get('tool_info',{})
        if not isinstance(info, dict):continue
        parameters=info.get('parameters',{})
        key=json.dumps(parameters,sort_keys=True)
        row={'step_index':step.get('step_index'),'parameters':parameters,'reported_output':step.get('tool_info',{}).get('output'),
             'duration_seconds':step.get('duration_seconds')}
        events.append(row)
        if key in reads:repeated.append({'first_step':reads[key],'repeat_step':step.get('step_index'),'parameters':parameters})
        else:reads[key]=step.get('step_index')
    return {'view_file_calls':len(events),'unique_requests':len(reads),'exact_repeat_calls':len(repeated),'reads':events,'repeats':repeated,
            'observability':'recorded_stream_tool_events' if events else 'no_read_events_exposed; zero_observed_is_not_zero_actual',
            'interpretation':'Exact repeated parameters are measurable; overlapping ranges may be needed after truncated responses.'}
