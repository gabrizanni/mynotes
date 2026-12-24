"""Candidate-only batch documents, composed from validated structured notes."""
from contextlib import ExitStack
import json
from pathlib import Path
from zipfile import is_zipfile

from .utils import atomic_json_write,file_sha256
from .publication import (PublicationError,_load_candidate,_new_document,_replace_or_append,
                          _docx_structure,_render_and_validate,word_renderer_hash,build_word_candidate)
from .configuration import effective_style
from .review_points import collecting,drain,summary
from .workflow import _course,_generation_lock


def changed_by_user(row):
    """A Word that still opens but is no longer the one MyNotes wrote."""
    path=Path(row['path'])
    return path.is_file() and file_sha256(path)!=row['sha256'] and is_zipfile(path)


def usable(row):
    """A changed Word is the user's and stays delivered; only a missing or broken one is built again."""
    path=Path(row['path'])
    return path.is_file() and (file_sha256(path)==row['sha256'] or is_zipfile(path))


def edited_elsewhere(workspace,lectures,files):
    """Say where the user's changed Word is when this delivery has another one."""
    delivered={row['path'] for row in files};notices=[]
    for lecture in lectures:
        for receipt in sorted((workspace.runs_dir/lecture/'word').glob('*.validation.json')):
            try:saved=json.loads(receipt.read_text());row={'path':saved['candidate'],'sha256':saved['candidate_hash']}
            except (OSError,ValueError,KeyError,TypeError):continue
            if row['path'] not in delivered and changed_by_user(row):
                notices.append({'lecture_id':lecture,'code':'edited_word_kept','reason':
                    f"Avevi modificato il Word di questa lezione: la tua versione è rimasta in {row['path']}. Quello nuovo è un altro file."})
    return notices


@collecting()
def build_batch_documents(workspace,batch_id,*,mode='both'):
    from .batch import load_batch_manifest,_candidate_digest
    if mode not in {'standalone','cumulative','both'}:raise PublicationError('Unknown batch document mode')
    manifest=load_batch_manifest(workspace,batch_id);lessons=[l for l in manifest['lectures'] if l not in manifest.get('unwritten',{})]
    root=workspace.runs_dir/'_batches'/batch_id
    with ExitStack() as locks:
        for lesson in lessons:locks.enter_context(_generation_lock(workspace,lesson))
        # Validate all inputs before creating any partial delivery.
        rows=[]
        from .batch_recovery import batch_status
        ready=batch_status(workspace,batch_id)
        if not all(r['content_validated'] for r in ready['lessons'] if r.get('lecture_id') not in manifest.get('unwritten',{})):
            raise PublicationError('All batch lessons need validated candidates before a complete delivery can be built')
        for lesson in lessons:
            candidate,pack=_load_candidate(workspace,lesson)
            if candidate.get('batch_id')!=batch_id:raise PublicationError('Candidate belongs to a different batch')
            rows.append((lesson,candidate,pack))
        sources={l:file_sha256(workspace.runs_dir/l/'lecture_notes.candidate.json') for l,_,_ in rows}
        configuration=workspace.configuration_store().load();course=_course(configuration,manifest['course_code'])
        from .memory import candidate_style
        profile=candidate_style(configuration,manifest['course_code'],{'effective_style':manifest.get('style')})
        course['languages'] = manifest.get('course', {}).get('languages', course['languages'])
        # Publishing marks the candidate file: only its content decides whether a delivery is still right.
        content={l:_candidate_digest(workspace.runs_dir/l/'lecture_notes.candidate.json') for l in sources}
        key=__import__('hashlib').sha256(json.dumps({'sources':content,'renderer':word_renderer_hash(),'mode':mode,
            'course':course,'style':profile,'builder':file_sha256(Path(__file__))},sort_keys=True).encode()).hexdigest()
        output=root/'documents'/key;index=output/'index.json'
        cached=json.loads(index.read_text()) if index.exists() else {'files':[]}
        kept={(r['kind'],r.get('lecture_id')):r for r in cached['files'] if usable(r)}
        if kept and len(kept)==len(cached['files']):
            return {**cached,'reused':True}
        output.mkdir(parents=True,exist_ok=True);files=[];points=list(cached.get('review_points',[]))
        if mode in {'standalone','both'}:
            for lesson,_,_ in rows:
                if ('standalone',lesson) in kept:files.append(kept['standalone',lesson]);continue
                built=build_word_candidate(workspace,lesson,mode='standalone',timeout_seconds=300)
                points+=built.get('review_points',[])
                files.append({'kind':'standalone','lecture_id':lesson,'path':built['candidate'],'sha256':built['candidate_hash'],
                              'validation':str(Path(built['candidate']).with_suffix('.validation.json'))})
        if ('cumulative',None) in kept:files.append(kept['cumulative',None])
        elif mode in {'cumulative','both'}:
            document=_new_document(course,profile)
            for lesson,candidate,pack in rows:
                _replace_or_append(document,candidate['notes'],pack,language=course.get('languages',{}).get('notes','en'),
                                   recap_language=profile.get('recap_language','it'))
                points+=drain(lesson)
            path=output/f"{manifest['course_code']}-L{lessons[0].rsplit('L',1)[1]}-L{lessons[-1].rsplit('L',1)[1]}.candidate.docx"
            document.save(path);structure={}
            for lesson,candidate,pack in rows:
                notes=candidate['notes'];blocks=notes.get('blocks',[])
                structure[lesson]=_docx_structure(path,lesson,sum(v.get('decision')=='include' for v in notes.get('visual_decisions',[])),
                    bool(notes.get('formula') or notes.get('formulas') or any(b.get('kind')=='formula' for b in blocks)),
                    [b['rows'] for b in blocks if b.get('kind')=='table'] if blocks else ([notes['table']] if notes.get('table') else []))
            render=_render_and_validate(path,output/'render',timeout_seconds=900)
            points+=drain()
            validation={'mode':'cumulative','candidate':str(path),'candidate_hash':file_sha256(path),'source_candidates':sources,
                        'renderer_hash':word_renderer_hash(),'structure':structure,'render':render,'published':False}
            atomic_json_write(path.with_suffix('.validation.json'),validation)
            files.append({'kind':'cumulative','path':str(path),'sha256':file_sha256(path),'validation':str(path.with_suffix('.validation.json'))})
        if any(file_sha256(workspace.runs_dir/l/'lecture_notes.candidate.json')!=h for l,h in sources.items()):
            raise PublicationError('Input candidate changed during build')
        receipt={'batch_id':batch_id,'status':'WORD_CANDIDATES_READY','mode':mode,'source_candidates':sources,
                 'renderer_hash':word_renderer_hash(),'files':files,'review_points':summary(points),'provider_invoked':False,'published':False,'reused':False}
        atomic_json_write(index,receipt)
        return {**receipt,'index':str(index)}
