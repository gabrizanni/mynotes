"""Codex single-pass writing and source-bound local projection.

Agy keeps its existing transport and projection defaults. Native Codex input is
sent on stdin; preview attachments never certify full source-image inspection.
"""
from dataclasses import asdict, replace
import json
from pathlib import Path

from .providers import ProviderError, _jsonl_events, _normalize_transport_notes
from .utils import file_sha256


def prepare(request):
    from .agy_progressive import stage_images
    from .simple_notes import previews
    request = stage_images(request)
    sheets = previews(request)
    return replace(request, batch_context={**request.batch_context, 'preview_sheets': sheets}), sheets


def source_access(events, request):
    """Accept only successful native image-view completions for supplied images.

    Codex 0.179 reports that an image was opened but not which one: that row has no hash.
    """
    allowed = {str(Path(v['image_path']).resolve()): v for v in request.source_pack.get('visuals', [])}
    rows = []
    for event in events:
        item = event.get('item', {})
        unnamed = item.get('type') == 'tool_call' and item.get('tool') == 'view_image' and 'path' not in item
        if event.get('type') != 'item.completed' or not (unnamed or item.get('type') == 'image_view'):
            continue
        if item.get('status') in {'failed', 'error'} or item.get('error'):
            continue
        if unnamed:
            rows.append({'event': event, 'sha256': None})
            continue
        name = item.get('path')
        if not isinstance(name, str) or not Path(name).is_absolute():
            continue
        path = Path(name)
        if path.is_symlink() or str(path.resolve()) not in allowed or not path.is_file():
            continue
        rows.append({'event': event, 'path': str(path), 'sha256': file_sha256(path)})
    return rows


def certified(record, request):
    """The last complete answer in the retained transport, not a mutable candidate.

    Each `agent_message` arrives whole. A reconnection notice before it, or a
    failure after it, does not undo the text that was already written.
    """
    if record.get('requested') != asdict(request.requested):
        raise ProviderError('Codex requested settings changed')
    for event in reversed(_jsonl_events(record.get('stdout') or '')):
        if event.get('type') != 'item.completed' or event.get('item', {}).get('type') != 'agent_message':
            continue
        try:
            raw = json.loads(event['item'].get('text', ''))
        except ValueError:
            continue
        if isinstance(raw, dict):
            return _normalize_transport_notes(raw, request.response_schema)
    raise ProviderError('Codex retained transport has no complete answer')


def project(request, notes, *, access=None, preview_sheets=None):
    from .simple_notes import project as common_project
    eligible = {r['evidence_id'] for r in request.batch_context['ownership']}
    sheets = preview_sheets or []
    if access is not None:
        # Native --image attachments are opened by the transport; they certify
        # only the contact sheet. Full-image access still needs its own event.
        named = [row for row in access if row['sha256']]
        placed = {block.get('visual_id') for row in notes['lessons'] for block in row['notes']['blocks'] if block['kind'] == 'visual'}
        images = {file_sha256(Path(v['image_path'])) for v in request.source_pack.get('visuals', [])
                  if v['evidence_id'] in placed and v.get('image_path') and Path(v['image_path']).is_file()}
        unseen = images - {row['sha256'] for row in named}
        # The writer opens the figures it places: as many unnamed openings as figures cover them all.
        if len(access) - len(named) >= len(unseen):
            named += [{'sha256': digest} for digest in unseen]
        access = named + [{'sha256': s['sha256']} for s in sheets
                          if Path(s['path']).is_file() and file_sha256(Path(s['path'])) == s['sha256']]
    return common_project(request, notes, access=access, preview_sheets=sheets, eligible_pages=eligible)


def narrative_placements(notes, ownership):
    """Record source-bound topic anchors without imposing PDF page order."""
    from .note_assembly import NARRATIVE
    result = {}
    for row in notes['lessons']:
        blocks = row['notes']['blocks']
        primary = [(i,b) for i,b in enumerate(blocks) if b['kind'] in NARRATIVE
                   and b.get('coverage_role') in {'full','supplement','new_insight'}]
        for choice in ownership:
            identifier = choice['evidence_id']
            positions = [i for i,b in primary if identifier in b.get('evidence_ids', [])]
            if not positions:
                continue
            before = [(i,b) for i,b in primary if i < min(positions)]
            after = [(i,b) for i,b in primary if i > max(positions)]
            result.setdefault(row['lecture_id'], {})[identifier] = {
                'block_indices': positions,
                'preceding_sources': before[-1][1]['evidence_ids'] if before else [],
                'following_sources': after[0][1]['evidence_ids'] if after else [],
                'basis': 'Existing substantive narrative order; not PDF order or semantic certification.'}
    return result
