"""Ordered, evidence-bounded generation across prepared lessons.

Planning is local and read-only. Generation produces reviewable candidates;
shared provider invocations are stored once, never billed once per lesson.
"""
from __future__ import annotations

from contextlib import ExitStack
from copy import deepcopy
from dataclasses import asdict, dataclass, replace
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import zipfile
import time
from typing import Any

from . import spoken_language
from .earlier_lessons import earlier_lessons
from .extraction import fingerprint
from .provider_limits import CommandSizeError, validate_command_size
from .providers import (CODEX_WRITER, ProviderAdapter, ProviderError, ProviderQuotaError, ProviderCancelledError, ProviderAuthenticationError, ProviderUnavailableError,
                        ProviderTransportError, ProviderSuspendedError, ProviderTimeoutError, ProviderRequest, ProviderResponse, RequestedModel, _agy_schema,
                        _jsonl_events, _prompt, codex_settings, _stage_agy_context, invoke_provider, keep_room, notes_schema, provider_environment,
                        provider_override_flags, with_phase, _agy_uses_parts)
from .note_files import main_part
from .note_repair import name_slides, page_list, settle_figures, tidy
from .writing_request import answer_schema
from .refusals import TOO_HIGH
from .review_points import attach, collecting, degrade, tolerant
from .sourcepack import SourcePackError, validate_source_pack
from .utils import SHORT_HASH, atomic_json_write, checkpoint_folder, file_sha256, file_stamp, known_sha256, set_aside, settled
from .lesson_organization import UNASSIGNED_PAGE
from .workflow import (GENERATION_CONTRACT_VERSION, QUALITY_PHASES, NewGenerationNeeded, WorkflowError,
                       WorkflowState, _course, _generation_lock, _load_generation_phase,
                       _save_generation_phase, _validate_candidate_notes, parse_lecture_id,
                       resolve_model)
from .word_language import LABELS, label, supplement
from .workspace import Workspace

BATCH_CONTRACT_VERSION = 4
CURRENT_RISK_POLICY = 5
UNOPENED_SLIDE = 'Questa slide non ha testo leggibile e il modello non l’ha aperta per intero: confronta la spiegazione con la slide.'
NARRATIVE_KINDS = {"paragraph", "bullets", "table", "formula", "visual"}


class CoverageError(WorkflowError):
    def __init__(self, defects: list[dict]):
        self.defects = defects
        super().__init__("Batch omits the full explanation of an owned slide: " +
                         "; ".join(f"{d['lecture_id']} {d['evidence_id']} {Path(d['source_file']).name} page {d['page']}" for d in defects))


class ContentRevisionError(WorkflowError):
    def __init__(self, lecture, index, block, reason):
        self.defects = [{'lecture_id': lecture, 'path': f'blocks[{index}]',
                         'evidence_id': next(iter(block['evidence_ids']), None), 'reason': reason}]
        super().__init__(reason)


@dataclass(frozen=True)
class BatchBudget:
    """Optional verified selected-model limits, enforced when supplied.

    UTF-8 byte counts are conservative upper bounds, not reported token usage.
    Unknown limits permit an explicitly warned autonomous joint attempt.
    """
    verified_for_model: str | None = None
    context_tokens: int | None = None
    output_tokens: int | None = None
    output_reserve_per_lesson: int | None = None
    visual_tokens_per_image: int | None = None

    def __post_init__(self):
        for name in ("context_tokens", "output_tokens", "output_reserve_per_lesson", "visual_tokens_per_image"):
            value = getattr(self, name)
            if value is not None and (type(value) is not int or value <= 0):
                raise WorkflowError(f"{name} must be a positive integer or unset")


def _hash(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def _writing_scope(phase, plan, lectures, continuity):
    return {'phase': phase, 'lectures': lectures,
            'sources': {lecture: plan['sources'][lecture] for lecture in lectures},
            'context_sources': plan.get('context_sources', {}), 'continuity': continuity,
            'requested_model': plan['requested_model'], 'style': plan['style'], 'course': plan['course']}


def _interrupted_answer(root, group_dir, request, plan, lectures, continuity, maps):
    """Text already written and paid for, when its job stopped before accepting it."""
    from .batch_recovery import recovered_attempt
    scope = {**_writing_scope('writing', plan, lectures, continuity), 'maps': maps}
    scope.pop('phase')
    directories = sorted((root / 'generation-checkpoints').glob('*'), key=lambda path: path != group_dir)
    for directory in directories:
        intent_path = directory / 'request-intent.json'
        if intent_path.is_file():
            prior = _intent(directory)
            if all(prior.get(key, {}) == value for key, value in scope.items()):
                response = recovered_attempt(directory, request)
                if response is not None:
                    return response
    return None


def _mark(row):
    """What a source says. A slide is its page and its words: a deck with the student's own marks on it is still the same deck."""
    return _hash([row.get('page'), row.get('content') or row.get('text') or row.get('canonical_slide_id')])[:16]


def _marks(request):
    """A mark for what each source id stands for, so that an answer is never read with other sources."""
    return {row['id']: _mark(row) for row in request.source_pack['evidence']}


def _as_read(request, directory, lectures, plan, maps):
    """The ids that still mean what they meant for the answer saved in `directory`, and whether the lesson changed."""
    now = _marks(request)
    own = {maps[lecture][row['id']] for lecture in lectures for row in plan['packs'][lecture]['evidence']
           if row.get('origin_lecture_id', lecture) == lecture}
    try:
        then = json.loads((directory / 'evidence-marks.json').read_text())
        return {i for i, mark in now.items() if then.get(i) == mark}, any(then.get(i) != now[i] for i in own)
    except (OSError, ValueError, AttributeError):
        pass  # Saved before marks existed: the same files give the same ids, one kind of source at a time.
    intent = _read(directory / 'request-intent.json')
    before = {digest for lecture in lectures for digest in intent['sources'].get(lecture, {}).get('sources', {}).values()}
    def same(kind):
        """No file of this kind (speech, slides, the student's notes…) was added, removed or changed. Moving one changes nothing."""
        for lecture in lectures:
            pack = plan['packs'][lecture]
            if intent['sources'].get(lecture, {}).get('sha256') == plan['sources'][lecture]['sha256']:
                continue
            cited = {row.get('source_file'): row['id'][0] for row in pack['evidence']}
            # Spoken turns do not name their file: it is the one that is neither cited nor given as material.
            files = {source['sha256'] for source in pack['sources'] if cited.get(source['path']) == kind or (
                kind == 'T' and source['path'] not in cited and source.get('role') not in {'lecture_material', 'syllabus', 'personal_notes', 'web_snapshot'})}
            then, today = ({local for local in mapping.get(lecture, {}) if local[0] == kind} for mapping in (intent['maps'], maps))
            if then != today or (today and not files) or not files <= before:
                return False
        return True
    kinds = {kind for kind in {i[0] for i in now} if same(kind)}
    known = set(now) if intent['maps'] == maps else own
    return {i for i in known if i[0] in kinds}, any(i[0] not in kinds for i in own)


def _answered(workspace, batch_id, style):
    """True when the agent has answered this job: its lessons stay as that answer read them, whatever their files say now."""
    from .notes_outcome import answer_saved
    return answer_saved(workspace.runs_dir / '_batches' / batch_id, style)


def _paid_before(root, request, plan, lectures, maps):
    """On resume, the latest answer already paid for these lessons, even if something around it changed since."""
    from .batch_recovery import recovered_attempt
    found = []
    for path in (root / 'generation-checkpoints').glob('*/provider-attempts/writing-*.json'):
        directory = path.parent.parent
        if path.name.endswith(('.schema.json', '.final.json')) or not (directory / 'request-intent.json').is_file():
            continue
        try:
            requested = RequestedModel(**json.loads(path.read_text())['requested'])
        except (OSError, ValueError, KeyError, TypeError):
            continue
        intent = _intent(directory)
        # Notes written with other instructions answer another request: never delivered as if they followed these.
        if intent.get('lectures') == lectures and intent.get('style', plan['style']) == plan['style']:
            found.append((path.stat().st_mtime, directory, requested))
    for _, directory, requested in sorted(found, key=lambda row: row[0], reverse=True):
        response = recovered_attempt(directory, replace(request, requested=requested))
        if response is None:
            continue
        if _as_read(request, directory, lectures, plan, maps)[0]:
            return response
        raise NewGenerationNeeded('I file di questa lezione sono cambiati dopo la scrittura, e la risposta salvata non corrisponde più. '
                                  'Resta conservata: per scrivere la lezione con i file di adesso, genera da capo.', 'files_changed')
    return None


PAUSED = ('paused_quota', 'paused_auth', 'paused_network')


def _asked_with(root, style):
    """The checkpoints of this job for the same instructions and style, whatever the other inputs were."""
    for directory in (root / 'generation-checkpoints').glob('*'):
        if _intent(directory).get('style', style) == style:
            yield directory


def _spent(root, phase, style):
    """True when a writing of this request was started and may have been paid, whatever its sources were."""
    return any((marker := directory / f'{phase}-started.json').is_file() and not _nothing_was_written(directory, phase)
               and not any(_read(marker).get(key) for key in PAUSED) for directory in _asked_with(root, style))


def _attempts(group_dir, phase):
    """The saved attempts that can be read, oldest first."""
    from .batch_recovery import attempt_record
    return [record for path in sorted((group_dir / 'provider-attempts').glob(f'{phase}-*.json'), key=lambda path: path.stat().st_mtime_ns)
            if not path.name.endswith(('.schema.json', '.final.json')) and (record := attempt_record(path))]


UNREACHED = re.compile(r'no such host|dial tcp|name resolution|getaddrinfo|enotfound|connection refused|error sending request', re.I)


def _silent(row):
    """True when the model had certainly not written a word.

    Agy streams the text as it comes. Codex and Claude print it only when it is complete, so their
    error proves nothing unless it says that the service was never reached.
    """
    events, streamed = _jsonl_events(row.get('stdout') or ''), False
    for event in events:
        step, result, item = (value if isinstance(value := event.get(key), dict) else {} for key in ('step_update', 'result', 'item'))
        if (step.get('step_type') == 'agent_response' or result.get('response') or item.get('type') == 'agent_message'
                or event.get('structured_output')):
            return False
        streamed = streamed or 'event' in event
    return streamed or bool(UNREACHED.search(row.get('error') or '')) if events else not (row.get('stdout') or '').strip()


def _nothing_was_written(group_dir, phase):
    """True when every attempt that started is saved, and stopped with an error before the model wrote anything.

    An agent killed by a signal could not say what it had already written: that is not certain.
    """
    attempts, marker = _attempts(group_dir, phase), group_dir / f'{phase}-started.json'
    return (len(attempts) > (_read(marker).get('attempts_before', 0) if marker.is_file() else 0)
            and all((row.get('returncode') or 0) > 0 and _silent(row) for row in attempts))


def _invocation_guard(root, phase, plan, lectures, continuity):
    """A code/budget update must not grant a fresh full-writing attempt."""
    scope = _writing_scope(phase, plan, lectures, continuity)
    path = root / 'invocation-guards' / (_hash(scope) + '.json')
    if not path.exists():
        # Preserve guards written by the first implementation of this policy.
        # These records are never edited or treated as successful responses.
        for marker in (root / 'generation-checkpoints').glob(f'*/{phase}-started.json'):
            intent_path = marker.parent / 'request-intent.json'
            if not intent_path.is_file():
                continue
            prior = _intent(marker.parent)
            if all(prior.get(key, {}) == value for key, value in scope.items() if key != 'phase'):
                _save(path, {**_read(marker), 'historical_checkpoint': str(marker.parent)})
                break
    return path


def _candidate_digest(path):
    """Publication markers are mutable; the validated academic candidate is not."""
    try:
        payload = json.loads(Path(path).read_text())
    except (OSError, ValueError):  # Half a file is not the one that was completed: it is made again from the saved answer.
        return None
    payload['published_to_word'] = False
    payload.pop('published_path', None); payload.pop('published_hash', None)
    return hashlib.sha256((json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True) + '\n').encode()).hexdigest()


def _autonomous_retained(root, request, runtime, lectures, continuity, maps):
    """Revalidate retained writing under the new module, without prompt equality claims."""
    from .batch_recovery import certify_response, verify_repair_lineage
    identity = {'lectures': lectures, 'sources': runtime['sources'], 'ownership': runtime['ownership'],
                'requested_model': runtime['requested_model'], 'style': runtime['style'], 'course': runtime['course'],
                'budgets': runtime['budgets'], 'contract': runtime['contract'],
                'generation_contract': runtime['generation_contract'], 'continuity': continuity, 'maps': maps,
                'context_sources': runtime.get('context_sources', {}),
                **({'risk_policy_version':runtime['risk_policy_version']} if runtime.get('risk_policy_version') else {})}
    current = request.run_dir / 'request-intent.json'
    if _spare(current) not in (None, identity):
        raise WorkflowError('Saved autonomous source intent changed; no automatic writing retry')
    if not current.exists(): _save(current, identity)
    for path in sorted(root.glob('generation-checkpoints/*/request-intent.json')):
        if path == current or _intent(path.parent) != identity:
            continue
        returned = path.parent / ('returned-writing-' + _hash(continuity)[:12] + '.json')
        response = _load_generation_phase(returned, previous=None)
        if response is None:
            continue
        response = certify_response(response, request, root)
        lineage = None
        complete = path.parent / 'complete.json'
        if complete.exists() and _read(complete).get('repair_lineage'):
            lineage = _read(complete)['repair_lineage']
            for saved in _read(complete)['candidates']:
                candidate_path = root.parent.parent / saved['lecture_id'] / 'lecture_notes.candidate.json'
                if _candidate_digest(candidate_path) != saved['sha256']:
                    raise WorkflowError('Retained corrected candidate changed; no automatic writing retry')
                verify_repair_lineage(json.loads(candidate_path.read_text()), root)
            corrected = _load_generation_phase(path.parent / ('writing-' + _hash(continuity)[:12] + '.json'), previous=None)
            if corrected is None or _hash(corrected.notes) != lineage['effective_notes_sha256']:
                raise WorkflowError('Retained corrected response changed; no automatic writing retry')
            response = corrected
        attempt = Path(response.attempt_path or '')
        if not attempt.is_absolute() or not attempt.resolve().is_relative_to(root.resolve()) or not attempt.is_file():
            continue
        return response, {'kind': 'organization_revalidation', 'manifest': str(path), 'manifest_sha256': file_sha256(path),
            'returned': str(returned), 'returned_sha256': file_sha256(returned),
            'original_attempt': str(attempt), 'original_attempt_sha256': file_sha256(attempt),
            'reason': 'Retained successful content revalidated locally under the new module; no equivalent historical prompt claim.'}, lineage
    return None, None, None


def _save(path: Path, payload: dict[str, Any]) -> None:
    atomic_json_write(path, {"schema_version": 1, "sha256": _hash(payload), "payload": payload})


_intact: dict[str, tuple] = {}


def _read(path: Path) -> dict[str, Any]:
    try:
        with path.open() as handle:
            state = os.fstat(handle.fileno())
            envelope = json.loads(handle.read())
        stamp = file_stamp(state)
        if envelope["schema_version"] != 1 or _intact.get(str(path)) != stamp and envelope["sha256"] != _hash(envelope["payload"]):
            raise ValueError("fingerprint mismatch")
        if settled(state):
            _intact[str(path)] = stamp  # Its fingerprint is worked out again only when the file changes.
        return envelope["payload"]
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise WorkflowError(f"Batch checkpoint is damaged or edited: {path.name}; inspect it before retrying. No automatic provider call.") from error


def receipt_intact(candidate: Path) -> bool:
    """True when the record of the slides that goes with these notes is as it was saved: the Word is not made without it."""
    try:
        receipt = json.loads(candidate.read_text()).get('organization_receipt')
        return not receipt or file_sha256(Path(receipt['path'])) == receipt['sha256']
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return False


def _spare(path: Path) -> dict[str, Any] | None:
    """A job file that is worked out again, or None when it is not there. A spoiled one is set aside: the answer is in other files."""
    try:
        return _read(path)
    except WorkflowError:
        if path.is_file():
            set_aside(path)
        return None


def _intent(directory: Path) -> dict[str, Any]:
    """What was asked for in this folder, or nothing when that file is gone or spoiled."""
    try:
        return _read(directory / 'request-intent.json')
    except WorkflowError:
        return {}


def _saved_phase(path: Path, previous, *, spare: bool) -> ProviderResponse | None:
    """The answer kept in this file. With `spare`, a spoiled copy is set aside: the attempt still holds the same answer."""
    try:
        return _load_generation_phase(path, previous=previous)
    except WorkflowError:
        if not spare:
            raise
        set_aside(path)
        return None


def _style(configuration: dict, code: str, instructions: str, image_limit: int | None) -> dict:
    from .memory import writing_configuration
    from .configuration import ConfigurationError
    try:
        return writing_configuration(configuration, code, instructions=instructions, image_limit=image_limit)[1]
    except ConfigurationError as error:
        raise WorkflowError(str(error)) from error


def _packs(workspace: Workspace, lectures: list[str], *, paths=None, gone=None, recorded=False) -> tuple[dict, dict, dict]:
    """Read prepared packs. Their text is already extracted, so a file that was moved is no reason to stop:
    `gone` collects it. `recorded` reads a pack as it was saved, whatever its files look like now."""
    packs, snapshots, inventory = {}, {}, {}
    for lecture in lectures:
        path = Path((paths or {}).get(lecture,workspace.runs_dir / lecture / "source_pack.json"))
        try:
            content = path.read_bytes()
            pack = json.loads(content)
            validate_source_pack(pack)
        except (OSError, ValueError, TypeError, KeyError, SourcePackError) as error:
            raise WorkflowError(f"Prepare {lecture} before batch generation: {error}") from error
        if pack["lecture_id"] != lecture:
            raise WorkflowError("Prepared source pack does not match selected lesson")
        source_hashes, intact = {}, {}
        located = {source["path"]: workspace.root / source["path"] for source in pack["sources"]}  # An absolute path stays itself.
        # Without one of the files the pack cannot be prepared again: all of it stays as it is.
        kept = gone is not None and any(not path.is_file() for path in located.values())
        for source in pack["sources"]:
            source_path = located[source["path"]]
            source_hashes[source["path"]] = source["sha256"]
            if source_path.is_file() and fingerprint(source_path) == source["sha256"]:
                intact[source["path"]] = source["sha256"]
            elif kept:
                if source.get("role") != "recording":  # Nothing is read from the audio once it is transcribed.
                    gone.append({"lecture_id": lecture, "name": source_path.name})
            elif not recorded:
                raise WorkflowError(f"Sources changed for {lecture}; prepare again before generating")
        for visual in pack.get("visuals", []):
            if visual.get("evidence_id") is None and visual.get("visual_decision") != "exclude":
                raise WorkflowError(f"Image-only slide evidence is missing for {lecture}; prepare again")
        # Older packs get identity from verified source descriptors, never path names.
        for evidence in pack["evidence"]:
            if evidence.get("kind") != "slide" or evidence.get("material_role") == "syllabus" or type(evidence.get("page")) is not int:
                continue
            digest = source_hashes.get(evidence.get("source_file"))
            if not digest:
                raise WorkflowError(f"Slide source identity is missing for {lecture}; prepare again")
            canonical = f"sha256:{digest}:page:{evidence['page']}"
            if evidence.get("canonical_slide_id") not in (None, canonical):
                raise WorkflowError("Prepared canonical slide identity conflicts with the source hash")
            evidence["canonical_slide_id"] = canonical
            record = inventory.setdefault(canonical, {"canonical_slide_id": canonical, "page": evidence["page"], "source_sha256": digest, "occurrences": {}})
            if lecture in record["occurrences"]:
                raise WorkflowError("Duplicate slide locator within one lesson source pack")
            record["occurrences"][lecture] = evidence["id"]
        assets = {v["image_path"]: known_sha256(Path(v["image_path"])) for v in pack.get("visuals", []) if v.get("image_path") and Path(v["image_path"]).is_file()}
        snapshots[lecture] = {"path": str(path), "sha256": hashlib.sha256(content).hexdigest(), "sources": intact, "assets": assets}
        packs[lecture] = pack
    return packs, snapshots, inventory


def _drop_blank_pages(pack, reviewed):
    """A page with no words and no image has nothing for the notes: it is no reason to stop. Those that have a picture
    nobody could look at stay in `unseen_pages`, for the student."""
    visuals = {row.get('evidence_id'): row for row in pack.get('visuals', [])}
    seen = lambda row: row and row.get('image_path') and Path(row['image_path']).is_file()
    blank = [row for row in pack['evidence'] if row.get('canonical_slide_id') and row['canonical_slide_id'] not in reviewed
             and not str(row.get('content') or '').strip() and not seen(visuals.get(row['id']))]
    pack['unseen_pages'] = [row for row in blank if visuals.get(row['id'], {}).get('render_error')]
    gone = {row['id'] for row in blank}
    pack['evidence'] = [row for row in pack['evidence'] if row['id'] not in gone]
    pack['visuals'] = [row for row in pack.get('visuals', []) if row.get('evidence_id') not in gone]


def _prepared_context(workspace, lectures, context_lessons=None, selection=None, autonomous_organization=False, joint_speech=False, carry_pending=False, gone=None, recorded=False):
    """Import explicitly relevant other lessons with stable local IDs/provenance."""
    context_lessons = sorted(set(context_lessons or []) - set(lectures))
    packs, snapshots, _ = _packs(workspace, lectures + context_lessons, gone=gone, recorded=recorded)
    for pack in packs.values():
        _drop_blank_pages(pack, selection or {})
    pending_snapshots = {}
    if carry_pending:
        for target in lectures:
            number=int(target[-2:])
            if number<=1:continue
            previous=target[:-2]+f'{number-1:02d}'
            path=workspace.runs_dir/previous/'lecture_notes.candidate.json'
            if previous in lectures or not path.is_file():continue
            # The slides that lesson left pending are only offered to this one: read them as they were saved.
            try:
                candidate=json.loads(path.read_text())
                if not candidate.get('published_to_word') or not candidate.get('pending_course_slides'):continue
                previous_packs,previous_snapshots,_=_packs(workspace,[previous],paths={previous:candidate['source_pack']},recorded=True)
            except (OSError,ValueError,KeyError,TypeError,AttributeError,WorkflowError):continue
            packs.update(previous_packs)
            pending_snapshots.update(previous_snapshots)
            carry_slides(packs,{key:{'uses':{target:{}}} for key in candidate['pending_course_slides']},[target])
    originals = deepcopy(packs)
    for lecture in lectures:
        pack = packs[lecture]
        counters = {prefix: max((int(row['id'][1:]) for row in pack['evidence'] if row['id'].startswith(prefix)), default=0) for prefix in 'TSHWK'}
        canonical_ids = {row['canonical_slide_id']: row['id'] for row in pack['evidence'] if row.get('canonical_slide_id')}
        related=sorted(set(context_lessons)|((set(lectures)-{lecture}) if joint_speech else set()))
        for other in related:
            foreign = originals[other]; mapping = {}
            for row in foreign['evidence']:
                canonical = row.get('canonical_slide_id')
                if canonical in canonical_ids:
                    mapping[row['id']] = canonical_ids[canonical]; continue
                prefix = row['id'][0]; counters[prefix] += 1
                identifier = f'{prefix}{counters[prefix]:03d}'; mapping[row['id']] = identifier
                pack['evidence'].append({**row, 'id': identifier, 'origin_lecture_id': other, 'origin_evidence_id': row['id']})
                if canonical: canonical_ids[canonical] = identifier
            existing_visuals = {row.get('evidence_id') for row in pack.get('visuals', [])}
            for visual in foreign.get('visuals', []):
                identifier = mapping.get(visual.get('evidence_id'))
                if identifier and identifier not in existing_visuals:
                    copied = {**visual, 'evidence_id': identifier}
                    alignment = deepcopy(copied.get('alignment', {}))
                    if alignment.get('transcript_id') in mapping: alignment['transcript_id'] = mapping[alignment['transcript_id']]
                    copied['alignment'] = alignment; pack['visuals'].append(copied); existing_visuals.add(identifier)
            for source in foreign['sources']:
                if source not in pack['sources']: pack['sources'].append(source)
        validate_source_pack(pack)
    # A PDF attached to L1 may later belong in L2. Import only the selected
    # source-bound slide, never relabel a foreign transcript as current speech.
    carry_slides(packs, selection or {}, lectures)
    if autonomous_organization:
        course_slides = {}
        for origin in sorted(lectures):
            for row in packs[origin]['evidence']:
                if row.get('canonical_slide_id'):
                    course_slides.setdefault(row['canonical_slide_id'],
                        {'uses': {target: {} for target in lectures}})
        carry_slides(packs, course_slides, lectures)
    inventory = {}
    for lecture in lectures + context_lessons:
        for row in packs[lecture]['evidence']:
            canonical = row.get('canonical_slide_id')
            if canonical:
                item = inventory.setdefault(canonical, {'canonical_slide_id': canonical, 'page': row['page'], 'source_sha256': canonical.split(':')[1], 'occurrences': {}})
                item['occurrences'][lecture] = row['id']
    return packs, {l: snapshots[l] for l in lectures}, inventory, {**pending_snapshots,**{l: snapshots[l] for l in context_lessons}}


def carry_slides(packs, selection, lectures):
    changed = set()
    available = {}
    for origin, pack in packs.items():
        for row in pack['evidence']:
            if row.get('canonical_slide_id'):
                available.setdefault(row['canonical_slide_id'], (origin, row))
    for canonical, choice in selection.items():
        if canonical not in available or not isinstance(choice, dict):
            continue  # _owners reports unknown or malformed selections.
        origin, row = available[canonical]
        targets = {choice.get('owner'), choice.get('review_before'), *choice.get('uses', {})}
        for target in targets & set(lectures):
            pack = packs[target]
            if any(r.get('canonical_slide_id') == canonical for r in pack['evidence']):
                continue
            identifier = 'S%03d' % (1 + max((int(r['id'][1:]) for r in pack['evidence'] if r['id'].startswith('S')), default=0))
            pack['evidence'].append({**deepcopy(row), 'id': identifier,
                'origin_lecture_id': row.get('origin_lecture_id', origin),
                'origin_evidence_id': row.get('origin_evidence_id', row['id'])})
            for visual in packs[origin].get('visuals', []):
                if visual.get('evidence_id') == row['id']:
                    copied = {**deepcopy(visual), 'evidence_id': identifier}
                    # Its alignment refers to the original lecture's speech.
                    copied.pop('alignment', None)
                    pack.setdefault('visuals', []).append(copied)
            for source in packs[origin]['sources']:
                if source['path'] == row.get('source_file') and source not in pack['sources']:
                    pack['sources'].append(deepcopy(source))
            changed.add(target)
    for target in changed:
        validate_source_pack(packs[target])
    return changed


_before_publication: dict[str, str] = {}  # {digest of published notes: digest they had before they went to the Word}


def _published_history(workspace: Workspace, code: str, selected: list[str], inventory: dict, *, as_saved=False) -> tuple[dict, list, dict, list]:
    """Reuse only source-bound, manifest-bound coverage in a verified published Word.

    `as_saved`: earlier notes are context for this lesson, not a condition. What
    cannot be verified (a renamed Word, an annotated PDF) is read as it was saved.
    """
    choices, unresolved, snapshots, continuity, words = {}, [], {}, [], {}
    if not workspace.database_path.is_file():
        return choices, unresolved, snapshots, continuity
    try:
        with sqlite3.connect(workspace.database_path.as_uri() + "?mode=ro", uri=True) as connection:
            tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {"candidate_runs", "lesson_runs"}.issubset(tables):
                return choices, unresolved, snapshots, continuity
            rows = connection.execute("SELECT l.lecture_id,c.candidate_path,c.candidate_hash,l.output_path FROM lesson_runs l LEFT JOIN candidate_runs c ON c.lecture_id=l.lecture_id AND c.status='PUBLISHED' WHERE l.status='PUBLISHED'").fetchall()
    except sqlite3.Error as error:
        raise WorkflowError("Cannot verify prior publication state") from error
    for lecture, candidate_name, digest, output_name in rows:
        if lecture in selected or not lecture.startswith(code + "-L"):
            continue
        if candidate_name is None:
            prior_pack_path = workspace.runs_dir / lecture / "source_pack.json"
            if prior_pack_path.is_file():
                try:
                    _, _, old_inventory = _packs(workspace, [lecture])
                    overlap = set(old_inventory) & set(inventory)
                except WorkflowError:
                    overlap = set(inventory)
                if overlap:
                    unresolved.append({"lecture_id": lecture, "reason": "prior published notes overlap these slides but have no verified canonical ownership", "candidates": sorted(overlap)})
            else:
                linked_history = any(Path(str(item.get("source_file", ""))).resolve() == Path(output_name).resolve() for selected_lecture in selected for item in json.loads((workspace.runs_dir / selected_lecture / "source_pack.json").read_text())["evidence"] if str(item.get("id", "")).startswith("H"))
                if linked_history:
                    unresolved.append({"lecture_id": lecture, "reason": "imported prior published notes have no verifiable slide identity", "candidates": ["review and map existing slide coverage"]})
            continue
        path, output = Path(candidate_name), Path(output_name)
        try:
            if not path.is_file() or known_sha256(path) != digest:
                raise ValueError("published candidate changed")
            payload = json.loads(path.read_text())
            if "batch_id" not in payload and not json.loads(Path(payload["source_pack"]).read_text(encoding="utf-8"))["sources"]:
                continue  # Written from texts alone (`mynotes process`): it has no slides to repeat.
            _, prior_snapshots, prior_inventory = _packs(workspace, [lecture],paths={lecture:payload['source_pack']})
            overlap = set(prior_inventory) & set(inventory)
            if not overlap:
                continue
            # Personal edits are welcome: the lesson only has to be still there.
            if payload.get("published_to_word") is not True or not output.is_file():
                raise ValueError("published Word is missing")
            if output not in words:  # Once for all the lessons of the course.
                with zipfile.ZipFile(output) as archive:
                    words[output] = archive.read(main_part(archive))
            xml = words[output]
            if f"MYNOTES START {lecture}".encode() not in xml or f"MYNOTES END {lecture}".encode() not in xml:
                raise ValueError("published lesson boundaries missing")
            if payload.get("source_pack_hash") != prior_snapshots[lecture]["sha256"]:
                raise ValueError("published source pack changed")
            manifest = workspace.runs_dir / "_batches" / payload["batch_id"] / payload["batch_fingerprint"] / "manifest.json"
            bound = _read(manifest)
            _unchanged({'sources':{lecture:bound['sources'][lecture]}})
            completion = _read(manifest.parent / f"group-{payload['batch_group']:03d}" / "complete.json")
            original_digest = _before_publication.get(digest)
            if original_digest is None:  # The same bytes always give the same one.
                before_publish = {**payload, "published_to_word": False}
                before_publish.pop("published_path", None)
                before_publish.pop("published_hash", None)
                original_digest = hashlib.sha256((json.dumps(before_publish, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode()).hexdigest()
                _before_publication[digest] = original_digest
            if not any(entry["lecture_id"] == lecture and entry["sha256"] == original_digest for entry in completion["candidates"]):
                raise ValueError("published notes are not bound to their completed batch")
            owned = payload.get("slide_ownership", {})
            if any(bound["ownership"].get(key) != choice or choice.get("owner") != lecture for key, choice in owned.items()):
                raise ValueError("published ownership differs from its batch manifest")
            for canonical in overlap & set(owned):
                if canonical in choices and choices[canonical]["owner"] != lecture:
                    raise ValueError("multiple prior full owners")
                # Prior publication is full coverage regardless of its original
                # material classification. Its placement is already published.
                choices[canonical] = {"owner": lecture, "status": "taught"}
                inventory[canonical]["occurrences"][lecture] = prior_inventory[canonical]["occurrences"][lecture]
            snapshots[lecture] = {**prior_snapshots[lecture], "candidate": {str(path): digest}, "published_word": {str(output): known_sha256(output)},
                                  "manifest": {str(manifest): known_sha256(manifest), str(manifest.parent / f"group-{payload['batch_group']:03d}" / "complete.json"): known_sha256(manifest.parent / f"group-{payload['batch_group']:03d}" / "complete.json")}}
            continuity.append(_continuity(lecture, payload["notes"], fresh=True))
        except (OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile, WorkflowError) as error:
            if as_saved:
                try:
                    payload = json.loads(path.read_text())
                    _, _, prior_inventory = _packs(workspace, [lecture], paths={lecture: payload['source_pack']}, recorded=True)
                    overlap, note = set(prior_inventory) & set(inventory), _continuity(lecture, payload['notes'])
                    if overlap:
                        for canonical in overlap & set(payload.get('slide_ownership') or {}):
                            choices.setdefault(canonical, {"owner": lecture, "status": "taught"})
                            inventory[canonical]["occurrences"][lecture] = prior_inventory[canonical]["occurrences"][lecture]
                        continuity.append(note)
                    continue
                except (OSError, ValueError, KeyError, TypeError, AttributeError, WorkflowError):
                    pass
            # If history is present but unverifiable, never silently regenerate
            # its slides into a different lesson or infer coverage from prose.
            unresolved.append({"lecture_id": lecture, "reason": "prior published coverage needs verification", "detail": str(error), "candidates": ["restore/review prior publication", "provide explicit ownership and placement after review"]})
    return choices, unresolved, snapshots, continuity


def _structural_review(choice: dict, slide: dict, pack: dict) -> bool:
    """Only a source-plan review can exempt a title/divider from full prose.

    A model's excluded coverage decision is never such a review. Bind the
    trusted selection to the actual inspected image, including image-only pages;
    do not infer decorative content from short/empty extracted text.
    """
    review = choice.get("structural_review")
    if review is None:
        return False
    text = str(slide.get("content", ""))
    if (len(text.split()) > 40 or re.search(r'\b(?:import\s+\w|from\s+\w.*\bimport\b|def\s+\w|SELECT\s+|In\s*\[\d+\]|Out\s*\[\d+\])|\d\s*[%=]', text, re.I)):
        raise WorkflowError(f"Structural review rejected: {slide['id']} {Path(slide.get('source_file','')).name} page {slide.get('page')} contains substantive text, code or data")
    if (not isinstance(review, dict) or set(review) - {"kind", "reason", "image_sha256", "source_image"}
            or not {"kind", "reason", "image_sha256"}.issubset(review)
            or review.get("kind") not in {"title", "section_divider"}
            or not isinstance(review.get("reason"), str) or not review["reason"].strip()
            or choice.get("status") != "material"):
        raise WorkflowError("Structural slide review requires kind, reason, inspected image hash and material status")
    for visual in pack.get("visuals", []):
        if (visual.get("evidence_id") == slide["id"] and visual.get("source_file") == slide.get("source_file")
                and visual.get("page") == slide.get("page") and visual.get("image_path")):
            path = Path(visual["image_path"])
            if path.is_file() and file_sha256(path) == review["image_sha256"]:
                return True
    # A planning-only render may include title pages omitted by an older
    # source pack's figure policy. Bind that inspected page to the unchanged
    # source rather than rewriting the historical source pack/ASR receipt.
    rendered = review.get('source_image')
    if isinstance(rendered, dict) and set(rendered) == {'path', 'source_file', 'source_sha256', 'page'}:
        source = Path(slide['source_file']); image = Path(rendered['path'])
        expected = next((row['sha256'] for row in pack['sources'] if row['path'] == str(source)), None)
        if (rendered['source_file'] == str(source) and rendered['page'] == slide['page']
                and expected == rendered['source_sha256'] and source.is_file() and file_sha256(source) == expected
                and image.is_file() and file_sha256(image) == review['image_sha256']):
            return True
    raise WorkflowError("Structural slide review no longer matches its inspected source image")


def _owners(inventory: dict, packs: dict, selection: dict | None) -> tuple[dict, list]:
    selection = selection or {}
    if not isinstance(selection, dict) or set(selection) - set(inventory):
        raise WorkflowError("Selection must map existing canonical slide IDs to ownership choices")
    owners, unresolved = {}, []
    for canonical, item in inventory.items():
        candidates = sorted(item["occurrences"], key=lambda value: parse_lecture_id(value)[1])
        choice = selection.get(canonical)
        if choice is None and len(candidates) == 1:
            # Association with one lesson is reliable; it is not proof it was taught.
            choice = {"owner": candidates[0], "status": "material"}
            if any(row['id'].startswith('T') for row in packs[candidates[0]]['evidence']):
                choice.update(provisional=True, reason="PDF attachment is not proof of lesson coverage; review the transcript first.")
        if choice is None:
            # Exact substantial transcript matches can establish ownership;
            # heuristic visual alignment is deliberately not authoritative.
            matches = []
            for lecture in candidates:
                if lecture not in packs:
                    continue
                local = item["occurrences"][lecture]
                slide = next(row for row in packs[lecture]["evidence"] if row["id"] == local)
                text = " ".join(str(slide.get("content", "")).split()).casefold()
                transcripts = " ".join(str(row.get("text", row.get("content", ""))) for row in packs[lecture]["evidence"] if row["id"].startswith("T")).casefold()
                if len(text.split()) >= 8 and text in " ".join(transcripts.split()):
                    matches.append(lecture)
            if len(matches) == 1:
                choice = {"owner": matches[0], "status": "taught"}
        from .lesson_organization import provisional_choice, validate_links
        if choice is None:
            choice = provisional_choice(item, packs)
        validate_links(choice, candidates, packs)
        owner = choice["owner"]
        if owner in packs and choice['status'] != 'deferred':
            local = item["occurrences"][owner]
            slide = next(row for row in packs[owner]["evidence"] if row["id"] == local)
            _structural_review(choice, slide, packs[owner])
            if not str(slide.get("content", "")).strip() and not any(v.get("evidence_id") == local and v.get("image_path") and Path(v["image_path"]).is_file() for v in packs[owner].get("visuals", [])):
                unresolved.append({"canonical_slide_id": canonical, "reason": "textless slide needs a readable source image before generation", "candidates": ["provide a verified source image", "provide an accessible text source"]})
        owners[canonical] = deepcopy(choice)
    for canonical, choice in owners.items():
        if choice["status"] != "supplement":
            if choice.get("anchor"):
                raise WorkflowError("Only supplementary slide choices may specify anchors")
            continue
        lecture = choice["owner"]
        item = inventory[canonical]
        neighbours = [(other["page"], key) for key, other in inventory.items() if key != canonical and other["source_sha256"] == item["source_sha256"] and key in owners and owners[key]["owner"] == lecture and owners[key]["status"] != "supplement"]
        preceding = max((entry for entry in neighbours if entry[0] < item["page"]), default=None)
        following = min((entry for entry in neighbours if entry[0] > item["page"]), default=None)
        suggested = {}
        if preceding:
            suggested["after"] = inventory[preceding[1]]["occurrences"][lecture]
        if following:
            suggested["before"] = inventory[following[1]]["occurrences"][lecture]
        anchor = choice.get("anchor") or suggested
        valid_ids = {row["id"] for row in packs[lecture]["evidence"]}
        if not isinstance(anchor, dict) or not anchor or set(anchor) - {"before", "after"} or any(value not in valid_ids or value == item["occurrences"][lecture] for value in anchor.values()):
            unresolved.append({"canonical_slide_id": canonical, "reason": "supplementary material needs a reliable inline placement", "candidates": suggested})
        else:
            choice["anchor"] = anchor
    return owners, unresolved


def batch_notes_schema(*, autonomous_organization=False) -> dict:
    note = deepcopy(notes_schema(compact=True))
    props = note["properties"]["blocks"]["items"]["properties"]
    props["coverage_role"] = {"type": "string", "enum": ["full", "supplement", "reference", "new_insight"]}
    props["prior_lecture_id"] = {"type": "string"}
    note["properties"]["blocks"]["items"]["required"].append("coverage_role")
    schema = {"type": "object", "additionalProperties": False, "properties": {"lessons": {"type": "array", "items": {"type": "object", "additionalProperties": False, "properties": {"lecture_id": {"type": "string"}, "notes": note}, "required": ["lecture_id", "notes"]}}}, "required": ["lessons"]}
    if autonomous_organization:
        from .lesson_organization import integrated_schema
        schema['properties']['organization'] = integrated_schema()
        schema['properties']['organization']['items']['required'].append('owner')
        schema['required'].append('organization')
    return schema


def _request(plan: dict, lectures: list[str], run_dir: Path, continuity: list[dict]) -> tuple[ProviderRequest, dict]:
    shared, unique, counters, maps, visuals = [], {}, {}, {}, {}
    primary={(lecture,row['id']):row for lecture in lectures for row in plan['packs'][lecture]['evidence']
             if row.get('origin_lecture_id',lecture)==lecture}
    for lecture in lectures:
        pack = plan["packs"][lecture]
        maps[lecture] = {}
        for item in pack["evidence"]:
            canonical = item.get("canonical_slide_id")
            original=item;origin=lecture
            if plan.get('progressive_protocol')==3 and str(item['id']).startswith('T'):
                origin=item.get('origin_lecture_id',lecture)
                original=primary.get((origin,item.get('origin_evidence_id',item['id'])),item)
            key = canonical or _hash({"lecture": origin, "evidence": original})
            if key not in unique:
                prefix = str(item["id"])[0]
                counters[prefix] = counters.get(prefix, 0) + 1
                unique[key] = f"{prefix}{counters[prefix]:03d}"
                shared.append({**original, "id": unique[key]})
            maps[lecture][item["id"]] = unique[key]
        for visual in pack.get("visuals", []):
            identifier = maps[lecture].get(visual.get("evidence_id"))
            if identifier and visual.get("visual_decision") != "exclude":
                candidate = {**visual, "evidence_id": identifier}
                if visual.get("image_path"):
                    original = Path(visual["image_path"])
                    if not original.is_file():
                        raise WorkflowError("Source slide image is missing; prepare again")
                    digest = file_sha256(original)
                    candidate["original_image_path"] = str(original)
                    candidate["image_sha256"] = digest
                    name = identifier if plan.get('progressive_protocol') == 3 else digest
                    candidate["image_path"] = str(run_dir / "visuals" / (name + original.suffix))
                alignment = deepcopy(candidate.get("alignment", {}))
                if alignment.get("transcript_id") in maps[lecture]:
                    alignment["transcript_id"] = maps[lecture][alignment["transcript_id"]]
                candidate["alignment"] = alignment
                # Prefer the owner's image path so permitted provenance is deterministic.
                canonical = next((row.get("canonical_slide_id") for row in pack["evidence"] if row["id"] == visual.get("evidence_id")), None)
                if identifier not in visuals or (canonical in plan["ownership"] and plan["ownership"][canonical]["owner"] == lecture):
                    visuals[identifier] = candidate
    ownership = []
    for canonical, choice in plan["ownership"].items():
        occurrences = plan["inventory"][canonical]["occurrences"]
        local = next((maps[lecture][occurrences[lecture]] for lecture in lectures if lecture in occurrences), None)
        if local:
            owner = choice["owner"]
            anchor = {direction: maps[owner][value] for direction, value in choice.get("anchor", {}).items()} if owner in maps else {}
            ownership.append({"canonical_slide_id": canonical, "evidence_id": local, **choice, "anchor": anchor})
    pack = {"lecture_id": lectures[0], "course": {"code": plan["course_code"]}, "evidence": shared, "visuals": list(visuals.values()),
            "directives": [{"lecture_id": lecture, "imported_markers": plan["packs"][lecture].get("directives", [])}
                           for lecture in lectures if plan["packs"][lecture].get("directives")]}
    for choice in ownership:
        choice["uses"] = {lesson: {**use, "evidence_ids": [maps[lesson][i] for i in use["evidence_ids"]]} for lesson, use in choice.get("uses", {}).items() if lesson in maps}
    context = {"revision_id": plan.get('fingerprint'), "lessons": lectures, "lesson_evidence": {lecture: list(maps[lecture].values()) for lecture in lectures}, "ownership": ownership, "continuity": [{key: value for key, value in entry.items() if key != "narrative_fingerprints"} for entry in continuity]}
    if plan.get('progressive_protocol')==3:
        # Input contains each original turn once. Per-document aliases may also
        # cite the other selected lecture, but never relabel it as current speech.
        context['lesson_evidence']={lecture:[maps[lecture][row['id']] for row in plan['packs'][lecture]['evidence']
            if not row['id'].startswith('T') or row.get('origin_lecture_id',lecture)==lecture] for lecture in lectures}
    required=[choice['evidence_id'] for choice in ownership if choice.get('required_visual')]
    if required:
        if plan['style'].get('image_policy')=='none' or plan['style'].get('image_limit')==0:
            raise WorkflowError('Required source figures conflict with the frozen no-image preference')
        if any(not visuals.get(identifier,{}).get('image_path') for identifier in required):
            raise WorkflowError('A required source figure has no available image; prepare its source before generation')
        context['required_visual_ids']=required
    joint=plan.get('progressive_protocol')==3  # writing_request states the task; the engine settles the pages.
    if joint:
        context['autonomous_organization']=bool(plan.get('autonomous_organization'))
        context['earlier_lessons']=plan.get('earlier_lessons',[])
    elif plan.get('autonomous_organization'):
        context.update(autonomous_organization=True, final_selected_lesson=lectures[-1] == plan['lectures'][-1],
            organization_instructions=("Read all selected complete transcripts and the unique shared deck. While writing, assign each unresolved page an explicit owner lecture_id from the selected lessons. "
                "Use taught only with that owner's T evidence_ids; use supplement for unspoken supplied slide content inline near its related concept. "
                "Cover every provided teaching page across the selected lessons, including when only one lesson is selected. Never leave pending pages, ask the user to map slides, or assign leftovers to the last lesson by default. "
                "Choose the best thematic placement using all transcripts; never invent teaching or duplicate a settled main explanation. "
                "Do not change already settled prior ownership. Material exemption needs a visually inspected title/divider structural_review bound to its actual source image hash; never exempt code, data or diagrams."))
        if plan['style'].get('slide_scope')=='lecture':
            context['slide_scope']='lecture'
            context['organization_instructions']=(
                'Follow the actual progress of the professor in the complete selected transcripts. '
                'Assign each covered slide to its main selected lesson; integrate explanations once without duplicating the shared deck. '
                'Stop at the last selected lecture boundary. Mark not-yet-reached pages pending, owned by the last selected lesson, '
                'with a concrete reason and its actual T boundary evidence_ids. They are preserved for the next lecture, not discarded. '
                'Do not invent supplementary chapters solely to explain the unreached remainder. When several lectures are selected, '
                'use all their transcripts before deferring pages. Keep settled prior ownership; use brief references instead of repeating it. '
                'Pending does not mean permanently excluded or inspected: do not open future images just to classify exclusions. '
                'Explicitly requested figures cannot be deferred. Use material only for inspected structural covers/dividers. '
                'Follow the saved course writing style and detail; do not impose a page or word target.')
        if plan.get('organization_mode') == 'progressive_legacy':
            context['organization_instructions'] = (
                'Continue this historical progressive job without rewriting completed lessons. '
                'Resolve visible provisional pages using the current complete transcript; pending is allowed only before a later selected lesson. '
                'Use taught only with current T evidence, supplement for unspoken supplied content, '
                'and settle every remaining page by the last selected lesson. Preserve settled prior ownership. '
                'Structural exemptions still require inspected title/divider source image hashes.')
    if joint:
        context.update(progressive_protocol=3, risk_policy_version=6)
    elif plan.get('progressive_protocol') == 2:
        context['progressive_protocol'] = 2
        if plan.get('risk_policy_version'):
            context['risk_policy_version'] = plan['risk_policy_version']
        from .visual_memory import load
        prior_proof = run_dir/'progressive-v2/request.json'
        if prior_proof.is_file():
            context['cached_visual_inspections'] = json.loads(prior_proof.read_text())['batch_context'].get('cached_visual_inspections',[])
        else:
            context['cached_visual_inspections'] = load(Path(plan['workspace_state'])/'visual-inspections',
                pack['visuals'],plan['requested_model']) if plan.get('workspace_state') else []
    schema = (answer_schema() if joint else
              batch_notes_schema(autonomous_organization=plan.get('autonomous_organization', False)))
    request = ProviderRequest(lectures[0], plan["course"], {}, plan["requested"], source_pack=pack, run_dir=run_dir,
                              style=plan["style"], response_schema=schema, batch_context=context)
    return request, maps


def _launch_check(request: ProviderRequest) -> dict:
    # Same argument payloads as adapters, with conservatively longer file names.
    context = _stage_agy_context(request, request.run_dir.resolve(), write=False) if request.requested.provider == "agy" else None
    prompt = _prompt(request, context=context)
    settings = codex_settings if request.requested.provider == "codex" else provider_override_flags
    command = [request.requested.provider, *settings(request.requested)]
    if (request.batch_context or {}).get("progressive_protocol") == 3:
        prompt = "-"  # On stdin, for every provider.
    if request.requested.provider == "codex":
        command += ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", *CODEX_WRITER, "--output-schema", str(request.run_dir / ("x" * 64 + ".schema.json")), "--output-last-message", str(request.run_dir / ("x" * 64 + ".final.json")), prompt]
    else:
        schema = _agy_schema(request.response_schema) if request.requested.provider == "agy" else request.response_schema
        # Claude Code reads the prompt on stdin, so it never counts here.
        command += ["--print", *([prompt] if request.requested.provider == "agy" else []), "--output-format", "json", "--mode" if request.requested.provider == "agy" else "--permission-mode", "plan", "--no-session-persistence", "--json-schema", json.dumps(schema, ensure_ascii=False), "--add-dir", str(request.run_dir)]
    return validate_command_size(command, provider_environment())


def _fits(request: ProviderRequest, count: int, budget: BatchBudget) -> bool:
    _launch_check(request)
    joint = bool((request.batch_context or {}).get('autonomous_organization'))
    if budget.verified_for_model != request.requested.model:
        unspecified = all(value is None for value in asdict(budget).values())
        return count == 1 or (joint and unspecified)
    # Conservative text estimate, not a measured tokenizer count or proof of
    # hidden CLI context. Enforce known bounds even if image costs are unknown.
    upper_bound = len(_prompt(request).encode()) + len(json.dumps(request.response_schema).encode())
    images = sum(bool(item.get('image_path')) for item in request.source_pack.get('visuals', []))
    upper_bound += images * (budget.visual_tokens_per_image or 0)
    reserve = count * budget.output_reserve_per_lesson if budget.output_reserve_per_lesson is not None else None
    if reserve is not None and budget.output_tokens is not None and reserve > budget.output_tokens:
        return False
    if budget.context_tokens is not None and upper_bound + (reserve or 0) > budget.context_tokens:
        return False
    verified = all(value is not None for value in (budget.context_tokens, budget.output_tokens, budget.output_reserve_per_lesson))
    if not verified or (images and budget.visual_tokens_per_image is None):
        return count == 1 or joint
    return True


def job_name(lectures: list[str], generation_id: str | None = None) -> str:
    """The same lessons always have the same job; writing them from the start makes another one."""
    return lectures[0].rsplit('-L', 1)[0] + '-' + _hash([lectures, generation_id] if generation_id else lectures)[:12]


def plan_batch(workspace: Workspace, course_code: str, lesson_numbers: list[int], *, provider: str | None = None,
               quality: str = "standard", selection: dict | None = None, budgets: BatchBudget | dict | None = None,
               instructions: str = "", image_limit: int | None = None, speaker_focus: str | None = None, context_lessons: list[str] | None = None, autonomous_organization: bool = False,
               writing_snapshot: dict | None = None, progressive_protocol: int | None = None, generation_id: str | None = None) -> dict:
    """Inspect existing prepared packs; write nothing and invoke no provider."""
    code = course_code.upper()
    if selection is not None and not isinstance(selection, dict):
        raise WorkflowError("Selection must be an object mapping canonical slide IDs")
    if not lesson_numbers or any(type(number) is not int or number < 1 or number > 99 for number in lesson_numbers):
        raise WorkflowError(TOO_HIGH)
    lectures = [f"{code}-L{number:02d}" for number in sorted(set(lesson_numbers))]
    for lecture in lectures:
        parse_lecture_id(lecture)
    context_lessons = sorted(set(context_lessons or []))
    if any(parse_lecture_id(value)[0] != code for value in context_lessons):
        raise WorkflowError('Context lessons must belong to the selected course')
    if any(isinstance(choice, dict) and choice.get('status') == 'deferred'
           and choice.get('review_before') not in lectures for choice in (selection or {}).values()):
        raise WorkflowError('A deferred slide must be reviewed within the selected prepared lesson range')
    configuration = workspace.configuration_store().load()
    from .memory import generation_course
    course = generation_course(_course(configuration, code))
    # Onboarding progress is administrative, never an input to lesson writing.
    course.pop('context_setup', None)
    if speaker_focus is not None:
        if speaker_focus not in {"lecture", "professor"}:raise WorkflowError("Invalid speaker_focus")
        course['speaker_focus']=speaker_focus
    requested = resolve_model(configuration, provider, quality)
    style = _style(configuration, code, instructions, image_limit)
    if writing_snapshot:
        if writing_snapshot.get("course_code") != code or writing_snapshot.get("lectures") != lectures:
            raise WorkflowError("Writing snapshot does not match selected course and lessons")
        course = deepcopy(writing_snapshot["course"])
        style = deepcopy(writing_snapshot["style"])
        if instructions.strip():
            style["lesson_instructions"] = instructions.strip()
        if image_limit is not None:
            style["image_limit"] = image_limit
        if speaker_focus:
            course["speaker_focus"] = speaker_focus
        old_model = writing_snapshot["requested_model"]
        if provider in (None, old_model["provider"]) and quality in (None, old_model["quality"]):
            requested = RequestedModel(**old_model)
    batch_id = job_name(lectures, generation_id)
    historical = workspace.runs_dir / '_batches' / batch_id / 'manifest.json'
    if historical.is_file():
        old_course = _read(historical).get('course')
        def academic(value):
            value = deepcopy(value)
            value.pop('publication', None)
            return value
        if old_course and academic(old_course) == academic(course):
            # Publication is an administrative choice read afresh by update.
            # Keep the exact original writing snapshot, never invalidate paid
            # content just because the user enabled review before delivery.
            course = deepcopy(old_course)
    budget = budgets if isinstance(budgets, BatchBudget) else BatchBudget(**(budgets or {}))
    gone = [] if progressive_protocol == 3 else None
    try:
        packs, snapshots, inventory, context_sources = _prepared_context(workspace, lectures, context_lessons, selection, autonomous_organization, progressive_protocol==3,style.get('slide_scope')=='lecture', gone, progressive_protocol==3 and _answered(workspace, batch_id, style))
    except WorkflowError:
        pending = []
        for lecture in lectures + context_lessons:
            try:
                _packs(workspace, [lecture])
            except WorkflowError as error:
                pending.append({"lecture_id": lecture, "reason": str(error)})
        if not pending:raise
        return {"status": "NEEDS_PREPARATION", "course_code": code, "lectures": lectures, "batch_id": batch_id,
                "requested_model": asdict(requested), "style": style, "selection": selection, "budgets": asdict(budget),
                "request_options": {"instructions": instructions, "image_limit": image_limit},
                "lessons_needing_preparation": pending, "published_to_word": False}
    prior_choices, prior_unresolved, prior_snapshots, prior_continuity = _published_history(workspace, code, lectures, inventory, as_saved=progressive_protocol == 3)
    explicit = selection or {}
    if not isinstance(explicit, dict):
        raise WorkflowError("Selection must be an object mapping canonical slide IDs")
    # Prior organization is context, not an immutable academic decision. A
    # changed published placement is recorded with the affected lessons below.
    ownership, unresolved = _owners(inventory, packs, {**({} if progressive_protocol == 2 and generation_id else prior_choices), **explicit})
    history_warnings = prior_unresolved
    if prior_unresolved and not explicit and progressive_protocol != 3:
        unresolved.extend(prior_unresolved)
    from .lesson_organization import pending_organization
    organization_pending = pending_organization(ownership, lectures, packs)
    payload = {"course_code": code, "lectures": lectures, "sources": snapshots, "ownership": ownership,
               "organization_pending": organization_pending,
               "review_assets": {choice['structural_review']['source_image']['path']: choice['structural_review']['image_sha256'] for choice in ownership.values() if choice.get('structural_review', {}).get('source_image')},
               "context_sources": context_sources, "context_lessons": context_lessons,
               "context_evidence": {l: [{'id': r['id'], 'origin_lecture_id': r['origin_lecture_id'], 'origin_evidence_id': r['origin_evidence_id']} for r in p['evidence'] if r.get('origin_lecture_id')] for l, p in packs.items()},
               "requested_model": asdict(requested), "style": style, "course": course, "budgets": asdict(budget),
               "prior_publications": prior_snapshots, "prior_continuity": prior_continuity,
               "history_warnings": history_warnings,
               "related_lessons": sorted({choice["owner"] for key, choice in prior_choices.items() if key in explicit and explicit[key] != choice}),
               "selection": selection, "request_options": {"instructions": instructions, "image_limit": image_limit, **({"speaker_focus":speaker_focus} if speaker_focus else {})},
               "contract": BATCH_CONTRACT_VERSION, "generation_contract": GENERATION_CONTRACT_VERSION,
               "prompt_contract": _hash([file_sha256(Path(__file__).with_name(name)) for name in ("providers.py", "writing_request.py")])}
    if autonomous_organization:
        payload['autonomous_organization'] = True
        payload['organization_mode'] = (writing_snapshot or {}).get('organization_mode', 'joint')
    if progressive_protocol is not None:
        payload['progressive_protocol'] = progressive_protocol
    if progressive_protocol == 2:
        policy = (writing_snapshot or {}).get('risk_policy_version', 1) if writing_snapshot is not None else CURRENT_RISK_POLICY
        if policy >= 2:
            payload['risk_policy_version'] = policy
    if generation_id is not None:
        payload['generation_id'] = generation_id
    fingerprint = _hash(payload)
    plan = {**payload, "batch_id": batch_id, "fingerprint": fingerprint, "status": "NEEDS_SELECTION" if unresolved else "PLANNED",
            "unresolved": unresolved, "groups": [], "published_to_word": False,
            "budget_basis": "verified_context_output_and_cli" if budget.verified_for_model == requested.model and all(value is not None for value in (budget.context_tokens, budget.output_tokens, budget.output_reserve_per_lesson)) and (not any(v.get("image_path") for pack in packs.values() for v in pack.get("visuals", [])) or budget.visual_tokens_per_image is not None) else "cli_only_model_limits_unknown"}
    if (autonomous_organization and len(lectures) > 1 and plan['organization_mode'] == 'joint'
            and plan['budget_basis'] == 'cli_only_model_limits_unknown'):
        plan['warnings'] = [{'code': 'UNVERIFIED_MODEL_LIMITS',
            'message': 'L’assistente AI non dichiara quanto testo può leggere: provo con tutti i file, senza tagliare nulla. Se si ferma, il lavoro fatto resta salvato.'}]
    moved = {lecture: sorted({row['name'] for row in gone if row['lecture_id'] == lecture}) for lecture in lectures} if gone else {}
    notices = [{'lecture_id': lecture, 'code': 'source_missing', 'reason': f"Questi file sono stati spostati o modificati: {', '.join(names)}. Ho usato il testo e le immagini già letti."}
               for lecture, names in moved.items() if names]
    notices += [{'lecture_id': lecture, 'code': 'slide_not_seen', 'reason': f"Slide fatte solo di immagini, che MyNotes non ha potuto vedere: {page_list(packs[lecture]['unseen_pages'])}. "
                 "Quello che mostrano manca negli appunti. Salvale in PDF, oppure installa LibreOffice, e chiedi di nuovo gli appunti."}
                for lecture in lectures if packs[lecture]['unseen_pages']]
    notices += spoken_language.warnings(packs)
    if progressive_protocol == 3:
        for row in prior_unresolved:
            number = int(row['lecture_id'].rsplit('-L', 1)[1])
            notices.append({'code': 'earlier_lesson_unread', 'reason': (
                f"Non riesco a leggere gli appunti salvati della lezione {number}: controlla che questa lezione non ne ripeta le slide." if 'detail' in row else
                f"Queste slide sono anche della lezione {number}, che è già nel Word: controlla che gli appunti non ripetano le stesse spiegazioni.")})
    if notices:
        plan['warnings'] = plan.get('warnings', []) + notices
    if unresolved:
        return plan
    runtime = {**plan, "packs": packs, "inventory": inventory, "requested": requested, "workspace_state":str(workspace.state_dir)}
    if progressive_protocol == 3:
        runtime['earlier_lessons'] = earlier_lessons(workspace, lectures[0])
    remaining = list(lectures)
    prior_count = 0
    while remaining:
        chosen = None
        progressive = plan.get('organization_mode') == 'progressive_legacy'
        counts = ([1] if progressive else [len(remaining)]) if autonomous_organization else range(len(remaining), 0, -1)
        for count in counts:
            group = remaining[:count]
            if not autonomous_organization and len(group) > 1 and any(row['review_before'] in group for row in organization_pending):
                continue  # A deferred boundary must be reviewed before writing the next lesson.
            request, _ = _request(runtime, group, workspace.runs_dir / "_batches" / batch_id / fingerprint / f"group-{len(plan['groups']):03d}", prior_continuity + [{"lecture_id": lectures[index], "topics": ["x" * 100] * 30, "recap": "x" * 1600} for index in range(prior_count)])
            # Quality passes resend the prior draft. Reserve its complete
            # previous-output budget conservatively before choosing a group.
            if len(QUALITY_PHASES[requested.quality]) > 1 and budget.output_reserve_per_lesson:
                request = with_phase(request, "scoped_review", "thorough", {"reserved_prior_draft": "x" * (budget.output_reserve_per_lesson * count * 4)})
            try:
                fits = _fits(request, count, budget)
            except CommandSizeError:
                fits = False
            if fits:
                chosen = group
                break
        if chosen is None:
            if autonomous_organization and len(remaining) > 1:
                raise WorkflowError('Joint lessons exceed configured context/output/image or CLI limits, or supplied limits name another model. No provider was invoked; the shared deck was not split or truncated.')
            raise WorkflowError(f"Prepared lesson {remaining[0]} cannot fit verified request limits; split its sources explicitly. No evidence was removed or provider invoked.")
        plan["groups"].append(chosen)
        remaining = remaining[len(chosen):]
        prior_count += len(chosen)
    return plan


def _remap_notes(notes: dict, mapping: dict) -> dict:
    reverse = {global_id: local for local, global_id in mapping.items()}
    def visit(value, field=None):
        if isinstance(value, dict):
            return {key: visit(item, key) for key, item in value.items()}
        if isinstance(value, list):
            return [visit(item, "evidence_id" if field == "evidence_ids" else None) for item in value]
        if field in {"evidence_id", "visual_id"}:
            return reverse.get(value, value)
        return value
    return visit(notes)


def _normalized(block: dict) -> str:
    if block["kind"] == "visual":
        return ""
    if block.get("text") in {words["supplement"] + "." for words in LABELS.values()}:
        return ""
    content = {key: block[key] for key in ("text", "items", "rows", "expression") if key in block}
    if "text" in content:
        content["text"] = next((content["text"].removeprefix(start) for start in map(supplement, LABELS) if content["text"].startswith(start)), content["text"])
    text = json.dumps(content, ensure_ascii=False)
    return " ".join(re.sub(r"\[\[term:([^\]]+)\]\]|\*\*", lambda match: match.group(1) or "", text).casefold().split())


def _validate_group(response: ProviderResponse, plan: dict, lectures: list[str], maps: dict, *, final_phase: bool, continuity: list[dict]) -> dict:
    editorial_coverage=(plan['style'].get('slide_scope')=='lecture' and plan['requested_model']['quality'] in {'base','standard'})
    from .evidence_refs import normalize_references, EvidenceReferenceError
    valid_ids = {i for mapping in maps.values() for i in mapping.values()}
    try:
        normalized, _ = normalize_references(response.notes, valid_ids)
    except EvidenceReferenceError as error:
        raise WorkflowError(str(error)) from error
    from .generation_diagnostics import recap_language_defects
    language_defects = recap_language_defects(response, plan, lectures, maps) if final_phase else []
    if language_defects and plan.get('progressive_protocol')==3:
        from .note_assembly import attach_comments
        from .progressive_review import digest
        for defect in language_defects:
            note=next(row['notes'] for row in normalized['lessons'] if row['lecture_id']==defect['lecture_id'])
            block=note['blocks'][int(defect['path'][7:-1])]
            attach_comments(note,[{'block_sha256':digest(block),'issue_code':'minor_editorial',
                'reason':'Il riepilogo sembra in inglese anziché in italiano, come avevi chiesto. Il testo è rimasto com’era.'}])
        language_defects=[]
    if language_defects:
        first = language_defects[0]
        block = next(r for r in response.notes['lessons'] if r['lecture_id'] == first['lecture_id'])['notes']['blocks'][int(first['path'][7:-1])]
        error = ContentRevisionError(first['lecture_id'], int(first['path'][7:-1]), block, first['reason'])
        error.defects = language_defects
        raise error
    from .generation_diagnostics import group_defects
    defects=group_defects(response,plan,lectures,maps)
    if defects:
        error=WorkflowError("A study summary must remain a brief reference; local content validation requires review: " + "; ".join(f"{d['lecture_id']} {d['path']} {d['code']}" for d in defects))
        error.defects=defects
        raise error
    entries = normalized.get("lessons")
    if not isinstance(entries, list) or [row.get("lecture_id") for row in entries if isinstance(row, dict)] != lectures or len(entries) != len(lectures):
        raise WorkflowError("Batch response must contain each selected lesson exactly once in numeric order")
    notes_by_lesson, duplicate_texts = {}, {}
    for prior in continuity:
        for text in prior.get("narrative_fingerprints", []):
            duplicate_texts[text] = prior["lecture_id"]
    for row in entries:
        lecture = row["lecture_id"]
        if not isinstance(row.get("notes"), dict):
            raise WorkflowError("Batch lesson requires structured notes")
        notes = _remap_notes(row["notes"], maps[lecture])
        pack = plan["packs"][lecture]
        # Ownership is authoritative application metadata. A writer need not
        # spend tokens excluding untouched slides belonging to other lessons.
        # Cited foreign pages keep their evidence links. An unused foreign
        # figure may be excluded without claiming a second inspection.
        cited = {identifier for block in notes.get('blocks', []) for identifier in block.get('evidence_ids', [])}
        coverage = {item.get('evidence_id') for item in notes.get('evidence_coverage', [])}
        visuals = {item.get('evidence_id') for item in notes.get('visual_decisions', [])}
        available_visuals = {item.get('evidence_id') for item in pack.get('visuals', []) if item.get('visual_decision') != 'exclude'}
        for item in pack['evidence']:
            identifier, canonical = item['id'], item.get('canonical_slide_id')
            owner = plan['ownership'].get(canonical, {}).get('owner')
            deferred = plan['ownership'].get(canonical, {}).get('status') in {'deferred', 'pending'}
            if not owner or (owner == lecture and not deferred):
                continue
            reason = (f'Course pool pending later transcript review; not covered in this lesson.'
                      if deferred else f'Assigned by the reviewed batch ownership ledger to {owner}; not used in this lesson.')
            if identifier not in coverage and identifier not in cited:
                notes['evidence_coverage'].append({'evidence_id': identifier, 'disposition': 'excluded', 'reason': reason})
            if (identifier in available_visuals and identifier not in visuals
                    and not any(b.get('kind')=='visual' and b.get('visual_id')==identifier for b in notes['blocks'])):
                visual_reason=(f'Figure not selected in this lesson; main page explanation belongs to {owner}. Narrative citations remain intact.' if identifier in cited else reason)
                notes['visual_decisions'].append({'evidence_id': identifier, 'decision': 'exclude', 'reason': visual_reason, 'inspected': False})
        source_root = Path(plan["sources"][lecture]["path"]).parent.parent
        if plan.get('progressive_protocol') == 3:
            pages = {maps[lecture].get(item['id'], item['id']): item['page'] for item in pack['evidence'] if item.get('page')}
            notes = name_slides(settle_figures(notes, pack, plan["style"], source_root), pages)
        notes = _validate_candidate_notes(notes, lecture, pack, source_root=source_root,
                                          style=plan["style"], final_phase=final_phase)
        if plan["style"].get("image_limit") is not None and sum(v.get("decision") == "include" for v in notes["visual_decisions"]) > plan["style"]["image_limit"]:
            raise WorkflowError("Batch lesson exceeds its image limit")
        local_slides = {item["id"]: item["canonical_slide_id"] for item in pack["evidence"] if item.get("canonical_slide_id")}
        local_evidence = {item["id"]: item for item in pack["evidence"]}
        decisions = {entry["evidence_id"]: entry for entry in notes["visual_decisions"]}
        primary, placements, supplement_labels = set(), {}, {}
        for index, block in enumerate(notes["blocks"]):
            if block["kind"] not in NARRATIVE_KINDS:
                # Recaps may link any lesson. They do not establish coverage.
                continue
            slides = {local_slides[identifier] for identifier in block["evidence_ids"] if identifier in local_slides}
            for identifier in block["evidence_ids"]:
                placements.setdefault(identifier, []).append(index)
            for canonical in slides:
                owner = plan["ownership"][canonical]
                role = block.get("coverage_role")
                if owner['status'] in {'deferred', 'pending'} and role != 'reference':
                    degrade(ContentRevisionError(lecture, index, block, 'Deferred slide needs placement review before substantive explanation'))
                use = owner.get('uses', {}).get(lecture)
                if (role == 'reference' and use and use['role'] in {'introduction', 'development'}
                        and set(use['evidence_ids']) & set(block['evidence_ids'])):
                    # Legacy writers used "reference" for an actual taught
                    # introduction. Reclassify source-bound organization only;
                    # the original narrative and its receipt remain unchanged.
                    role = 'new_insight'; block['coverage_role'] = role
                if owner["owner"] == lecture:
                    if role not in {"full", "supplement", "reference", "new_insight"}:
                        raise ContentRevisionError(lecture, index, block, 'Slide explanation needs a declared coverage role')
                    if role == 'new_insight' and not any(identifier.startswith('T') and local_evidence.get(identifier, {}).get('origin_lecture_id', lecture) == lecture for identifier in block['evidence_ids']):
                        degrade(WorkflowError("New insight requires this lesson's transcript evidence"))
                    slide_id = plan["inventory"][canonical]["occurrences"][lecture]
                    if not editorial_coverage and not str(local_evidence[slide_id].get("content", "")).strip() and decisions.get(slide_id, {}).get("inspected") is not True:
                        degrade(WorkflowError("A textless slide explanation requires confirmed source image inspection"), 'slide_not_inspected', UNOPENED_SLIDE, block=block)
                    if role in {"full", "supplement", "new_insight"}:
                        primary.add(canonical)
                else:
                    # A main placement does not prohibit source-supported
                    # contributions elsewhere, in either chronological direction.
                    use = owner.get("uses", {}).get(lecture)
                    local_turns = {identifier for identifier in block["evidence_ids"]
                                   if identifier.startswith("T") and local_evidence.get(identifier, {}).get("origin_lecture_id", lecture) == lecture}
                    if role == "new_insight" and not local_turns:
                        degrade(WorkflowError("New insight requires this lesson's transcript evidence"))
                    if role in {"full", "supplement"}:
                        degrade(ContentRevisionError(lecture, index, block, "A non-owned slide cannot have another full main explanation; use a reference or a distinct transcript-supported new_insight in another lesson"))
                    if role not in {"reference", "new_insight", "full", "supplement"}:
                        raise WorkflowError("A linked slide requires a declared coverage role")
                    if block.get("prior_lecture_id") not in {None, owner["owner"]}:
                        degrade(WorkflowError("Linked slide refers to the wrong main lesson"))
                        block["prior_lecture_id"] = owner["owner"]
                    slide_id = plan["inventory"][canonical]["occurrences"][lecture]
                    if not editorial_coverage and role!='reference' and not str(local_evidence[slide_id].get("content", "")).strip() and block["kind"] != "visual" and decisions.get(slide_id, {}).get("inspected") is not True:
                        degrade(WorkflowError("A textless slide explanation requires confirmed source image inspection"), 'slide_not_inspected', UNOPENED_SLIDE, block=block)
                    if use and use["role"] == "supplement" and block["kind"] == "paragraph" and not block.get("supplement_labelled"):
                        prefix = supplement(plan["course"].get("languages", {}).get("notes"))
                        block["text"] = prefix + block["text"]
                        block["supplement_labelled"] = True
            text = _normalized(block)
            digest = _hash(text) if text and len(text) >= 20 else None
            if digest and block.get("coverage_role") != "reference":
                if digest in duplicate_texts and duplicate_texts[digest] != lecture:
                    degrade(ContentRevisionError(lecture, index, block, "Batch repeats an identical narrative explanation across lessons"),
                            'repeated_passage', f'Lo stesso passaggio compare anche nella lezione {parse_lecture_id(duplicate_texts[digest])[1]}.', block=block)
                duplicate_texts[digest] = lecture
        required = {key for key, choice in plan["ownership"].items() if choice["owner"] == lecture and choice['status'] not in {'deferred', 'pending'}
                    and not _structural_review(choice, local_evidence[plan["inventory"][key]["occurrences"][lecture]], pack)}
        required |= {key for key, choice in plan["ownership"].items()
                     if choice.get("uses", {}).get(lecture, {}).get("role") in {"introduction", "development", "supplement"}}
        primary |= {key for key in required if any(
            block["kind"] in NARRATIVE_KINDS and block.get("coverage_role") in {"full", "supplement", "new_insight"}
            and plan["inventory"][key]["occurrences"][lecture] in block["evidence_ids"]
            for block in notes["blocks"])}
        if editorial_coverage and plan.get('progressive_protocol') != 3:
            reported={row['evidence_id']:row['disposition'] for row in notes['evidence_coverage']}
            primary|={key for key in required if reported.get(plan['inventory'][key]['occurrences'][lecture])=='used'}
        if required - primary:
            error = CoverageError([{"lecture_id":lecture, "evidence_id":plan["inventory"][key]["occurrences"][lecture],
                                  "source_file":local_evidence[plan["inventory"][key]["occurrences"][lecture]]["source_file"],
                                  "page":plan["inventory"][key]["page"], "canonical_slide_id":key,
                                  "reason":"No substantive owner explanation; headings/recaps do not establish coverage"}
                                 for key in sorted(required-primary)])
            degrade(error, 'slides_not_explained', f'Slide senza una spiegazione collegata negli appunti ({len(error.defects)}): {page_list(error.defects)}.')
        ignored = [{**item, 'source_file': local_evidence[item['occurrences'][lecture]]['source_file']} for key, item in plan['inventory'].items()
                   if plan['ownership'][key]['owner'] == lecture and plan['ownership'][key].get('reason') == UNASSIGNED_PAGE]
        if ignored:
            degrade(WorkflowError(UNASSIGNED_PAGE), 'slides_not_mentioned',
                    f'Il modello non ha detto nulla di queste slide ({len(ignored)}): {page_list(ignored)}. '
                    'Se sono state spiegate a lezione, mancano negli appunti.')
        for canonical in required:
            choice = plan["ownership"][canonical]
            if choice["owner"] != lecture or choice["status"] != "supplement":
                continue
            local_id = plan["inventory"][canonical]["occurrences"][lecture]
            positions = placements.get(local_id, [])
            if plan.get('progressive_protocol') == 3:
                # The writer orders topics by meaning; PDF neighbours are not anchors.
                # A page without its own passage is already in the coverage point.
                positions = [i for i in positions if notes['blocks'][i].get('coverage_role') != 'reference']
                if not positions:
                    continue
            elif plan.get('risk_policy_version',1)>=4:
                from .note_assembly import validate_supplement
                validate_supplement(notes,local_id,choice.get('anchor',{}))
            for direction, anchor in choice.get("anchor", {}).items():
                if plan.get('progressive_protocol') == 3 or plan.get('risk_policy_version',1)>=4:continue
                anchor_positions = placements.get(anchor, [])
                if not anchor_positions or (direction == "before" and max(positions) >= min(anchor_positions)) or (direction == "after" and min(positions) <= max(anchor_positions)):
                    raise WorkflowError("Supplementary slide must appear inline at its selected topic anchors")
            for index in positions:
                block = notes["blocks"][index]
                if block["kind"] == "paragraph" and not block.get("supplement_labelled"):
                    prefix = supplement(plan["course"].get("languages", {}).get("notes"))
                    if not block["text"].startswith(prefix):
                        block["text"] = prefix + block["text"]
                    block["supplement_labelled"] = True
            first = min(positions)
            if notes["blocks"][first]["kind"] != "paragraph":
                supplement_labels.setdefault(first, []).append(local_id)
        # Anchors were validated above; placing a label immediately before its
        # first substantive block preserves their relative ordering.
        for index in sorted(supplement_labels, reverse=True):
            text = label("supplement", plan["course"].get("languages", {}).get("notes")) + "."
            notes["blocks"].insert(index, {"kind": "paragraph", "text": text,
                                          "evidence_ids": supplement_labels[index], "coverage_role": "supplement",
                                          "supplement_labelled": True})
        notes_by_lesson[lecture] = attach(notes)
    return notes_by_lesson


def _continuity(lecture: str, notes: dict, *, fresh: bool = False) -> dict:
    # Mechanical synopsis; never a separate provider call or independent evidence.
    # `fresh`: nobody else has these notes, they were just read from their file.
    narrative = [_normalized(block) for block in notes["blocks"] if block["kind"] in NARRATIVE_KINDS and block.get("coverage_role") != "reference"]
    return {"lecture_id": lecture, "topics": [block["text"] for block in notes["blocks"] if block["kind"] == "heading"],
            "recap": next((block["text"] for block in reversed(notes["blocks"]) if block["kind"] == "recap"), ""),
            "blocks": notes["blocks"] if fresh else deepcopy(notes["blocks"]),
            "source_links": sorted({identifier for block in notes["blocks"] for identifier in block.get("evidence_ids", [])}),
            "narrative_fingerprints": [_hash(text) for text in narrative if len(text) >= 20]}


def _unchanged(plan: dict, *, written=False) -> None:
    """Compare the planned inputs with the files. `written`: the notes already exist."""
    def source_path(value):
        path = Path(value)
        return path if path.is_absolute() else Path(plan.get('workspace_state', str(Path.cwd() / 'state'))).parent / path
    def changed(files):
        return [path for path, digest in files.items() if not source_path(path).is_file() or fingerprint(source_path(path)) != digest]
    if changed(plan.get('review_assets', {})):
        raise WorkflowError('An inspected source-planning image changed; retained writing preserved')
    # The course update has its own protection for Word files edited meanwhile.
    prior = {} if written else plan.get('prior_publications', {})
    for lecture, snapshot in {**plan["sources"], **plan.get("context_sources", {}), **prior}.items():
        error = WorkflowError(f"Sources changed during batch generation for {lecture}; prior candidates were preserved")
        error.code = 'changed_meanwhile'
        originals = changed({**snapshot['sources'], **snapshot['assets']})
        if originals and written:
            degrade(error, 'source_changed', 'Un file della lezione è cambiato da quando è cominciata la scrittura; gli appunti usano la versione '
                    f"precedente: {', '.join(sorted({Path(path).name for path in originals}))}.")
            originals = []
        if originals or changed({snapshot['path']: snapshot['sha256'], **snapshot.get('candidate', {}),
                                 **snapshot.get('published_word', {}), **snapshot.get('manifest', {})}):
            raise error


def _stage_visuals(request: ProviderRequest) -> None:
    for visual in request.source_pack.get("visuals", []):
        if not visual.get("original_image_path"):
            continue
        original = Path(visual["original_image_path"])
        target = Path(visual["image_path"])
        if file_sha256(original) != visual["image_sha256"]:
            raise WorkflowError("Source image changed before provider invocation")
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists() and file_sha256(target) != visual["image_sha256"]:
            raise WorkflowError("Staged batch visual is corrupted; inspect it before retrying")
        if not target.exists():
            shutil.copyfile(original, target)


def load_batch_manifest(workspace: Workspace, batch_id: str) -> dict:
    if not re.fullmatch(r"[A-Z0-9]+-[0-9a-f]{12}", batch_id):
        raise WorkflowError("Questo lavoro non è più nell’elenco: aggiorna la pagina. Gli appunti già nel Word sono al loro posto.")
    path = workspace.runs_dir / "_batches" / batch_id / "manifest.json"
    try:
        manifest = _read(path)
    except WorkflowError:
        manifest = _intact_copy(path)
        if manifest is None:
            raise
    if manifest.get("batch_id") != batch_id:
        raise WorkflowError("Saved manifest does not match the requested batch ID")
    return manifest


def _intact_copy(path: Path) -> dict | None:
    """A damaged description of a job is put back from the copy that each version of it keeps: its answer is paid for."""
    for copy in sorted(path.parent.glob("*/manifest.json"), key=lambda copy: copy.stat().st_mtime_ns, reverse=True):
        try:
            manifest = _read(copy)
        except WorkflowError:
            continue
        if manifest.get("batch_id") == path.parent.name:
            _save(path, manifest)
            return manifest
    return None


def generate_batch(workspace: Workspace, course_code: str, lesson_numbers: list[int], *, provider: str | None = None,
                   quality: str = "standard", selection: dict | None = None, budgets: BatchBudget | dict | None = None,
                   instructions: str = "", image_limit: int | None = None, plan_only: bool = False,
                   provider_adapter: ProviderAdapter | None = None, batch_id: str | None = None,
                   build_word: bool = False, repair_missing: bool = False, pause_after: str | None = None, speaker_focus: str | None = None, context_lessons: list[str] | None = None, autonomous_organization: bool = False, word_mode: str = "update",
                   writing_snapshot: dict | None = None, review_defects: dict | None = None, progressive_protocol: int | None = None, generation_id: str | None = None, reference_review: dict | None = None, leave_out: dict | None = None) -> dict:
    """Plan or resume ordered candidates. Requires already prepared source packs."""
    if word_mode not in {'update', 'standalone'}:
        raise WorkflowError('Word mode must be update or standalone')
    if autonomous_organization:
        word_mode = 'standalone'
    if writing_snapshot is None and batch_id:
        saved = load_batch_manifest(workspace, batch_id)
        if saved.get("course") and saved.get("style"):
            writing_snapshot = saved
    kwargs = dict(provider=provider, quality=quality, selection=selection, budgets=budgets, instructions=instructions, image_limit=image_limit, speaker_focus=speaker_focus, context_lessons=context_lessons, autonomous_organization=autonomous_organization,
                  writing_snapshot=writing_snapshot, progressive_protocol=progressive_protocol, generation_id=generation_id)
    plan = plan_batch(workspace, course_code, lesson_numbers, **kwargs)
    if review_defects is not None and (len(plan['groups']) != 1 or not autonomous_organization):
        raise WorkflowError('Reviewed block correction requires a joint notes batch; legacy progressive jobs retain their existing recovery path')
    if reference_review is not None and (not batch_id or len(plan['groups']) != 1 or not autonomous_organization or review_defects is not None):
        raise WorkflowError('Reference rectification requires a stopped joint batch, without narrative repair')
    if batch_id is not None and batch_id != plan["batch_id"]:
        raise WorkflowError("Resume batch ID does not match the selected course and lessons")
    if plan_only:
        return plan
    if plan["status"] != "PLANNED":
        _save(workspace.runs_dir / "_batches" / plan["batch_id"] / "manifest.json", plan)
        return plan
    with ExitStack() as locks:
        for lecture in plan["lectures"]:
            locks.enter_context(_generation_lock(workspace, lecture))
        locks.enter_context(collecting(progressive_protocol == 3))
        # Freeze preferences between the initial plan and the locked execution.
        kwargs["writing_snapshot"] = plan
        plan = plan_batch(workspace, course_code, lesson_numbers, **kwargs)
        if plan["status"] != "PLANNED":
            _save(workspace.runs_dir / "_batches" / plan["batch_id"] / "manifest.json", plan)
            return plan
        packs, snapshots, inventory, context_sources = _prepared_context(workspace, plan["lectures"], context_lessons, selection, autonomous_organization, progressive_protocol==3,plan['style'].get('slide_scope')=='lecture', [] if progressive_protocol==3 else None, progressive_protocol==3 and _answered(workspace, plan['batch_id'], plan['style']))
        if snapshots != plan["sources"]:
            raise WorkflowError("Sources changed while preparing the batch request; no provider was invoked")
        _published_history(workspace, plan["course_code"], plan["lectures"], inventory, as_saved=progressive_protocol == 3)
        runtime = {**plan, "packs": packs, "sources": snapshots, "inventory": inventory, "requested": RequestedModel(**plan["requested_model"]), "workspace_state":str(workspace.state_dir)}
        if progressive_protocol == 3:
            runtime['earlier_lessons'] = earlier_lessons(workspace, plan['lectures'][0])  # Not in the plan: see that module.
        root = workspace.runs_dir / "_batches" / plan["batch_id"]
        reference_path = root / 'reference-review.json'
        if reference_review is not None and progressive_protocol != 2:
            raise WorkflowError('Reference rectification requires a certified progressive v2 response')
        version_dir = root / plan["fingerprint"]
        effective_sources = deepcopy(snapshots)
        if context_sources or any(row.get('origin_lecture_id') for p in packs.values() for row in p['evidence']):
            for lecture in plan['lectures']:
                pack = packs[lecture]
                path = version_dir / 'source-context' / (lecture + '.json')
                atomic_json_write(path, pack)
                effective_sources[lecture] = {**snapshots[lecture], 'path': str(path), 'sha256': file_sha256(path)}
        manifest = version_dir / "manifest.json"
        prior_manifest = _read(root / "manifest.json") if (root/"manifest.json").exists() else None
        from .lesson_organization import organization_revision
        revision = organization_revision(prior_manifest, plan)
        revision_path = root / "revisions" / (plan["fingerprint"] + ".json")
        if revision is None and revision_path.is_file():
            revision = _read(revision_path)
        if revision:
            _save(root / "revisions" / (plan["fingerprint"] + ".json"), revision)
        runtime["organization_revision"] = revision
        prior_word_candidates = (prior_manifest or {}).get("word_candidates",{})
        if (saved := _spare(manifest)) is not None:
            if saved["fingerprint"] != plan["fingerprint"]:
                raise WorkflowError("Batch manifest fingerprint mismatch")
            prior_word_candidates = {**prior_word_candidates, **saved.get('word_candidates', {})}
        else:
            _save(manifest, plan)
            _save(root / "manifest.json", plan)
        state = WorkflowState(workspace.database_path)
        continuity, results, shared_attempts = deepcopy(plan.get("prior_continuity", [])), [], []
        from .generation_diagnostics import speaker_warning
        warnings=list(plan.get('warnings', [])) + [{"lecture_id":l,**warning} for l,p in packs.items()
                  if (warning:=speaker_warning(p,plan["course"].get("speaker_focus","lecture"))) is not None]
        word_candidates = {}; activity = {}; network_retries = 0
        generation_started = time.monotonic()
        budget_path=None;phase_budget=None
        from .publication import PublicationError
        try:
            for group_index, lectures in enumerate(plan["groups"]):
                pending = [row for row in plan.get('organization_pending', []) if row['review_before'] in lectures]
                if pending and not autonomous_organization:
                    waiting = {**plan, 'status': 'NEEDS_ORGANIZATION', 'completed_groups': group_index,
                        'candidates': results, 'word_candidates': word_candidates, 'shared_attempts': shared_attempts,
                        'activity': {}, 'problem': {'kind': 'SLIDE_PLACEMENT', 'lessons': lectures,
                            'slides': pending, 'next_action': 'review_transcript_and_resume_selection',
                            'saved_content_preserved': True}, 'warnings': warnings}
                    _save(manifest, waiting); _save(root/'manifest.json', waiting)
                    return waiting
                from .batch_recovery import attempt_record, compatible_response, historical_active_seconds, intent, repair_coverage, revised_response, bound_budget_checkpoints
                from .generation_budget import PhaseBudget, PhaseRecord, GenerationBudgetError
                budget_path = root / "active-budgets" / (_hash(intent(runtime,lectures,continuity)) + ".json")
                try:
                    phase_budget = PhaseRecord(budget_path, lectures) if progressive_protocol == 3 else PhaseBudget(budget_path, lectures,
                        previous_paths=(root/'active-budgets').glob('*.json'),
                        receipt_directories=bound_budget_checkpoints(root, runtime, lectures),
                        legacy_used_seconds=historical_active_seconds(root,runtime,lectures,continuity),
                        permit_local_recovery=True)
                except GenerationBudgetError as error:
                    raise WorkflowError(str(error)) from error
                def save_progress(status="RUNNING",problem=None):
                    progress={**plan,"status":status,"completed_groups":len({e['group'] for e in shared_attempts}),"shared_attempts":shared_attempts,
                              "candidates":results,"word_candidates":word_candidates,"activity":activity,
                              "network_retries":network_retries,"problem":problem,"warnings":warnings}
                    _save(manifest,progress);_save(root/"manifest.json",progress)
                activity={"pid":os.getpid(),"lessons":lectures,"status":"VALIDATING_CACHE"}
                save_progress()
                group_fingerprint = _hash({"lectures": lectures, "sources": {lecture: plan["sources"][lecture] for lecture in lectures},
                                           **({'context_sources': context_sources} if context_sources else {}),
                                           "ownership": {key: choice for key, choice in plan["ownership"].items() if any(lecture in inventory[key]["occurrences"] for lecture in lectures)},
                                           "requested": plan["requested_model"], "style": plan["style"], "course": plan["course"],
                                           "budgets": plan["budgets"], "contract": plan["contract"], "generation_contract": plan["generation_contract"],
                                           "prompt_contract": plan["prompt_contract"], "continuity": continuity,
                                           **({'autonomous_organization':True} if autonomous_organization else {}),
                                           **({'risk_policy_version':plan['risk_policy_version']} if plan.get('risk_policy_version') else {})})
                group_dir = checkpoint_folder(root, group_fingerprint)
                activity['checkpoint']=str(group_dir)
                version_group = version_dir / f"group-{group_index:03d}"
                request, maps = _request(runtime, lectures, group_dir, continuity)
                if progressive_protocol == 2:
                    request = replace(request, resume_authorized=batch_id is not None)
                retained_response = retained_origin = retained_lineage = None
                if autonomous_organization:
                    retained_response, retained_origin, retained_lineage = _autonomous_retained(root, request, runtime, lectures, continuity, maps)
                previous = None
                validated = None
                phases = []
                repair_lineage = None
                reference_lineage = None
                origin = None
                phase_metrics = []
                completed_path = group_dir / "complete.json"
                group_reused = completed_path.exists()
                if reference_review is not None and group_reused:
                    raise WorkflowError('Reference rectification cannot overwrite a completed candidate')
                _spare(version_group / "complete.json")
                if completed_path.exists() and (completed := _spare(completed_path)) is None:
                    group_reused = False
                if completed_path.exists():
                    notes = [(workspace.runs_dir / saved["lecture_id"] / "lecture_notes.candidate.json", saved["sha256"])
                             for saved in completed["candidates"] if saved["lecture_id"] not in (leave_out or {})]
                    if all(path.is_file() and _candidate_digest(path) == digest and receipt_intact(path) for path, digest in notes):
                        repair_lineage = completed.get("repair_lineage")
                    else:  # Lost, or other notes are there since: made again from the saved answer, and those are kept aside.
                        set_aside(completed_path)
                        group_reused = False
                phases_to_run = (("writing", "thorough"),) if progressive_protocol == 2 else QUALITY_PHASES[runtime["requested"].quality]
                for phase, context_mode in phases_to_run:
                    active = with_phase(request, phase, context_mode, previous)
                    checkpoint = group_dir / f"{phase}-{_hash(continuity)[:12]}.json"
                    phase_started = time.monotonic()
                    phase_wall = time.time()
                    validation_started = None
                    response = _saved_phase(checkpoint, previous, spare=progressive_protocol == 3)
                    returned = checkpoint.with_name("returned-" + checkpoint.name)
                    if response is None:
                        response = _saved_phase(returned, previous, spare=progressive_protocol == 3)
                    if response is None and phase == 'writing' and retained_response is not None:
                        response, origin, repair_lineage = retained_response, retained_origin, retained_lineage
                    if response is None and phase == "writing":
                        response,origin=revised_response(root,runtime,lectures,continuity)
                    if response is None and phase == "writing":
                        response,origin=compatible_response(root,runtime,lectures,continuity)
                        if response is not None:
                            _save_generation_phase(returned,previous,response)
                            atomic_json_write(group_dir/"reused-from.json",origin)
                    if response is not None and origin is not None and not returned.exists():
                        _save_generation_phase(returned, previous, response)
                        atomic_json_write(group_dir/"reused-from.json",origin)
                    if response is None and phase == 'writing' and progressive_protocol == 3:
                        response = _interrupted_answer(root, group_dir, active, runtime, lectures, continuity, maps)
                        if response is None and batch_id is not None:
                            response = _paid_before(root, active, runtime, lectures, maps)
                        if response is not None:
                            _save_generation_phase(returned, previous, response)
                    reused = response is not None
                    readable = None
                    if reused and progressive_protocol == 3:
                        if response.attempt_path and (written_in := Path(response.attempt_path).parent.parent) != group_dir and (written_in / 'request-intent.json').is_file():
                            readable, changed = _as_read(active, written_in, lectures, runtime, maps)
                            if asked := attempt_record(response.attempt_path).get('requested'):
                                active = replace(active, requested=RequestedModel(**asked))
                            if changed:
                                warnings += [{'lecture_id': lecture, 'code': 'source_changed', 'reason': 'I file di questa lezione sono cambiati dopo la scrittura: '
                                              'gli appunti seguono la versione precedente. Per usare quella di adesso, genera da capo.'} for lecture in lectures]
                        # A new engine version resumes in a new folder, which has no images yet.
                        try:
                            _stage_visuals(active)
                        except (WorkflowError, OSError) as error:
                            degrade(error)
                    if response is None:
                        if reference_review is not None or reference_path.exists():
                            raise WorkflowError('Reference rectification needs saved writing; no model call permitted')
                        # New instructions for finished notes, stopped by a quota or a missing connection: resuming is what was asked.
                        waiting = (progressive_protocol == 3 and not _spent(root, phase, plan['style'])
                                   and any((directory / f'{phase}-started.json').is_file() for directory in _asked_with(root, plan['style'])))
                        if batch_id is not None and not waiting and any(
                                (workspace.runs_dir / lesson / 'lecture_notes.candidate.json').is_file()
                                and json.loads((workspace.runs_dir / lesson / 'lecture_notes.candidate.json').read_text()).get('batch_id') == plan['batch_id']
                                for lesson in lectures):
                            raise WorkflowError('Resume would rewrite an existing batch candidate because its generation inputs changed or its checkpoint is unavailable. Saved notes preserved; review the changed inputs before explicitly starting a new generation.')
                        if completed_path.exists():
                            raise WorkflowError("Completed batch phase is missing; no automatic paid regeneration")
                        budget = budgets if isinstance(budgets, BatchBudget) else BatchBudget(**(budgets or {}))
                        if not _fits(active, len(lectures), budget):
                            raise WorkflowError("Validated continuity/prior draft exceeds the selected group budget; replan smaller groups before invoking a provider")
                        _unchanged(runtime)
                        _stage_visuals(active)
                        started_path = group_dir / f'{phase}-started.json'
                        guard = _invocation_guard(root, phase, runtime, lectures, continuity)
                        resumable_parts = (_agy_uses_parts(active)
                            and (any(group_dir.glob('writing-parts/*/state.json')) or (group_dir/'progressive-v2/state.json').is_file()))
                        explicit_external_resume = ((batch_id is not None or progressive_protocol == 3) and guard.exists()
                            and any(_read(guard).get(key) is True for key in PAUSED))
                        if ((guard.exists() or started_path.exists()) and not (resumable_parts or explicit_external_resume
                                                                               or _nothing_was_written(group_dir, phase))
                                or progressive_protocol == 3 and batch_id is not None and _spent(root, phase, plan['style'])):
                            raise NewGenerationNeeded('La scrittura di questa lezione era già partita e non ha lasciato una risposta utilizzabile. Non la ripeto da solo, per non consumare quota due volte: puoi generarla da capo.')
                        if progressive_protocol == 3:
                            atomic_json_write(group_dir / 'evidence-marks.json', _marks(active))
                        room = keep_room(group_dir)
                        earlier = {path: path.read_bytes() for path in (started_path, guard) if path.exists()}
                        try:
                            started_record = {'phase': phase, 'lessons': lectures,
                                'started_at_epoch': time.time(), 'requested': asdict(runtime['requested']),
                                'attempts_before': len(_attempts(group_dir, phase))}
                            _save(started_path, started_record); _save(guard, started_record)
                            activity={**activity,"status":"WRITING", "phase_budget":phase_budget.snapshot()};save_progress()
                        except OSError:  # Nothing was asked: the next try starts from here, and what an earlier request left still counts.
                            for left in (room, started_path, guard):
                                if left not in earlier: left.unlink(missing_ok=True)
                                elif left.read_bytes() != earlier[left]: left.write_bytes(earlier[left])
                            raise
                        accounting_phase = phase
                        if progressive_protocol == 2 and phase_budget.model_block_reasons:
                            from .agy_progressive import local_validation_request
                            active = local_validation_request(active)
                            accounting_phase = 'local_checks'
                        with phase_budget.track(accounting_phase) as remaining:
                            active=replace(active,timeout_seconds=remaining)
                            try:
                                response = invoke_provider(active, provider_adapter)
                            except ProviderUnavailableError:
                                # The adapter certifies no executable/model call
                                # was started. Keep its diagnostic receipt.
                                started_path.unlink(missing_ok=True); guard.unlink(missing_ok=True)
                                raise
                            except ProviderError as error:
                                from .batch_recovery import recovered_attempt
                                if progressive_protocol == 3 and not isinstance(error, ProviderCancelledError):
                                    # The agent failed after its complete answer: the lesson is here.
                                    response = recovered_attempt(group_dir, active)
                                if response is None and isinstance(error, (ProviderQuotaError, ProviderAuthenticationError, ProviderTransportError)):
                                    # A user-requested resume after quota recovery
                                    # can continue this unfinished group. Never
                                    # repeat already successful groups or ERRORs.
                                    stopped_record = {'phase': phase, 'lessons': lectures,
                                        'paused_quota': isinstance(error, ProviderQuotaError),
                                        'paused_auth': isinstance(error, ProviderAuthenticationError),
                                        'paused_network': isinstance(error, ProviderTransportError) and not isinstance(error, ProviderSuspendedError)
                                            and all(map(_silent, _attempts(group_dir, phase)[-1:])), 'ended_at_epoch': time.time()}
                                    _save(started_path, stopped_record); _save(guard, stopped_record)
                                if response is None:
                                    raise
                            finally:
                                room.unlink(missing_ok=True)
                        # A local validation failure must not discard a paid,
                        # successful transport or trigger another paid write.
                        _save_generation_phase(returned, previous, response)
                    try:
                        response_before_reference_review = None
                        from .evidence_refs import normalize_references
                        transformations = [] if tolerant() else normalize_references(response.notes,{r['id'] for r in active.source_pack['evidence']})[1]
                        if transformations:
                            atomic_json_write(group_dir/"reference-normalization.json",{"attempt":response.attempt_path,"transformations":transformations})
                        if (phase == 'writing' or progressive_protocol == 3) and repair_lineage is None:
                            from .batch_recovery import certify_response
                            response=certify_response(response,active,root)
                        if phase == 'writing' and (reference_review is not None or reference_path.exists()):
                            from .reference_review import rectify
                            response_before_reference_review = response
                            response, reference_lineage = rectify(response, active, returned, reference_path, reference_review)
                        if progressive_protocol==3:
                            if active.requested.provider == 'codex':
                                from .codex_notes import project
                            else:
                                from .simple_notes import project
                            record=attempt_record(response.attempt_path) if response.attempt_path else {}
                            proof=record.get('envelope') or {}
                            response=replace(response,notes=tidy(response.notes,{l:[i for i in maps[l].values() if readable is None or i in readable] for l in lectures},
                                interrupted=bool(record.get('error')) or (proof.get('transport') in {'agy_joint_v1','codex_joint_v1'} and proof.get('status','SUCCESS')!='SUCCESS')))
                            unwritten = response.notes.pop('unwritten', {})
                            if unwritten or leave_out:
                                # The lessons that were written are delivered; the others are named and can be asked again.
                                lectures = [lecture for lecture in lectures if lecture not in {**unwritten, **(leave_out or {})}]
                                plan['unwritten'] = {**plan.get('unwritten', {}), **(leave_out or {}), **unwritten}
                                response.notes['lessons'] = [row for row in response.notes['lessons'] if row['lecture_id'] in lectures]
                                warnings += [{'lecture_id': lecture, 'code': 'lesson_not_written',
                                    'reason': 'Il modello non ha scritto questa lezione. Le altre sono pronte: chiedi di nuovo gli appunti solo per questa.'}
                                    for lecture in unwritten]
                            from .lesson_organization import settle_pages
                            response=settle_pages(response,runtime,lectures,maps)
                            response=replace(response,notes=project(active,response.notes,access=proof.get('source_access',[]) if active.requested.provider=='agy' or proof.get('transport')=='codex_joint_v1' else None,preview_sheets=proof.get('preview_sheets',[])))
                        if autonomous_organization and phase == 'writing':
                            from .lesson_organization import integrate_group_decisions
                            organization_response = response if progressive_protocol==3 else (_load_generation_phase(returned, previous=None) or response)
                            if repair_lineage and retained_origin:
                                original = Path(retained_origin['returned'])
                                organization_response = _load_generation_phase(original, previous=None) or organization_response
                            if reference_lineage:
                                organization_response = response
                            ownership, organizations = integrate_group_decisions(organization_response, runtime, lectures, maps)
                            codex_placements = {}
                            if progressive_protocol == 3 and active.requested.provider == 'codex':
                                from .codex_notes import narrative_placements
                                codex_placements = narrative_placements(organization_response.notes, active.batch_context['ownership'])
                            for lecture, organization in organizations.items():
                                if codex_placements:
                                    organization['narrative_placements'] = codex_placements.get(lecture, {})
                                organization.update(response_sha256=_hash(organization_response.notes), attempt_path=organization_response.attempt_path)
                                if reference_lineage:
                                    organization['reference_review'] = reference_lineage
                                suffix = '-reference-' + reference_lineage['sha256'][:16] if reference_lineage else ''
                                if progressive_protocol==3 and not reference_lineage:
                                    suffix='-local-'+_hash(organization_response.notes)[:16]
                                    if active.requested.provider == 'codex':
                                        suffix += '-placement-' + _hash(codex_placements.get(lecture, {}))[:12]
                                organization_path = group_dir / f'organization-{lecture}{suffix}.json'
                                if _spare(organization_path) not in (None, organization):
                                    raise WorkflowError('Saved integrated organization changed; no automatic writing retry')
                                if not organization_path.exists(): _save(organization_path, organization)
                                plan.setdefault('organization_receipts', {})[lecture] = {'path': str(organization_path), 'sha256': file_sha256(organization_path)}
                            runtime['ownership'] = plan['ownership'] = ownership
                            plan['pending_course_slides'] = sorted(key for key, choice in ownership.items() if choice['status'] == 'pending')
                        if review_defects is not None and phase == 'writing':
                            if repair_lineage is not None:
                                if repair_lineage.get('review_sha256') != _hash(review_defects):
                                    raise WorkflowError('The saved correction already consumed this revision; no additional automatic correction')
                            else:
                                from .batch_recovery import validate_review_defects
                                defects = validate_review_defects(review_defects, response, lectures, maps)
                                first = defects[0]
                                row = next(r for r in response.notes['lessons'] if r['lecture_id'] == first['lecture_id'])
                                index = int(first['path'][7:-1])
                                error = ContentRevisionError(first['lecture_id'], index, row['notes']['blocks'][index], first['reason'])
                                error.defects = defects
                                raise error
                        validation_started=time.monotonic()
                        activity={**activity,"status":"LOCAL_VALIDATION"};save_progress()
                        with phase_budget.track('local_checks'):
                            _unchanged(runtime, written=True)
                            validated = _validate_group(response, runtime, lectures, maps, final_phase=progressive_protocol == 2 or phase == QUALITY_PHASES[runtime["requested"].quality][-1][0], continuity=continuity)
                    except (CoverageError, ContentRevisionError) as error:
                        retained_from = Path(origin['returned']).parent if origin and origin.get('returned') else None
                        retained_repair = retained_from/'coverage-repair/repair.json' if retained_from else None
                        cached_repair = ((group_dir/'coverage-repair/repair.json').is_file()
                                         or bool(retained_repair and retained_repair.is_file()))
                        if progressive_protocol in {2,3}: raise
                        if not repair_missing or phase != "writing" or (phase_budget.remaining('coverage_repair') <= 0 and not cached_repair):raise
                        certified_base=group_dir/'certified-base.json'
                        if certified_base.exists():
                            bound=_load_generation_phase(certified_base,previous=None)
                            if bound is None or bound.notes!=response.notes:raise WorkflowError('Certified repair base changed; no paid retry')
                        else:_save_generation_phase(certified_base,None,response)
                        activity={**activity,"status":"TARGETED_CORRECTION", "phase_budget":phase_budget.snapshot()};save_progress(problem={"kind":"COVERAGE","defects":error.defects})
                        with phase_budget.track('local_checks' if cached_repair else 'coverage_repair') as remaining:
                            response,repair_lineage=repair_coverage(active,response,error.defects,maps,provider_adapter,remaining,
                                                                  retained_from=retained_from)
                        with phase_budget.track('local_checks'):
                            validated=_validate_group(response,runtime,lectures,maps,final_phase=True,continuity=continuity)
                        if review_defects is not None:
                            repair_lineage["review_sha256"] = _hash(review_defects)
                        repair_lineage["base_response"]=str(certified_base)
                        repair_lineage["validated_notes_sha256"]={l:_hash(n) for l,n in validated.items()}
                        atomic_json_write(group_dir/"coverage-repair/lineage.json",repair_lineage)
                    if not checkpoint.exists() or (review_defects is not None and repair_lineage is not None):
                        _unchanged(runtime, written=True)
                        _save_generation_phase(checkpoint, previous, response_before_reference_review or response)
                    if progressive_protocol == 2:
                        from .visual_memory import save as save_inspections
                        try:
                            save_inspections(workspace.state_dir/'visual-inspections',active,response)
                        except (ProviderError, OSError, KeyError, TypeError, ValueError) as error:
                            degrade(error)  # A cache for later requests never holds back these notes.
                    phase_metrics.append({"phase":phase,"started_at_epoch":phase_wall,"ended_at_epoch":time.time(),
                        "elapsed_seconds":time.monotonic()-phase_started,"reused":reused,
                        "local_validation_seconds":time.monotonic()-validation_started if validation_started is not None else None,
                        "attempt_path":response.attempt_path})
                    atomic_json_write(group_dir/"phase-metrics.json",{"lessons":lectures,"phases":phase_metrics,
                        "note":"Provider records distinguish reading, writing, suspension and reported usage; local wall time is not AI time."})
                    phases.append({"phase": phase, "attempt_path": response.attempt_path, "reported_usage": response.usage, "reused": reused, "elapsed_seconds": time.monotonic() - phase_started})
                    previous = response.notes
                _unchanged(runtime, written=True)
                assert validated is not None
                if retained_lineage and not (group_dir / 'coverage-repair/lineage.json').exists():
                    # Preserve the original correction proof and its original
                    # source paths; only the derived proof gets a new copy.
                    atomic_json_write(group_dir / 'coverage-repair/lineage.json', retained_lineage)
                group_candidates = []
                for lecture in lectures:
                    notes = validated[lecture]
                    path = workspace.runs_dir / lecture / "lecture_notes.candidate.json"
                    payload = {"notes": notes, "source_pack": effective_sources[lecture]["path"], "source_pack_hash": effective_sources[lecture]["sha256"],
                               "requested_model": asdict(runtime["requested"]), "actual_model": {"provider": response.provider, "model": response.model, "effort": response.effort},
                               "quality": runtime["requested"].quality, "phases": [phase for phase, _ in QUALITY_PHASES[runtime["requested"].quality]],
                               "batch_id": plan["batch_id"], "batch_fingerprint": plan["fingerprint"], "batch_group": group_index,
                               "request_options": {"instructions": instructions, "image_limit": image_limit}, "effective_style": runtime["style"],
                               "organization_revision": revision,
                               "related_lessons": sorted(set(plan.get('related_lessons', [])) |
                                   set((revision or {}).get('affected_lessons', []))),
                               "source_revalidation": origin if origin and origin.get("kind") == "organization_revalidation" else None,
                               "slide_links": {key: choice for key, choice in plan["ownership"].items() if lecture in choice.get("uses", {})},
                               "slide_ownership": {key: choice for key, choice in plan["ownership"].items() if choice["owner"] == lecture and choice['status'] != 'pending'},
                               **({'pending_course_slides': plan.get('pending_course_slides', []),
                                   'organization_receipt': plan['organization_receipts'][lecture]} if autonomous_organization else {}),
                               "shared_attempt_paths": [entry["attempt_path"] for entry in phases if entry["attempt_path"]],
                               "usage": {}, "usage_scope": "Shared batch attempts are counted once in the batch manifest, never attributed in full to each lesson.", "published_to_word": False}
                    if repair_lineage:
                        payload["repair_lineage"]={"path":str(group_dir/"coverage-repair/lineage.json"),"sha256":file_sha256(group_dir/"coverage-repair/lineage.json")}
                        if repair_lineage.get("repair_attempt"):payload["shared_attempt_paths"].append(repair_lineage["repair_attempt"])
                    if reference_lineage:
                        payload['reference_review'] = reference_lineage
                    preserve_candidate = (origin is not None and origin.get('kind') != 'organization_revalidation' and path.is_file() and
                                          json.loads(path.read_text()).get('notes') == notes and
                                          json.loads(path.read_text()).get('source_pack_hash') == payload['source_pack_hash'] and
                                          json.loads(path.read_text()).get('requested_model') == payload['requested_model'])
                    if (not completed_path.exists() or review_defects is not None) and not preserve_candidate:
                        # Preserve any prior candidate as an immutable version before replacing.
                        if path.exists():
                            old = path.read_bytes()
                            backup = version_dir / "previous-candidates" / f"{lecture}-{hashlib.sha256(old).hexdigest()[:SHORT_HASH]}.json"
                            backup.parent.mkdir(parents=True, exist_ok=True)
                            if not backup.exists():
                                backup.write_bytes(old)
                        atomic_json_write(path, payload)
                        state.record_candidate(lecture, _hash({"batch": plan["fingerprint"], "lecture": lecture}), response, runtime["requested"].quality, path)
                    group_candidates.append({"lecture_id": lecture, "sha256": _candidate_digest(path)})
                    continuity.append(_continuity(lecture, notes))
                    for issue in notes.get('review_issues',[]):
                        warning={'lecture_id':lecture,'code':issue['issue_code'],'reason':issue['reason']}
                        if warning not in warnings:warnings.append(warning)
                    results.append({"lecture_id": lecture, "candidate": str(path), "reused": group_reused or preserve_candidate})
                completed_payload = {"candidates": group_candidates, "phases": phases,"repair_lineage":repair_lineage}
                if review_defects is not None and completed_path.exists():
                    old_complete = completed_path.read_bytes()
                    history = group_dir / 'prior-completions' / (hashlib.sha256(old_complete).hexdigest()[:SHORT_HASH] + '.json')
                    if not history.exists():
                        history.parent.mkdir(exist_ok=True)
                        history.write_bytes(old_complete)
                if not completed_path.exists() or review_defects is not None:
                    _save(completed_path, completed_payload)
                if not group_reused or not (version_group / "complete.json").exists() or review_defects is not None:
                    _save(version_group / "complete.json", completed_payload)
                shared_attempts.extend({**entry, "group": group_index, "lessons": lectures} for entry in phases)
                if repair_lineage:
                    shared_attempts.append({"phase":"coverage_repair","group":group_index,"lessons":lectures,"attempt_path":repair_lineage.get("repair_attempt"),"reported_usage":repair_lineage.get("repair_usage",{}),"reused":group_reused})
                for path in group_dir.glob("writing-parts/*/state.json"):
                    network_retries+=json.loads(path.read_text()).get("network_retries",0)
                if build_word and not any(choice['status'] == 'deferred' and choice['owner'] in lectures for choice in plan['ownership'].values()):
                    from .publication import build_word_candidate, word_renderer_hash
                    for lecture in lectures:
                        cached_word=prior_word_candidates.get(lecture)
                        if (cached_word and cached_word.get('renderer_hash') == word_renderer_hash()
                                and cached_word.get('mode', 'update') == word_mode
                                and (cached_word.get('source_candidate_content_hash') == _candidate_digest(workspace.runs_dir/lecture/'lecture_notes.candidate.json')
                                     if cached_word.get('source_candidate_content_hash') else cached_word.get('source_candidate_hash')==file_sha256(workspace.runs_dir/lecture/'lecture_notes.candidate.json'))
                                and Path(cached_word['path']).is_file() and file_sha256(Path(cached_word['path']))==cached_word['sha256']):
                            word_candidates[lecture]=cached_word;continue
                        activity={**activity,"status":"BUILDING_WORD"};save_progress()
                        from .execution import prevent_idle_sleep
                        with prevent_idle_sleep():
                            word_started=time.monotonic()
                            built=build_word_candidate(workspace,lecture,timeout_seconds=300, **({'mode': word_mode} if word_mode != 'update' else {}))
                            phase_metrics.append({"phase":"BUILDING_WORD","lecture_id":lecture,"elapsed_seconds":time.monotonic()-word_started})
                            atomic_json_write(group_dir/"phase-metrics.json",{"lessons":lectures,"phases":phase_metrics})
                        path=Path(built['candidate']);word_candidates[lecture]={"path":str(path),"sha256":file_sha256(path),
                            "source_candidate_hash":file_sha256(workspace.runs_dir/lecture/'lecture_notes.candidate.json'),
                            "source_candidate_content_hash":_candidate_digest(workspace.runs_dir/lecture/'lecture_notes.candidate.json'),
                            "mode": word_mode, "renderer_hash":word_renderer_hash()}
                phase_budget.save()
                save_progress()
                if pause_after and pause_after in lectures:
                    activity={};save_progress(status='PAUSED_REVIEW')
                    return {**_read(manifest),'manifest':str(manifest)}
            ready = {**plan, "status": "CANDIDATE_READY", "completed_groups": len(plan["groups"]),
                     "candidates": results, "manifest": str(manifest), "shared_attempts": shared_attempts,
                     "elapsed_seconds": time.monotonic() - generation_started,"word_candidates":word_candidates,
                     "activity":{},"network_retries":network_retries,"warnings":warnings}
            _save(manifest, ready)
            _save(root / "manifest.json", ready)
            return ready
        except (ProviderError, WorkflowError, PublicationError, GenerationBudgetError, KeyboardInterrupt, KeyError, ValueError, OSError, TypeError) as error:
            failure_status=('PAUSED_QUOTA' if isinstance(error,ProviderQuotaError) else
                            'PAUSED_AUTH' if isinstance(error,ProviderAuthenticationError) else
                            'PAUSED_SLEEP' if isinstance(error,ProviderSuspendedError) else
                            'PAUSED_NETWORK' if isinstance(error,ProviderTransportError) else
                            'TIMED_OUT' if isinstance(error,ProviderTimeoutError) else
                            'INTERRUPTED' if isinstance(error,(ProviderCancelledError,KeyboardInterrupt)) else 'FAILED')
            if progressive_protocol == 2 and 'NEEDS_REVIEW' in str(error): failure_status='NEEDS_REVIEW'
            failed = {**plan, "status": failure_status,
                      "error": str(error), "completed_groups": len({entry["group"] for entry in shared_attempts}),
                      "shared_attempts": shared_attempts, "candidates": results,"word_candidates":word_candidates,
                      "activity":{**activity,"status":"STOPPED"},"network_retries":network_retries,
                      "problem":{"kind":type(error).__name__,"message":str(error),"defects":getattr(error,"defects",[]),
                                 "phase":activity.get("status","LOCAL_VALIDATION"),
                                 "next_action":"build_word_without_generation" if isinstance(error,PublicationError) else "review_saved_content",
                                 "saved_content_preserved":True},"warnings":warnings}
            if phase_budget is not None:phase_budget.save()
            _save(manifest, failed)
            _save(root / "manifest.json", failed)
            if not isinstance(error,(ProviderError,WorkflowError,PublicationError,KeyboardInterrupt)):
                raise WorkflowError(f"Batch stopped during {activity.get('status','local processing')}: {error}") from error
            raise
        finally:
            state.close()
