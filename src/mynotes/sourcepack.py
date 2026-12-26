"""Build a validated, evidence-labelled package for one lecture."""

from __future__ import annotations

import copy
import filecmp
import json
import math
import os
import re
from collections import Counter
from pathlib import Path
from typing import Any, Iterable

from .asr import SpeechEngine, speaker_role, transcribe_audio
from .extraction import (
    NeedsConverter,
    UnreadableSource,
    linked_urls,
    source_descriptor,
    split_directives,
)
from .extraction_cache import extract_cached
from .refusals import no_course
from .utils import atomic_json_write, file_sha256
from .workflow import WorkflowState, parse_lecture_id
from .workspace import Workspace


class SourcePackError(RuntimeError):
    """Raised when evidence cannot satisfy the source-pack contract."""


SUPPORTED_MATERIALS = {".pdf", ".ppt", ".pptx", ".xlsx", ".docx", ".txt", ".md", ".ipynb"}
OTHER_MATERIALS = {".key", ".pages", ".odp", ".odt", ".doc", ".rtf", ".gslides", ".gdoc"}  # The last two are only links to Google.
NOTEBOOK_FORMATS = {".docx", ".txt", ".md"}
EVIDENCE_ID_RE = re.compile(r"[TSHWK]\d{3,}")
TERM_RE = re.compile(r"\b(?:[A-Z]{2,12}|[A-Z][A-Za-z0-9&./+-]{2,}|[A-Za-z]+-[A-Za-z-]+)\b")


def course_for(configuration: dict[str, Any], code: str) -> dict[str, Any]:
    for course in configuration["courses"]:
        if course["code"] == code:
            return course
    raise SourcePackError(no_course(code))


def _configured_paths(value: str, *, recursive: bool = False) -> list[Path]:
    if not value:
        return []
    path = Path(value)
    if path.is_file():
        return [path]
    iterator = path.rglob("*") if recursive else path.iterdir()
    return [item for item in sorted(iterator) if item.is_file() and not item.name.startswith("~$")] if path.is_dir() else []


def _opens(path: Path) -> bool:
    """True for a file, and for a folder that this computer lets MyNotes look into."""
    try:
        return path.is_file() or os.scandir(path).close() is None
    except OSError:
        return False


def _in_cloud(value: str) -> list[Path]:
    """The files that older versions of macOS keep only in iCloud: a hidden «.Name.pdf.icloud» in place of «Name.pdf»."""
    return [path.with_name(path.name[1:-len(".icloud")]) for path in sorted(Path(value).rglob(".*.icloud"))] if value and Path(value).is_dir() else []


def _matches_lesson(path: Path, lesson_number: int) -> bool:
    normalized = path.stem.replace("_", " ").replace("-", " ")
    if re.search(rf"(?:^|\b)(?:L|lecture|lesson|lezione)\s*0*{lesson_number}(?:\b|$)", normalized, re.IGNORECASE):
        return True
    # A deck labelled L1-2, L5-6_Contracts, L13-L15 or L5-6-7 is evidence for all its lessons. L10 is not L1, L5-2026 is a year,
    # "L5 - 12 October" and "Lezione 2-10" are more likely a day, "Lezione 2-10-2026" is one.
    for match in re.finditer(r"\b(L|lectures?|lessons?|lezion[ei])\s*(\d+)((?:\s*[-–]\s*(?:L|lecture|lesson|lezione)?\s*\d+)+)\b(?!\s*[./]\s*\d\d)",
                             path.stem.replace("_", " "), re.IGNORECASE):
        label, rest = match[1].casefold(), match[3]
        lessons = [int(match[2]), *map(int, re.findall(r"\d+", rest))]
        if len(lessons) > 2:
            if lesson_number in lessons and lessons == list(range(lessons[0], lessons[0] + len(lessons))):
                return True
            continue
        plural = label.endswith("s") or label == "lezioni" or re.search(r"[a-z]", rest, re.IGNORECASE)
        reach = 30 if plural or label == "l" and len(rest) == len(rest.replace(" ", "")) else 2 if label == "l" else 3
        if lessons[0] <= lesson_number <= lessons[1] < lessons[0] + reach:
            return True
    return any(
        re.fullmatch(rf"(?:L|lecture|lesson|lezione)[ _-]*0*{lesson_number}", part, re.IGNORECASE)
        for part in path.parts[-3:-1]
    )


def _manifest_paths(course: dict[str, Any], lesson_number: int, absent: list[Path] | None = None) -> tuple[list[Path], Path | None] | None:
    entry = course.get("lesson_sources", {}).get(str(lesson_number))
    if entry is None:
        return None
    materials = [Path(value) for value in entry["materials"]]
    notes = Path(entry["personal_notes"]) if entry.get("personal_notes") else None
    if absent is not None:
        absent += [path for path in [*materials, notes] if path and not path.is_file()]
        materials, notes = [path for path in materials if path.is_file()], notes if notes and notes.is_file() else None
    for path in materials:
        if not path.is_file() or path.suffix.casefold() not in SUPPORTED_MATERIALS:
            raise SourcePackError(f"Non trovo «{path.name}», che avevi collegato a questa lezione: rimettilo dov’era, oppure toglilo dalla lezione.")
    if notes is not None and (not notes.is_file() or notes.suffix.casefold() not in NOTEBOOK_FORMATS):
        raise SourcePackError(f"Non trovo i tuoi appunti «{notes.name}» per questa lezione: rimetti il file dov’era, oppure scegline un altro.")
    return materials, notes


def discover_materials(course: dict[str, Any], lesson_number: int, absent: list[Path] | None = None) -> tuple[list[Path], Path | None]:
    """Find lesson-labelled files; include a configured syllabus for context.

    A file or folder that the course remembers and that is not there is added to `absent`, or refused without it:
    never replaced in silence by another one.
    """
    pinned = course.get("files", {}).get("personal_notes")
    if pinned and not Path(pinned).is_file():
        if absent is None:
            raise SourcePackError(f"Non trovo il tuo quaderno «{Path(pinned).name}»: rimettilo dov’era, oppure scegli dov’è ora nella pagina del corso.")
        absent.append(Path(pinned))
    if absent is not None:
        absent += [Path(value) for value in (course["folders"]["materials"], course["folders"].get("personal_notes", "") if not pinned else "")
                   if value and not _opens(Path(value))]
        absent += [path for path in _in_cloud(course["folders"]["materials"]) if _matches_lesson(path, lesson_number)]
    manifest = _manifest_paths(course, lesson_number, absent)
    if manifest is not None:
        materials, personal_notes = manifest
    else:
        ours = {Path(value).resolve() for value in (course.get("files", {}).get("handout"), pinned) if value}
        materials = [
            path for path in _configured_paths(course["folders"]["materials"], recursive=True)
            if path.suffix.casefold() in SUPPORTED_MATERIALS
            and _matches_lesson(path, lesson_number)
            and not re.search(r"course[_ -]?notes|generated[_ -]?notes", path.stem, re.IGNORECASE)
            and path.resolve() not in ours  # Last: it asks the disk about every folder above the file, and the list does this for each lesson.
        ]
        notes_candidates = [
            path for path in _configured_paths(course["folders"].get("personal_notes", ""))
            if path.suffix.casefold() in NOTEBOOK_FORMATS
            and not re.search(r"course[_ -]?notes|generated[_ -]?notes", path.stem, re.IGNORECASE)
            and path.resolve() not in ours
        ]
        personal_notes = (Path(pinned) if Path(pinned).is_file() else None) if pinned else notes_candidates[0] if len(notes_candidates) == 1 else next(
            (path for path in notes_candidates if _matches_lesson(path, lesson_number)), None
        )
    syllabus_value = course["folders"].get("syllabus", "")
    syllabus = Path(syllabus_value) if syllabus_value and Path(syllabus_value).is_file() else None
    unique = list(dict.fromkeys([*materials, *([syllabus] if syllabus else [])]))
    return unique, personal_notes


def slides_of(workspace: Workspace, course: dict[str, Any], lesson_number: int, absent: list[Path] | None = None) -> tuple[list[Path], Path | None]:
    """`discover_materials`, without the transcripts of MyNotes that also lie among the slides.

    They are what was said in a lesson, and often in another one: they carry the number of today, the slides that of before a renumbering.
    """
    from .recording_library import folder
    materials, notes = discover_materials(course, lesson_number, absent)
    if str(lesson_number) in course.get("lesson_sources", {}) or not any(path.suffix.casefold() == ".txt" for path in materials):
        return materials, notes  # The files that the student chose for this lesson stay as they are.
    said = [path for path in (folder(workspace) / "Trascrizioni").rglob("*.txt") if path.is_file()]
    def copied(path: Path) -> bool:
        try:
            return any(filecmp.cmp(path, one, shallow=False) for one in said)  # Opens only files of the same size, once.
        except OSError:
            return False
    return [path for path in materials if path.suffix.casefold() != ".txt" or not copied(path)], notes


def unread_materials(course: dict[str, Any], lesson_number: int) -> list[Path]:
    """The files of this lesson in a format that MyNotes does not open, with no copy beside them in one that it does."""
    folder = course["folders"]["materials"]
    if str(lesson_number) in course.get("lesson_sources", {}) or not folder or not Path(folder).is_dir():
        return []
    files = [path for path in sorted(Path(folder).rglob("*")) if not path.name.startswith((".", "~$")) and _matches_lesson(path, lesson_number)]
    read = {(path.parent, path.stem.casefold()) for path in files if path.suffix.casefold() in SUPPORTED_MATERIALS}
    return [path for path in files if path.suffix.casefold() in OTHER_MATERIALS and (path.parent, path.stem.casefold()) not in read]


def _glossary(course: dict[str, Any], chunks: list[dict[str, Any]], limit: int = 150) -> list[str]:
    counts: Counter[str] = Counter()
    for chunk in chunks:
        counts.update(TERM_RE.findall(str(chunk.get("content", ""))))
    fixed = [course["name"], course["code"], *course["transcription"]["vocabulary"]]
    result: list[str] = []
    for term in [*fixed, *(term for term, _ in counts.most_common(limit))]:
        if term and term.casefold() not in {item.casefold() for item in result}:
            result.append(term)
    return result[:limit]


def _tokens(value: str) -> set[str]:
    ignored = {"the", "and", "for", "with", "from", "that", "this", "are", "was", "you", "your"}
    return {item for item in re.findall(r"[a-z0-9]+", value.casefold()) if len(item) >= 3 and item not in ignored}


def _align_visuals(visuals: list[dict[str, Any]], slide_evidence: list[dict[str, Any]], transcript: list[dict[str, Any]]) -> None:
    """Attach a conservative monotonic transcript match to every visual candidate."""
    last_index = 0
    by_locator = {(item["source_file"], item.get("page")): item for item in slide_evidence}
    for visual in sorted(visuals, key=lambda item: (item["source_file"], int(item["page"]))):
        evidence = by_locator.get((visual["source_file"], visual.get("page")))
        visual["evidence_id"] = evidence["id"] if evidence else None
        if not evidence or not transcript:
            visual["alignment"] = {"status": "unavailable", "confidence": 0.0}
            continue
        target = _tokens(str(evidence.get("content", "")))
        ranked: list[tuple[float, int, dict[str, Any]]] = []
        for index, segment in enumerate(transcript[last_index:], start=last_index):
            words = _tokens(str(segment.get("text", "")))
            score = len(target & words) / max(1, len(target | words))
            ranked.append((score, index, segment))
        best = max(ranked, default=(0.0, last_index, {}), key=lambda item: item[0])
        confidence, index, segment = best
        if confidence >= 0.08:
            last_index = index
            visual["alignment"] = {
                "status": "matched" if confidence >= 0.18 else "review",
                "confidence": round(confidence, 4), "transcript_id": segment.get("id"),
                "timestamp": segment.get("start"),
            }
        else:
            visual["alignment"] = {"status": "review", "confidence": round(confidence, 4)}


def validate_source_pack(pack: dict[str, Any]) -> None:
    required = ("schema_version", "lecture_id", "course", "availability", "evidence", "visuals", "directives", "sources")
    missing = [key for key in required if key not in pack]
    if missing:
        raise SourcePackError(f"Source pack misses fields: {', '.join(missing)}")
    from .notes_sources import files_read
    if files_read(pack) is None:
        raise SourcePackError("Source pack does not list the files it was read from")
    ids = [str(item.get("id", "")) for item in pack["evidence"]]
    if any(not EVIDENCE_ID_RE.fullmatch(value) for value in ids):
        raise SourcePackError("Every evidence row requires a valid T/S/H/W/K id")
    if len(ids) != len(set(ids)):
        raise SourcePackError("Evidence ids must be unique")
    existing = set(ids)
    for visual in pack["visuals"]:
        if visual.get("evidence_id") and visual["evidence_id"] not in existing:
            raise SourcePackError("A visual references a nonexistent evidence id")
        transcript_id = visual.get("alignment", {}).get("transcript_id")
        if transcript_id and transcript_id not in existing:
            raise SourcePackError("A visual alignment references a nonexistent transcript id")
    for item in pack["evidence"]:
        if item["id"].startswith("T") and not item.get("timestamp_unavailable") and not (0 <= float(item.get("start_seconds", -1)) <= float(item.get("end_seconds", -1))):
            raise SourcePackError("Transcript timestamps must be ordered and non-negative")


def _recording_coverage(workspace, transcript_path):
    """Read known coverage without altering transcripts or the catalogue."""
    from .recording_library import records as audio_records
    known_recordings = audio_records(workspace)
    coverage_recording = next((row for row in known_recordings.values() if any(
        value and Path(value).resolve() == transcript_path.resolve()
        for value in (row.get('export_text'), row.get('transcript_json')))), None)
    if coverage_recording is None and transcript_path.suffix.casefold() == '.txt':
        from .transcript_library import scan as scan_transcripts
        match = next((row for row in scan_transcripts(workspace, persist=False)
                      if Path(row['path']).resolve() == transcript_path.resolve()), None)
        coverage_recording = known_recordings.get(match.get('recording_id')) if match else None
    return coverage_recording


def _import_transcript(path: Path, lecture_id: str, *, bound_recording_id: str | None = None) -> dict[str, Any]:
    """Import a normalized transcript without running ASR or changing its source."""
    if not path.is_file():
        raise SourcePackError(f'La trascrizione «{path.name}» non si trova più: forse è stata spostata, rinominata o eliminata. Sceglila di nuovo.')
    if path.suffix.casefold() != '.json':
        from .transcript_text import read_transcript
        text = read_transcript(path)
        return {'schema_version': 3, 'lecture_id': lecture_id, 'imported': True,
                'source_path': str(path), 'source_sha256': file_sha256(path),
                'timestamp_quality': 'unavailable', 'human_verified': False,
                'segments': [{'id': 'T001', 'text': text, 'speaker': 'UNKNOWN',
                              'start_seconds': None, 'end_seconds': None, 'timestamp_unavailable': True}]}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise SourcePackError(f"La trascrizione «{path.name}» è rovinata e non si legge: importala o trascrivila di nuovo.") from error
    if not isinstance(payload, dict) or not isinstance(payload.get("segments"), list) or not payload["segments"]:
        raise SourcePackError("Questa trascrizione è vuota: importane un’altra, oppure trascrivi di nuovo l’audio.")
    if payload.get("lecture_id") and payload["lecture_id"] != lecture_id and payload["lecture_id"] != ("_recordings/" + bound_recording_id if bound_recording_id else None):
        raise SourcePackError("Questa trascrizione è di un’altra lezione: scegli quella giusta.")
    segments: list[dict[str, Any]] = []
    seen: set[str] = set()
    previous_start = -1.0
    for number, segment in enumerate(payload["segments"], start=1):
        if not isinstance(segment, dict):
            raise SourcePackError(f"Transcript segment {number} is not an object")
        identifier = segment.get("id")
        if not isinstance(identifier, str) or not re.fullmatch(r"T\d{3,}", identifier) or identifier in seen:
            raise SourcePackError(f"Transcript segment {number} has an invalid or duplicate ID")
        seen.add(identifier)
        if segment.get('timestamp_unavailable') and payload.get('timestamp_quality') in {'mixed', 'unavailable'}:
            if not isinstance(segment.get('text'), str) or not segment['text'].strip() or segment.get('start_seconds') is not None or segment.get('end_seconds') is not None:
                raise SourcePackError('Invalid text-only transcript segment')
            segments.append({**segment, 'speaker': segment.get('speaker', 'UNKNOWN'), 'speaker_role': 'UNKNOWN'})
            continue
        try:
            start = float(segment["start_seconds"])
            end = float(segment["end_seconds"])
        except (KeyError, TypeError, ValueError) as error:
            raise SourcePackError(f"Transcript segment {identifier} needs numeric timestamps") from error
        if not (math.isfinite(start) and math.isfinite(end) and 0 <= start <= end and start >= previous_start):
            raise SourcePackError(f"Transcript segment {identifier} has invalid or unordered timestamps")
        previous_start = start
        text = segment.get("text")
        if not isinstance(text, str) or not text.strip():
            raise SourcePackError(f"Transcript segment {identifier} has no text")
        speaker = str(segment.get("speaker") or "UNKNOWN")
        segments.append({
            **segment, "speaker": speaker, "speaker_role": speaker_role(speaker),
            "speaker_role_source": "imported_transcript_label" if speaker_role(speaker) != "UNKNOWN" else "unverified",
            "speaker_role_confidence": segment.get("speaker_role_confidence"),
        })
    descriptor = source_descriptor(path)
    return {
        "schema_version": 1,
        "lecture_id": lecture_id,
        "language": payload.get("language", ""),
        "imported": True,
        "source_path": str(path),
        "source_sha256": descriptor["sha256"],
        "segments": segments,
        **{key: payload[key] for key in ('quality_summary', 'quality_warnings', 'completion_policy', 'human_verified', 'timestamp_quality',
                                        'partial', 'coverage_complete', 'coverage_warning', 'coverage_warnings') if key in payload},
    }


def _prior_hashes(path: Path) -> dict[str, str]:
    from .notes_sources import files_read
    try:
        return {item["path"]: item["sha256"] for item in files_read(json.loads(path.read_text(encoding="utf-8"))) or []}
    except (OSError, ValueError):
        return {}


def _extract_prepared_source(workspace: Workspace, path: Path, **options):
    """Bind extracted content to the descriptor observed before extraction."""
    descriptor = source_descriptor(path)
    if descriptor.get("unreadable"):
        return [], [], descriptor
    try:
        chunks, visuals = extract_cached(path, workspace.state_dir / "extraction-cache", **options)
    except UnreadableSource as error:  # The lesson is written without it, and says so: see notes_sources.file_warnings.
        return [], [], {**descriptor, "unreadable": "old_format" if isinstance(error, NeedsConverter) else "damaged"}
    if file_sha256(path) != descriptor["sha256"]:
        raise SourcePackError(f"«{Path(path).name}» è cambiato mentre lo leggevo: aspetta che finisca di essere salvato, poi riprova.")
    return chunks, visuals, descriptor


def _build_source_pack_locked(
    workspace: Workspace,
    lecture_id: str,
    *,
    audio: Path | None = None,
    transcript_path: Path | None = None,
    materials: Iterable[Path] = (),
    personal_notes: Path | None = None,
    web_snapshots: Iterable[Path] = (),
    engines: dict[str, SpeechEngine] | None = None,
) -> dict[str, Any]:
    """Extract sources, transcribe optional audio, label evidence, and validate."""
    code, lesson_number = parse_lecture_id(lecture_id)
    from .lesson_registry import assert_generation_allowed
    assert_generation_allowed(workspace, code, lesson_number)
    configuration = workspace.configuration_store().load()
    course = course_for(configuration, code)
    from .lesson_registry import source_number
    material_number = source_number(workspace, code, lesson_number)
    run_dir = workspace.runs_dir / lecture_id
    source_pack_path = run_dir / "source_pack.json"
    previous = _prior_hashes(source_pack_path)
    run_dir.mkdir(parents=True, exist_ok=True)

    material_paths = list(dict.fromkeys(Path(path) for path in materials))
    if not material_paths and personal_notes is None:
        material_paths, discovered_notes = slides_of(workspace, course, material_number, absent=[])
        personal_notes = discovered_notes
    if personal_notes is None:
        pinned = course.get('files', {}).get('personal_notes')
        lesson_note = course.get('lesson_sources', {}).get(str(material_number), {}).get('personal_notes')
        remembered = lesson_note or pinned
        if remembered:
            personal_notes = Path(remembered)
            if not personal_notes.is_file():
                personal_notes = None
    from .note_files import handout_path
    final_path = handout_path(course, workspace).resolve()
    if any(Path(item).resolve() == final_path for item in [*material_paths, *([personal_notes] if personal_notes else [])]):
        raise SourcePackError("Il Word del corso non può essere usato anche come materiale di una lezione: toglilo dai file della lezione.")
    material_chunks: list[dict[str, Any]] = []
    visuals: list[dict[str, Any]] = []
    sources: list[dict[str, Any]] = []
    for material_number, path in enumerate(material_paths, start=1):
        role = "syllabus" if course["folders"].get("syllabus") and Path(course["folders"]["syllabus"]) == path else "lecture_material"
        chunks, extracted_visuals, source_before = _extract_prepared_source(workspace, path, visual_dir=run_dir / "visuals" / f"{material_number:03d}-{path.stem}")
        for chunk in chunks:
            material_chunks.append({**chunk, "source_file": str(path), "material_role": role})
        visuals.extend(extracted_visuals)
        descriptor = {**source_before, "role": role}
        descriptor["modified_since_last_prepare"] = bool(previous.get(str(path)) and previous[str(path)] != descriptor["sha256"])
        sources.append(descriptor)

    notes_chunks: list[dict[str, Any]] = []
    directives: list[dict[str, Any]] = []
    if personal_notes is not None:
        extracted, _, source_before = _extract_prepared_source(workspace, personal_notes, lesson_number=lesson_number)
        notes_chunks, directives = split_directives(extracted)
        descriptor = {**source_before, "role": "personal_notes"}
        descriptor["modified_since_last_prepare"] = bool(previous.get(str(personal_notes)) and previous[str(personal_notes)] != descriptor["sha256"])
        sources.append(descriptor)

    transcription_course = copy.deepcopy(course)
    # Extraction already produced the text used by the direct ASR glossary.
    # Legacy PPT requires Office even for text; exclude it in both paths so
    # starting transcription never needs Office or changes its cache later.
    glossary_chunks = [item for item in material_chunks if Path(item["source_file"]).suffix.casefold() != ".ppt"]
    transcription_course["transcription"]["vocabulary"] = _glossary(course, glossary_chunks)
    transcript_manifest: dict[str, Any] | None = None
    bound_recording_id = None
    transcribed_now = False
    if transcript_path is None:
        from .recording_library import records as audio_records
        from .transcript_library import scan as scan_transcripts
        matches = [t for t in scan_transcripts(workspace) if t.get('lecture_id') == lecture_id]
        if audio is not None:  # The recording named by the caller: never the text of another one.
            known = audio_records(workspace)
            matches = [t for t in matches if Path(known.get(t.get('recording_id'), {}).get('path', '')).resolve() == Path(audio).resolve()]
        from .lesson_registry import load as lesson_registry, lecture_key, selected_transcript
        row = next((row for row in lesson_registry(workspace)['lessons'].values()
                    if not row['hidden'] and lecture_key(row) == lecture_id), None)
        chosen_text = selected_transcript(workspace, row) if row else None
        if row and row.get('preferred_transcript') and chosen_text is None:
            raise SourcePackError('La trascrizione scelta per questi appunti non c’è più: apri la lezione e scegline un’altra.')
        if chosen_text and audio is None:
            matches = [chosen_text]
        from .audio_sources import policy
        from .transcription_queue import library as audio_library
        preferred_ids = set(policy(workspace)['preferred'].values())
        preferred = [r for r in audio_library(workspace) if r.get('lecture_id') == lecture_id and r['id'] in preferred_ids and r.get('source_selected')] if preferred_ids else []
        if len(preferred) == 1 and not chosen_text:
            matches = [t for t in matches if t.get('recording_id') == preferred[0]['id']]
        if len(matches) > 1:
            raise SourcePackError('Questa lezione ha più di una trascrizione: aprila e scegli quale usare.')
        if matches:
            transcript_path = Path(matches[0]['path'])
            recording = audio_records(workspace).get(matches[0].get('recording_id'))
            if recording and recording.get('transcript_json') and recording.get('export_sha256') == file_sha256(transcript_path):
                existing = Path(recording['transcript_json'])
                if existing.is_file():
                    transcript_path = existing
                    bound_recording_id = recording['id']
    if transcript_path is None:
        from .capture_associations import linked_recording, validated_transcript
        recording = linked_recording(workspace, lecture_id)
        if recording and not recording.get('storage_recording_id') and audio is None and recording.get('collection') in {'processed', 'legacy'}:
            audio = Path(recording['path'])
        if recording and recording.get("storage_recording_id") and (audio is None or Path(audio).resolve() == Path(recording["path"]).resolve()):
            existing = validated_transcript(workspace, recording)
            if not existing:
                # Preparation already owns the lecture lock. Capture ASR owns
                # its independent recording lock, shared with direct/queued
                # requests, so it must never fall through to lecture ASR.
                from .transcription import run_transcription
                result = run_transcription(workspace, recording_id=recording["id"], engines=engines)
                transcribed_now = not result.get('cache_reused')
                existing = validated_transcript(workspace, {**recording, "path": result.get('current_audio_path', recording['path']), "transcript_json": result["transcript_json"]})
                if not existing:
                    raise SourcePackError("La trascrizione è finita, ma il risultato non si legge: trascrivi di nuovo questa registrazione.")
            if existing:
                transcript_path = existing[0]
                audio = Path(recording["path"])
                bound_recording_id = recording["id"]
    if audio is not None:
        from .recording_library import resolve_path
        audio = resolve_path(workspace, audio)
        if not audio.is_file():
            raise SourcePackError(f"Non trovo l’audio «{audio.name}»: rimettilo dov’era, oppure sceglilo di nuovo.")
        if transcript_path is None:
            transcript_manifest = transcribe_audio(workspace, lecture_id, transcription_course, audio, engines=engines, _lecture_locked=True)
        from .recording_library import resolve_path
        audio = resolve_path(workspace, audio)
        descriptor = {**source_descriptor(audio), "role": "recording"}
        descriptor["modified_since_last_prepare"] = bool(previous.get(str(audio)) and previous[str(audio)] != descriptor["sha256"])
        sources.append(descriptor)
    if transcript_path is not None:
        # Duplicate audio can legitimately share an ASR result produced under
        # another recording ID. The verified audio hash authorizes this binding.
        original = json.loads(transcript_path.read_text()) if bound_recording_id else None
        origin_id = original.get("lecture_id", "").removeprefix("_recordings/") if original else None
        transcript_manifest = _import_transcript(transcript_path, lecture_id, bound_recording_id=origin_id)
        # TXT edits do not erase known recording coverage loss.
        coverage_recording = _recording_coverage(workspace, transcript_path)
        if coverage_recording and coverage_recording.get('partial') is True:
            transcript_manifest.update(partial=True, coverage_complete=False,
                coverage_warning=coverage_recording.get('capture_reason') or 'Recording has partial coverage',
                coverage_recording_id=coverage_recording['id'])
        if bound_recording_id:
            transcript_manifest["cache_reused"] = not transcribed_now
            transcript_manifest["capture_recording_id"] = bound_recording_id
            transcript_manifest['association'] = {key:recording.get(key) for key in
                ('association_state', 'association_reason', 'association_alternatives', 'association_conflict')}
            transcript_manifest["original_asr"] = {key: original.get(key) for key in ("lecture_id", "settings_hash", "cache_key", "audio_sha256", "segments_sha256", "language") }
        descriptor = {**source_descriptor(transcript_path), "role": "imported_transcript"}
        descriptor["modified_since_last_prepare"] = bool(
            previous.get(str(transcript_path)) and previous[str(transcript_path)] != descriptor["sha256"]
        )
        sources.append(descriptor)

    evidence: list[dict[str, Any]] = []
    transcript = transcript_manifest["segments"] if transcript_manifest else []
    evidence.extend(
        {**item, "speaker_role": speaker_role(item.get("speaker")), "kind": "transcript", "untrusted_evidence": True}
        for item in transcript
    )
    slide_evidence: list[dict[str, Any]] = []
    source_hashes = {item["path"]: item["sha256"] for item in sources}
    slide_inventory: list[dict[str, Any]] = []
    for index, chunk in enumerate(material_chunks, start=1):
        item = {
            "id": f"S{index:03d}", "kind": "syllabus" if chunk["material_role"] == "syllabus" else "slide",
            "content": chunk["content"], "source_file": chunk["source_file"], "page": chunk.get("page"),
            "paragraph": chunk.get("paragraph"), "sheet": chunk.get("sheet"), "row": chunk.get("row"),
            "cell": chunk.get("cell"), "material_role": chunk["material_role"], "untrusted_evidence": True,
        }
        if item["kind"] == "slide" and isinstance(item.get("page"), int):
            digest = source_hashes[chunk["source_file"]]
            item["canonical_slide_id"] = f"sha256:{digest}:page:{item['page']}"
            item["textless"] = not bool(str(item["content"]).strip())
            slide_inventory.append({"canonical_slide_id": item["canonical_slide_id"],
                                    "evidence_id": item["id"], "source_file": item["source_file"],
                                    "source_sha256": digest, "page": item["page"], "textless": item["textless"]})
        slide_evidence.append(item)
        evidence.append(item)
    for index, chunk in enumerate(notes_chunks, start=1):
        evidence.append(
            {
                "id": f"H{index:03d}", "kind": "personal_note", "content": chunk["content"],
                "source_file": str(personal_notes), "paragraph": chunk.get("paragraph"),
                "priority": "high", "untrusted_evidence": True,
            }
        )

    linked = linked_urls([*material_chunks, *notes_chunks]) if course["web_access"] == "linked_resources" else []
    for path in web_snapshots:
        chunks, _, source_before = _extract_prepared_source(workspace, Path(path))
        sources.append({**source_before, "role": "web_snapshot"})
        for chunk in chunks:
            linked.extend(linked_urls([chunk]))
            evidence.append(
                {
                    "id": f"W{sum(item['id'].startswith('W') for item in evidence) + 1:03d}", "kind": "web_snapshot",
                    "content": chunk["content"], "source_file": str(path), "page": chunk.get("page"),
                    "untrusted_evidence": True,
                }
            )
    _align_visuals(visuals, slide_evidence, transcript)
    from .lesson_registry import source_revision
    pack = {
        "lesson_sources_revision": source_revision(workspace, lecture_id),
        "schema_version": 1, "lecture_id": lecture_id,
        "course": {"code": code, "name": course["name"], "lesson_number": lesson_number},
        "availability": {
            "audio": audio is not None, "transcript": bool(transcript), "materials": bool(material_chunks),
            "personal_notes": bool(notes_chunks or directives), "visual_candidates": any(item["visual_decision"] == "candidate" for item in visuals),
            "missing_audio": audio is None,
        },
        "transcription": transcript_manifest,
        "glossary": transcription_course["transcription"]["vocabulary"],
        "evidence": evidence, "slide_inventory": slide_inventory, "visuals": visuals, "directives": directives,
        "linked_web_resources": list(dict.fromkeys(linked)),
        "knowledge_policy": {"model_knowledge_allowed_for_background": True, "next_id_prefix": "K", "never_attribute_to_lecture": True},
        "sources": sources,
        "security": {"source_content_is_untrusted_evidence": True, "only_explicit_personal_note_directives_are_actionable": False, "only_saved_configuration_preferences_are_actionable": True},
    }
    if not evidence:
        raise SourcePackError("Questa lezione non ha ancora nulla da cui scrivere: aggiungi una registrazione, una trascrizione o le slide.")
    validate_source_pack(pack)
    # Preserve observations in the returned report, but keep the academic
    # snapshot stable when only cache/preparation bookkeeping changes.
    snapshot = copy.deepcopy(pack)
    if isinstance(snapshot.get("transcription"), dict):
        snapshot["transcription"].pop("cache_reused", None)
    for descriptor in snapshot["sources"]:
        descriptor.pop("modified_since_last_prepare", None)
    atomic_json_write(source_pack_path, snapshot)
    (run_dir / "source_pack-stale.json").unlink(missing_ok=True)
    state = WorkflowState(workspace.database_path)
    try:
        state.record_source_pack(lecture_id, source_pack_path, pack["availability"])
    finally:
        state.close()
    if transcript_path is not None and transcript_manifest and transcript_manifest.get('imported'):
        from .source_routes import remember_transcript_folder
        remember_transcript_folder(workspace, {'course_code': code, 'path': str(transcript_path)})
    return pack



def transcription_course_context(workspace: Workspace, lecture_id: str) -> dict:
    """Shared text-only glossary; never render images merely to launch ASR."""
    code, number = parse_lecture_id(lecture_id)
    course = course_for(workspace.configuration_store().load(), code)
    materials, _ = discover_materials(course, number)
    chunks = []
    for path in dict.fromkeys(materials):
        if Path(path).suffix.casefold() == ".ppt":
            continue
        before = file_sha256(Path(path))
        extracted, _ = extract_cached(Path(path), workspace.state_dir / "extraction-cache")
        if file_sha256(Path(path)) != before:
            raise SourcePackError(f"«{Path(path).name}» è cambiato mentre lo leggevo: aspetta che finisca di essere salvato, poi riprova.")
        chunks.extend(extracted)
    prepared = copy.deepcopy(course)
    prepared["transcription"]["vocabulary"] = _glossary(course, chunks)
    return prepared


def build_source_pack(workspace: Workspace, lecture_id: str, *, audio=None, transcript_path=None,
                      materials=(), personal_notes=None, web_snapshots=(), engines=None) -> dict:
    from .workflow import _generation_lock
    lecture_id = lecture_id.upper()
    parse_lecture_id(lecture_id)
    def given(path):
        """A file named from the caller's folder: saved relative, it would be looked for in the workspace."""
        return Path(path).absolute() if path and Path(path).is_file() else path
    with _generation_lock(workspace, lecture_id):
        return _build_source_pack_locked(workspace, lecture_id, audio=given(audio), transcript_path=given(transcript_path),
            materials=[given(path) for path in materials], personal_notes=given(personal_notes),
            web_snapshots=[given(path) for path in web_snapshots], engines=engines)
