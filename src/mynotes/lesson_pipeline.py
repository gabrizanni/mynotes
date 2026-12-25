"""One lesson from audio to updated notes: `mynotes lesson process COURSE-LNN`.

Stages, reported through `progress(stage, detail)`:

1. CHECKING: the lesson ID and course, then the existing preparation, which
   reuses a transcript already on disk (never starting transcription itself).
2. TRANSCRIBING: only when no usable transcript exists, or `audio` is given.
   A side thread reports the persisted transcription phase every second. An
   explicit `audio` is prepared for this lesson (see `_prepare_with_audio`).
   A given `transcript` skips this stage: it is imported exactly as
   `prepare --transcript` imports it (`audio` and `transcript` exclude each
   other).
3. PREPARING: the source pack, from the new or imported transcript.
4. The `notes` stages (GENERATING, BUILDING_WORD, UPDATING_WORD, ...).
   `resume` continues a saved notes job (`notes --resume BATCH`) and
   `regenerate` explicitly starts a new generation that keeps the old attempts
   (`notes --regenerate`): the way out after a failed paid writing attempt,
   which an ordinary rerun refuses to repeat.

Exit codes follow `transcribe` and `notes`: 0 completed (or awaiting
approval), 2 not completed, 3 BUSY, 4 NEEDS_REVIEW. Errors raised by the notes
step propagate to the CLI, which reports them as `notes` does.
"""
from __future__ import annotations

import sqlite3
import threading
from collections.abc import Callable
from contextlib import suppress
from pathlib import Path
from typing import Any

from .refusals import TOO_HIGH, no_course, record, said
from .workspace import Workspace

Progress = Callable[[str, dict[str, Any]], None]
TRANSCRIPT_REASONS = {"MISSING_TRANSCRIPT", "UNBOUND_CACHED_TRANSCRIPT"}
# PARTIALLY_PUBLISHED: every lesson has its Word; the course's kept the personal edits it met.
NOTES_DONE = {"COMPLETED", "COMPLETED_WITH_WARNINGS", "AWAITING_APPROVAL", "PARTIALLY_PUBLISHED"}


def _watch_transcription(workspace: Workspace, lecture_id: str, emit: Progress, stop: threading.Event) -> None:
    from .transcription import transcription_status
    last = None
    while not stop.wait(1.0):
        try:
            state = transcription_status(workspace, lecture_id)
        except Exception:  # A status read must never stop the transcription.
            continue
        current = (state.get("status"), state.get("phase"), round(state.get("elapsed_seconds") or 0))
        if current != last and state.get("status") == "RUNNING":
            last = current
            emit("TRANSCRIBING", {"lecture_id": lecture_id, "phase": state.get("phase"),
                                  "elapsed_seconds": state.get("elapsed_seconds")})


def _prepare_with_audio(workspace: Workspace, lecture_id: str, audio: Path) -> dict:
    """Bind an explicit recording to this lesson, as `prepare LECTURE --audio FILE` does.

    `run_transcription` keeps the library identity of a recording it lists, so a
    file from a linked Recordings folder that is not yet assigned to a lesson
    would be transcribed as an unassigned recording and the lesson would still
    have no transcript. Preparation transcribes it for the lesson instead (a
    recording already linked to this lesson keeps its own transcript) and
    writes the source pack in the same step.
    """
    from .asr import ASRBusyError
    from .sourcepack import build_source_pack
    from .transcription import transcription_status
    from .workflow import WorkflowError
    try:
        pack = build_source_pack(workspace, lecture_id, audio=audio)
    except WorkflowError as error:
        if isinstance(error.__cause__, BlockingIOError):  # the lesson lock is held by another run
            raise ASRBusyError(f"BUSY: {said(error)}", transcription_status(workspace, lecture_id)) from error
        raise
    manifest = pack.get("transcription") or {}
    has_transcript = bool(pack.get("availability", {}).get("transcript"))
    return {"lecture_id": lecture_id, "status": manifest.get("status") or ("COMPLETED" if has_transcript else "MISSING"),
            "cache_reused": manifest.get("cache_reused", False), "segments": len(manifest.get("segments") or []),
            "audio_duration_seconds": manifest.get("audio_duration_seconds"),
            "source_pack": str(workspace.runs_dir / lecture_id / "source_pack.json")}


def _transcribe(workspace: Workspace, lecture_id: str, audio: Path | None, emit: Progress) -> tuple[int, dict]:
    """Run transcription like `transcribe --json`; returns (exit code, result)."""
    from .asr import ASRBusyError, ASRError, ASRReviewError
    from .configuration import ConfigurationError
    from .ingestion import IngestionError
    from .sourcepack import SourcePackError
    from .transcription import run_transcription
    from .workflow import WorkflowError
    identity = {"lecture_id": lecture_id}
    emit("TRANSCRIBING", {"lecture_id": lecture_id, "phase": "starting"})
    stop = threading.Event()
    watcher = threading.Thread(target=_watch_transcription, args=(workspace, lecture_id, emit, stop), daemon=True)
    watcher.start()
    try:
        if audio is not None:
            result = _prepare_with_audio(workspace, lecture_id, audio)
        else:
            result = run_transcription(workspace, lecture_id, audio=None, progress=False)
    except ASRBusyError as error:
        return 3, {"status": "BUSY", **identity, "message": said(error), "current": getattr(error, "state", {})}
    except ASRReviewError as error:
        return 4, {"status": "NEEDS_REVIEW", **identity, "message": said(error), "issues": getattr(error, "issues", []),
                   "raw_path": str(getattr(error, "path", ""))}
    except (ASRError, ConfigurationError, SourcePackError, IngestionError, WorkflowError, OSError, ValueError) as error:
        return 2, {"status": "FAILED", **identity, **record(error)}
    finally:
        stop.set()
        watcher.join(timeout=5)
    return 0, result


def _import_transcript(workspace: Workspace, lecture_id: str, transcript: Path, emit: Progress, *, replace: bool = False) -> tuple[int, dict]:
    """Copy `transcript` into the collection and build the source pack from it; returns (exit code, result).

    A file that MyNotes already keeps, and its own JSON format, are used where they are.
    """
    from .ingestion import IngestionError
    from .recording_library import folder
    from .sourcepack import SourcePackError, build_source_pack
    from .transcript_library import import_transcript
    from .workflow import parse_lecture_id
    emit("PREPARING", {"lecture_id": lecture_id, "transcript": "imported"})
    try:
        kept = any(transcript.resolve().is_relative_to(base.resolve()) for base in (workspace.root, folder(workspace)))
        if not kept and transcript.suffix.casefold() != ".json":
            course, number = parse_lecture_id(lecture_id)
            copied = import_transcript(workspace, transcript, course=course, lesson=number, replace=replace)
            if copied["status"] == "CONFLICT":
                return 2, {**copied, "status": "FAILED"}
            transcript = Path(copied["transcript"]["path"])
        build_source_pack(workspace, lecture_id, audio=None, transcript_path=transcript)
    except (SourcePackError, IngestionError, OSError, ValueError) as error:
        return 2, {"status": "FAILED", "lecture_id": lecture_id, **record(error)}
    return 0, {"status": "IMPORTED", "lecture_id": lecture_id, "path": str(transcript),
               "source_pack": str(workspace.runs_dir / lecture_id / "source_pack.json")}


def _given_audio(workspace: Workspace, course: str, number: int, audio: Path, replace: bool) -> tuple[Path | None, dict | None]:
    """The audio to hear, None when its text is already there; and what else the lesson has: the student decides, before anything is heard."""
    from .notes_sources import files_read
    from .recording_library import discover
    from .transcript_library import from_audio, occupied
    from .utils import file_sha256, read_state
    if not audio.is_file():
        return audio, None
    lecture, digest = f"{course}-L{number:02d}", file_sha256(audio)
    other = occupied(workspace, course, number, audio.name, but=digest)
    mine = from_audio(workspace, lecture, digest)
    if mine:
        if other and replace:
            _use_for_notes(workspace, mine)
        return None, None if replace or mine["chosen"] else other
    pack = workspace.runs_dir / lecture / "source_pack.json"
    if digest in {source["sha256"] for source in files_read(read_state(pack)) or []}:
        return audio, None
    size = audio.stat().st_size
    copy = next((Path(row["path"]) for row in discover(workspace) if row.get("lecture_id") == lecture and row["audio_available"]
                 and Path(row["path"]).stat().st_size == size and file_sha256(Path(row["path"])) == digest), None)
    return copy or audio, other


def _give_lesson(workspace: Workspace, course: str, number: int, audio: Path) -> None:
    """A recording that the library keeps without a course is of the lesson it was chosen for: nobody asks for its course again."""
    from .capture_associations import assign_recordings
    from .recording_library import discover
    place = str(audio.resolve())
    row = next((row for row in discover(workspace) if row["path"] == place and not row.get("course_code")), None)
    if row:
        # The lesson has another recording, or notes of its course are being written: this one stays where it is, and the lesson goes on.
        with suppress(ValueError, RuntimeError, OSError, sqlite3.Error):
            assign_recordings(workspace, [{"recordingID": row["id"], "courseCode": course, "lessonNumber": number}])


def _use_for_notes(workspace: Workspace, text: dict) -> None:
    from .lesson_registry import action
    action(workspace, {"action": "review-sources", "id": text["lesson_id"], "transcript": text["id"]})


def process_lesson(workspace: Workspace, lecture_id: str, *, audio: Path | None = None, transcript: Path | None = None,
                   provider: str | None = None, quality: str | None = None, instructions: str | None = None,
                   image_limit: int | None = None, speaker_focus: str | None = None, context_lessons: list[str] | None = None,
                   resume: str | None = None, regenerate: bool = False,
                   progress: Progress | None = None, provider_adapter=None) -> tuple[int, dict[str, Any]]:
    """Run the four stages for one lesson; returns (exit code, result)."""
    from .notes_sources import prepare, request
    from .workflow import WorkflowError, parse_lecture_id
    emit = progress or (lambda *_: None)
    lecture = lecture_id.upper()
    course, number = parse_lecture_id(lecture)
    if audio is not None and transcript is not None:
        raise WorkflowError("Give an audio file or a transcript, not both")
    if resume and (regenerate or audio is not None or transcript is not None):
        raise WorkflowError("--resume continues a saved notes job: give no audio, transcript or --regenerate")
    emit("CHECKING", {"lecture_id": lecture})
    if not any(item["code"] == course for item in workspace.configuration_store().load()["courses"]):
        raise WorkflowError(no_course(course))
    if number > 99:  # Said before the audio is heard: the notes would not come.
        raise WorkflowError(TOO_HIGH)
    result: dict[str, Any] = {"lecture_id": lecture, "provider_invoked": False}
    options = dict(provider=provider, quality=quality, instructions=instructions, image_limit=image_limit,
                   speaker_focus=speaker_focus, context_lessons=context_lessons)
    if transcript is not None:
        code, imported = _import_transcript(workspace, lecture, transcript, emit, replace=regenerate)
        result["transcription"] = imported
        if code:
            return code, {**result, "status": imported["status"], "stage": "PREPARING", "message": imported["message"]}
        pending, _ = prepare(workspace, [lecture])
        if pending:
            return 2, {**result, "status": "NEEDS_TRANSCRIPT", "stage": "PREPARING",
                       "lessons_needing_preparation": pending, "asr_started": False}
        return _write_notes(workspace, course, number, result, options, resume=resume, regenerate=regenerate, emit=emit,
                            provider_adapter=provider_adapter)
    taken, given = None, Path(audio).expanduser() if audio is not None else None
    if given is not None:
        audio, taken = _given_audio(workspace, course, number, given, regenerate)
        if taken and not regenerate:
            return 2, {**result, "status": "FAILED", "stage": "CHECKING", "transcription": {**taken, "status": "FAILED"}, "message": taken["message"]}
        if audio is not None:
            _give_lesson(workspace, course, number, audio)
    pending, scope = ([], None) if audio is not None else request(workspace, course, [number], instructions=instructions, regenerate=regenerate, resume=resume)
    transcribed = audio is not None or (pending and all(item["reason"] in TRANSCRIPT_REASONS for item in pending))
    if transcribed:
        code, transcription = _transcribe(workspace, lecture, audio, emit)
        result["transcription"] = transcription
        if code:
            return code, {**result, "status": transcription["status"], "stage": "TRANSCRIBING"}
        emit("PREPARING", {"lecture_id": lecture})
        if taken:  # The student has just said that this audio is the right one: its text wins over the others.
            from .transcript_library import from_audio, import_transcript
            from .utils import file_sha256
            if mine := from_audio(workspace, lecture, file_sha256(given)):
                _use_for_notes(workspace, mine)
            else:
                import_transcript(workspace, workspace.runs_dir / lecture / "asr/transcript.txt", course=course, lesson=number,
                                  replace=True, name=given.with_suffix(".txt").name)
        pending, _ = prepare(workspace, [lecture])
    else:
        result["transcription"] = {"status": "REUSED"} if not pending else {"status": "NOT_STARTED"}
        emit("PREPARING", {"lecture_id": lecture, "transcript": "existing" if not pending else "unavailable"})
    if pending:
        return 2, {**result, "status": "NEEDS_TRANSCRIPT", "stage": "PREPARING", "lessons_needing_preparation": pending,
                   "asr_started": bool(transcribed)}
    return _write_notes(workspace, course, number, result, options, resume=resume, regenerate=regenerate, emit=emit,
                        provider_adapter=provider_adapter, scope=scope)


def _write_notes(workspace: Workspace, course: str, number: int, result: dict[str, Any], options: dict[str, Any], *,
                 resume, regenerate, emit: Progress, provider_adapter, scope=None) -> tuple[int, dict[str, Any]]:
    from .notes_chain import run
    notes = run(workspace, course, [number], resume=resume, regenerate=regenerate, progress=emit, prepared=True, scope=scope,
                provider_adapter=provider_adapter, **options)
    result.update(status=notes["status"], notes=notes, provider_invoked=notes.get("provider_invoked"))
    return (0 if notes["status"] in NOTES_DONE else 2), result
