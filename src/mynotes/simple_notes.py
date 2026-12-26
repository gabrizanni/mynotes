"""One joint writing response; local layout starts no reviewer."""
from copy import deepcopy
from dataclasses import asdict, replace
import json
from pathlib import Path
import re
import subprocess
from .generation_budget import ANSWER_SECONDS, invocation_timeout
from .providers import (ProviderAnswerError, ProviderCancelledError, ProviderEndlessError, ProviderError, ProviderResponse, ProviderTimeoutError, ProviderUnavailableError, _decode_agy, _prompt, _save_attempt, failure_type,
    _normalize_transport_notes, _stage_agy_context, _stage_agy_writer, _jsonl_events,
    agy_writer_environment, _reported_settings)
from .execution import AttemptStart, prevent_idle_sleep
from .note_repair import has_text
from .utils import file_sha256


def derive_coverage(request, result):
    """Keep cited coverage, or the declared lecture ledger, without a semantic audit."""
    evidence=[source['id'] for source in request.source_pack['evidence'] if source['id'].startswith(('S','H','W'))]
    for row in result['lessons']:
        # A joint request holds the sources of every selected lesson.
        own=(request.batch_context.get('lesson_evidence') or {}).get(row['lecture_id'],evidence)
        note=row['notes']
        original=note['evidence_coverage']
        used={i for block in note['blocks'] for i in block.get('evidence_ids',[])}
        aliases={c['canonical_slide_id']:c['evidence_id'] for c in request.batch_context.get('ownership',[])}
        declared={aliases.get(c['canonical_slide_id'],c['canonical_slide_id']):c for c in result.get('organization',[])
                  if c.get('owner')==row['lecture_id']}
        lecture_scope=request.style.get('slide_scope')=='lecture'
        if lecture_scope:
            used|={i for i,c in declared.items() if c['status'] in {'taught','supplement'}}
        note['evidence_coverage']=[{'evidence_id':source,
            'disposition':'used' if source in used else 'uncertain',
            'reason':'Derived from explicit block citations; not semantic certification.' if source in used else
                     'Not explicitly cited in this lesson; substantive coverage is checked separately.'}
            for source in evidence if source in own]
        if lecture_scope:
            for entry in note['evidence_coverage']:
                choice=declared.get(entry['evidence_id'])
                if not choice:continue
                entry.update(disposition='excluded' if choice['status']=='pending' else 'used',
                    reason='Writer editorial ledger, not an additional semantic audit: '+choice['reason'])
        # A returned ledger stands; only the sources it leaves out are derived.
        returned={entry['evidence_id'] for entry in original}
        note['evidence_coverage']=original+[entry for entry in note['evidence_coverage'] if entry['evidence_id'] not in returned]


def usable_answer(results):
    """The last complete structured answer, even when the provider then failed.

    A quota or network error after the final object does not undo the text that
    was already written and paid for. An object cut before its end is never patched.
    """
    for result in reversed(results):
        try:
            notes=_decode_agy(result)
        except (ProviderError,ValueError):
            text=result.get('response')
            notes=_wrapped_answer(text) or _wrapped_answer(_escaped(text))
        if notes and not isinstance(result.get('structured_output'),dict):
            notes=_latex(notes)
        if notes and has_text(notes.get('lessons')):
            return notes,result
    return None


_WHOLE=re.compile(r'\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4})')
_NAMED=re.compile(r'"\w+"\s*:')
_ENDS={'{':re.compile(r'"\s*(?:\}|,\s*"\w+"\s*:)'),'[':re.compile(r'"\s*(?:\]|,\s*["{\[])')}


def _escaped(text):
    """An object typed by hand, with the backslashes and the quotes the model forgot to escape. No word changes.

    One brace forgotten at the end of a list is put back too, or the bracket of a list that ends where the next name
    begins. A second one would be a guess.
    """
    if not isinstance(text,str) or '{' not in text:return None
    result,around,begun,forgotten,position=[],[],None,False,text.index('{')
    while position<len(text):
        character=text[position];step=1
        if begun is None:
            if character in '{[':around.append(character)
            elif character in '}]':
                if character==']' and around[-2:]==['[','{'] and not forgotten:
                    forgotten=True;result.append('}');around.pop()
                around=around[:-1]
            elif character=='"':
                begun=position
                if around[-1:]==['['] and not forgotten and _NAMED.match(text,position):
                    comma=next((i for i in reversed(range(len(result))) if not result[i].isspace()),0)
                    if result[comma]==',':
                        forgotten=True;result.insert(comma,']');around.pop()
        elif character=='\\':
            whole=_WHOLE.match(text,position)
            character=whole[0] if whole else '' if text[position+1:position+2]=="'" else '\\\\'
            step=len(whole[0]) if whole else 1
        elif character=='"':
            name=_NAMED.match(text,begun)
            if name and name[0].index('"',1)+begun==position or around and _ENDS[around[-1]].match(text,position):begun=None
            else:character='\\"'
        result.append(character);position+=step
    return ''.join(result)


# In JSON "\frac" with one backslash is a form feed and "rac": valid, and the formula is lost.
_COMMAND=re.compile('[\x08\x0c](?=[A-Za-z])|\t(?=(?:heta|imes|ext[a-z]*|o|au|ilde|anh?|op|frac|riangleq?|herefore)(?![A-Za-z]))'
                    '|\r(?=(?:ho|ight[a-z]*|angle|ceil|floor|m|vert|Vert)(?![A-Za-z]))')
_NEWLINE=re.compile('\n(?=(?:abla|eq|u|ot|otin|eg|exists|mid|parallel)(?![A-Za-z]))')
_LETTER={'\x08':r'\b','\x0c':r'\f','\t':r'\t','\r':r'\r','\n':r'\n'}


def _latex(value,key=None):
    if isinstance(value,dict):return {name:_latex(item,name) for name,item in value.items()}
    if isinstance(value,list):return [_latex(item,key) for item in value]
    if not isinstance(value,str):return value
    letter=lambda match:_LETTER[match[0]]
    value=_COMMAND.sub(letter,value)
    if key=='expression':return _NEWLINE.sub(letter,value)
    return re.sub(r'\$[^$]{1,300}\$',lambda formula:_NEWLINE.sub(letter,formula[0]),value)


def _wrapped_answer(text):
    """The complete answer inside prose or a Markdown fence, or None. A cut object never matches."""
    decoder,position,found=json.JSONDecoder(strict=False),0,None
    while isinstance(text,str) and (start:=text.find('{',position))>=0:
        try:
            value,position=decoder.raw_decode(text,start)
        except ValueError:
            position=start+1
            continue
        if isinstance(value,dict) and value.get('lessons'):
            found=value
    return found


def _completion(args,error):
    def text(value):return value.decode(errors='replace') if isinstance(value,bytes) else value or ''
    return subprocess.CompletedProcess(args,None,text(getattr(error,'output','')),text(getattr(error,'stderr','')))


def certified(record, request):
    if record.get('requested')!=asdict(request.requested):
        raise ProviderError('Joint writing requested settings changed')
    answer=usable_answer([e['result'] for e in _jsonl_events(record.get('stdout') or '')
                          if e.get('event')=='result' and isinstance(e.get('result'),dict)])
    if answer is None:
        raise ProviderError('Joint writing transport has no complete answer')
    return _normalize_transport_notes(answer[0],request.response_schema,provider='agy')


def project(request, notes, *, access=None, preview_sheets=None, eligible_pages=None):
    """Recover explicit metadata, then use the common figure/layout assembler."""
    from .source_organization import reconcile
    from .note_assembly import compile_notes
    from .review_points import collecting, tolerant
    # Notebook cells and document paragraphs are sources, not pages to assign.
    if eligible_pages is None:
        eligible_pages={row['evidence_id'] for row in request.batch_context['ownership']}
    result=deepcopy(notes)
    derive_coverage(request,result)
    notices=[]
    from .source_inspection import register,validate
    register(result,request,access)
    if access is not None:
        with collecting(tolerant()) as points:
            validate(result,request,access,preview_sheets or [])
            notices+=points
            points.clear()
    rows={row['evidence_id']:row['canonical_slide_id'] for row in request.batch_context['ownership']}
    aliases={canonical:identifier for identifier,canonical in rows.items()}
    organization=[{**choice,'canonical_slide_id':aliases.get(choice['canonical_slide_id'],choice['canonical_slide_id'])}
                  for choice in result.get('organization',[])]
    parts=[{'lecture_id':row['lecture_id'],'blocks':row['notes']['blocks'],
            'organization_delta':[c for c in organization if c['owner']==row['lecture_id']]}
           for row in result['lessons']]
    parts=reconcile(parts,request,eligible_pages=eligible_pages)
    result['organization']=[c for part in parts for c in part['organization_delta']]
    decisions={v['evidence_id']:v for row in result['lessons'] for v in row['notes']['visual_decisions']}
    for row in result['lessons']:
        for visual in row['notes']['visual_decisions']:visual.pop('content_kind',None)
    with collecting(tolerant()) as points:
        result=compile_notes(request,result,decisions)
        notices+=points
        points.clear()
    if notices:
        from .note_assembly import attach_comments
        for row in result['lessons']:
            from .progressive_review import digest
            ids={i for b in row['notes']['blocks'] for i in b.get('evidence_ids',[])}
            owned={c['canonical_slide_id'] for c in result['organization'] if c['owner']==row['lecture_id']}
            applicable=[]
            for notice in notices:
                if notice.get('evidence_id') not in ids|owned:continue
                if notice['evidence_id'] not in ids and row['notes']['blocks']:
                    notice={**notice,'block_sha256':digest(row['notes']['blocks'][0])}
                applicable.append(notice)
            attach_comments(row['notes'],applicable)
    if request.requested.quality=='standard':
        from .progressive_review import risks,digest
        from .note_assembly import attach_comments
        evidence={row['id']:row for row in request.source_pack['evidence']}
        for row in result['lessons']:
            for block in row['notes']['blocks']:
                selected=risks(block,evidence,request.style,'standard',policy=5)
                if 'source_uncertainty' in selected:
                    attach_comments(row['notes'],[{'block_sha256':digest(block),'issue_code':'source_uncertainty',
                        'reason':'Qui la trascrizione è incerta: riascolta questo punto della registrazione prima di fidarti.'}])
    result['organization']=[{**c,'canonical_slide_id':rows.get(c['canonical_slide_id'],c['canonical_slide_id'])} for c in result['organization']]
    return result


def previews(request):
    """Bounded contact sheets for selection; never certify a full inspection."""
    from PIL import Image,ImageOps,ImageDraw
    from .writing_request import explained_before
    batch=request.batch_context or {};sheets=[]
    # A slide explained in an earlier lesson has its figure there; its own image can still be opened.
    done={i for pages in explained_before(batch).values() for i in pages}-set(batch.get('required_visual_ids') or []) if batch.get('lessons') else set()
    visuals=[v for v in request.source_pack.get('visuals',[]) if v['evidence_id'] not in done]
    for offset in range(0,len(visuals),12):
        members=visuals[offset:offset+12]
        sheet=Image.new('RGB',(1200,900),'white');draw=ImageDraw.Draw(sheet)
        for index,visual in enumerate(members):
            with Image.open(visual['image_path']) as source:
                thumb=ImageOps.contain(source.convert('RGB'),(390,190))
            x=(index%3)*400;y=(index//3)*225
            sheet.paste(thumb,(x,y+22));draw.text((x+6,y+4),visual['evidence_id'],fill='black')
        path=request.run_dir/f'preview-{offset//12:03d}.png';sheet.save(path)
        sheets.append({'path':str(path),'image_path':str(path),'sha256':file_sha256(path),'members':[
            {'evidence_id':v['evidence_id'],'source_sha256':file_sha256(Path(v['image_path']))} for v in members]})
    return sheets


def generate(request):
    from .agy_progressive import observed_access, stage_images
    request=stage_images(request)
    root=request.run_dir;root.mkdir(parents=True,exist_ok=True)
    _stage_agy_writer(root,text=True)
    sheets=previews(request)
    request=replace(request,batch_context={**request.batch_context,'preview_sheets':sheets})
    access=[];said={}
    def observe(event):
        row=observed_access(event,root)
        if row:access.append(row)
        step=event.get('step_update') or {}
        if step.get('step_type')=='agent_response' and isinstance(step.get('text_delta'),str):
            place=step.get('step_index')
            said[place]=said.get(place,'')+step['text_delta']
            if repeats(said[place]):
                raise ProviderEndlessError('The answer went on repeating the same words')
    return _single(request,_stage_agy_context(request,root),sheets,access,observe)


def repeats(text):
    """True when the last lines come back again and again: the model is in a loop and will not reach the end."""
    return len(text)>=1200 and text.count(text[-300:],-6000)>=4


def _single(request,context,sheets,access,observe):
    """One source-bounded writing pass, matching the simple reference workflow."""
    from .agy_parts import run_session
    from .agy_progressive import command
    args=command(request,request.response_schema,request.run_dir/'joint-provider.log')
    started=AttemptStart();completed=None;answers=[]
    def accept(envelope):
        answers.append(envelope)
        return None
    try:
        try:
            with prevent_idle_sleep():
                completed=run_session(args,_prompt(request,context=context),accept,cwd=str(request.run_dir),
                    env=agy_writer_environment(),on_event=observe,total_seconds=invocation_timeout(request.timeout_seconds),
                    abort_errors=False,log_file=request.run_dir/'joint-provider.log',
                    answer_seconds=ANSWER_SECONDS*max(1,len((request.batch_context or {}).get('lessons') or [])))
        except ProviderCancelledError:
            raise
        except (ProviderError,subprocess.TimeoutExpired) as error:
            # A session that fails after its final object has still written it.
            if usable_answer(answers) is None:
                said=_completion(args,error).stderr.strip()
                late=isinstance(error,subprocess.TimeoutExpired)
                if not late and (type(error) is not ProviderError or not said):raise
                known=(ProviderTimeoutError(f'No complete answer within {error.timeout:.0f} seconds; what arrived is saved') if late else
                       failure_type(said)(f'{error}: {said[:500]}'))  # Agy stopped before opening its stream.
                known.output,known.stderr=error.output,error.stderr
                raise known from error
            completed=_completion(args,error)
        answer=usable_answer(answers)
        if answer is None:
            detail=str((answers[-1].get('error') if answers else '') or 'no result')[:500]
            if 'invalid model selection' in detail:
                # Agy checks the name before any model call, so nothing was spent.
                raise ProviderUnavailableError(f'Agy no longer offers the model "{request.requested.model}". '
                    'Choose another model in the settings and try again: nothing was spent.')
            message='Joint writer returned no complete answer; saved without regeneration: '+detail
            raise (failure_type(detail) if not answers or answers[-1].get('error') else ProviderAnswerError)(message)
        notes=_normalize_transport_notes(answer[0],request.response_schema,provider='agy')
        attempt=_save_attempt(request,command=args,completed=completed,started=started,
            envelope={'transport':'agy_joint_v1',# An error after the chosen answer may have cut the last topics.
                'status':(answer[1].get('status') or 'UNKNOWN') if answer[1] is answers[-1] else 'ERROR_AFTER_ANSWER','source_access':access,'preview_sheets':sheets})
        model,effort=_reported_settings(answers)
        return ProviderResponse(notes,'agy',model,effort,answer[1].get('usage') or {},str(attempt))
    except BaseException as error:
        if hasattr(error,'output'):completed=_completion(args,error)
        _save_attempt(request,command=args,completed=completed,started=started,error=str(error),
            envelope={'transport':'agy_joint_v1','status':'ERROR','source_access':access,'preview_sheets':sheets})
        raise
