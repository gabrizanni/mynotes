"""Truthful full/preview evidence for the simple joint transport."""
from pathlib import Path
import re
from .note_repair import UNSTATED
from .utils import file_sha256
from .providers import ProviderError
from .review_points import UNOPENED_FIGURE, degrade


def register(notes, request, access):
    """The figure register of a short answer: what is placed and what was opened.

    Claude Code does not report the files it opens. There a placed figure stands
    for the writer's own statement, as `inspected` did in the older answers.
    """
    visuals = {v['evidence_id']: Path(v['image_path']) for v in request.source_pack.get('visuals', []) if v.get('image_path')}
    seen = {row['sha256'] for row in access or []}
    for row in notes['lessons']:
        note = row['notes']
        placed = {block.get('visual_id') for block in note['blocks'] if block['kind'] == 'visual'}
        stated = {choice['evidence_id'] for choice in note['visual_decisions']}
        for identifier in sorted(visuals.keys() - stated):
            opened = identifier in placed if access is None else visuals[identifier].is_file() and file_sha256(visuals[identifier]) in seen
            if opened or identifier in placed:
                note['visual_decisions'].append({'evidence_id': identifier, 'decision': 'include' if identifier in placed else 'exclude',
                                                 'inspected': opened, 'reason': UNSTATED})


def validate(notes, request, access, sheets):
    """Correct inspection claims that the recorded access does not support."""
    full={row['sha256'] for row in access}
    visuals={v['evidence_id']:v for v in request.source_pack.get('visuals',[])}
    sources={row['id']:row for row in request.source_pack['evidence']}
    canonical={row['canonical_slide_id']:row['evidence_id'] for row in request.batch_context['ownership']}
    def digest(visual):
        path=Path(visual['image_path'])
        return file_sha256(path) if path.is_file() else None
    preview=set()
    for sheet in sheets:
        path=Path(sheet['path'])
        if (sheet['sha256'] not in full or not path.is_file() or file_sha256(path)!=sheet['sha256']):continue
        for member in sheet['members']:
            visual=visuals.get(member['evidence_id'])
            if visual and digest(visual)==member['source_sha256']:
                preview.add(member['evidence_id'])
    all_choices=[v for lesson in notes['lessons'] for v in lesson['notes']['visual_decisions']]
    lecture_scope=request.style.get('slide_scope')=='lecture'
    cited={i for row in notes['lessons'] for b in row['notes'].get('blocks',[])
           if b.get('kind') in {'paragraph','bullets','table','formula','visual'} and b.get('coverage_role')!='reference'
           for i in b.get('evidence_ids',[])}
    decisions={v['evidence_id']:v for v in all_choices}
    def opened(identifier):
        visual=visuals.get(identifier)
        return bool(visual and digest(visual) in full)
    for choice in all_choices:
        identifier=choice['evidence_id']
        if opened(identifier):continue
        needs_data=(choice.get('content_kind') in {'chart','diagram','table','formula','uncertain'}
                    and (not lecture_scope or (choice.get('content_kind')=='uncertain' and identifier in cited)))
        if (choice.get('decision')=='include' or identifier in request.batch_context.get('required_visual_ids',[]) or needs_data):
            degrade(ProviderError('NEEDS_REVIEW: source needs observed full access: '+identifier), 'figure_not_inspected',
                    UNOPENED_FIGURE, evidence_id=identifier)
            choice['inspected']=False
            continue
        if choice.get('inspected') is True:
            if identifier not in preview and not lecture_scope:
                degrade(ProviderError('NEEDS_REVIEW: source inspection claim lacks observed full access: '+identifier))
            choice['inspected']=False  # An excluded figure changes nothing for the reader.
    for choice in notes.get('organization',[]):
        structural=choice.get('structural_review')
        if not structural:continue
        identifier=canonical.get(choice['canonical_slide_id'],choice['canonical_slide_id'])
        visual=visuals.get(identifier)
        if not visual or digest(visual)!=structural['image_sha256']:
            degrade(ProviderError('NEEDS_REVIEW: structural source image changed'))
            choice.pop('structural_review')  # Without its proof the page counts as unexplained.
            continue
        if not opened(identifier):
            text=str(sources.get(identifier,{}).get('content',sources.get(identifier,{}).get('text','')))
            classification=decisions.get(identifier,{})
            if (identifier not in preview or classification.get('content_kind') not in {'text','decoration'}
                or classification.get('decision')!='exclude' or identifier in request.batch_context.get('required_visual_ids',[])
                or len(text.split())>40 or re.search(r'\d\s*[%=]|https?://|\b(?:SELECT|import|def)\b',text)):
                degrade(ProviderError('NEEDS_REVIEW: structural exemption lacks observed source inspection'))
                choice.pop('structural_review')
                continue
            structural['reason']='Preview-observed structural classification, not a full-image inspection. '+structural['reason'].removeprefix('Inspected ')
        # A material page makes no spoken attribution; its own S alias is not a T turn.
        if choice.get('evidence_ids')==[identifier]:choice['evidence_ids']=[]
