"""Configurable local speech recognition with deterministic cache metadata."""

from __future__ import annotations

import errno
import hashlib
import contextvars
from . import file_lock
import os
import signal
import threading
import time
import uuid
import wave
from contextlib import contextmanager
import json
import math
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Protocol

from .asr_outcome import DAMAGED, FAILED, explain
from .platform_paths import is_linux
from .provider_process import popen_leashed, release
from .utils import atomic_json_write, file_sha256, replace_file
from .workspace import Workspace


class ASRBusyError(RuntimeError):
    """A conflicting operation is already running; no engine was started."""

    def __init__(self, message, state=None):
        super().__init__(message)
        self.state = state or {}


ENGINE_MISSING = ("ENGINE_MISSING: Il programma che trascrive non è completo su questo computer. Apri le Impostazioni e installa o ripara i componenti, "
                  "poi riprova: l’audio è al sicuro.")


class ASRError(RuntimeError):
    """Raised when a requested local ASR capability is unavailable or fails."""

    in_plain_words = FAILED


def _number(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _confidence(value: Any) -> float:
    number = _number(value, 0.0)
    return max(0.0, min(1.0, number)) if math.isfinite(number) else 0.0


def timestamp(seconds: float) -> str:
    whole = max(0, int(seconds))
    return f"{whole // 3600:02d}:{(whole % 3600) // 60:02d}:{whole % 60:02d}"


def speaker_role(speaker: Any) -> str:
    """Only an explicit role label establishes professor or student status."""
    label = str(speaker or "UNKNOWN").strip().casefold()
    if label in {"professor", "teacher", "instructor", "lecturer"}:
        return "Professor"
    if re.fullmatch(r"student(?:\s+\d+)?", label):
        return "Student"
    return "UNKNOWN"


def parse_asr_payload(payload: Any) -> list[dict[str, Any]]:
    """Normalize WhisperKit, FluidAudio and common Whisper JSON shapes."""
    if isinstance(payload, list):
        raw = payload
    elif isinstance(payload, dict):
        nested = payload.get("result") if isinstance(payload.get("result"), dict) else {}
        raw = payload.get("segments") or payload.get("chunks") or nested.get("segments") or []
        timings = payload.get("wordTimings") or payload.get("word_timings")
        if not raw and isinstance(timings, list):
            raw, buffer = [], []
            for word in timings:
                if not isinstance(word, dict):
                    continue
                buffer.append(word)
                start = _number(buffer[0].get("startTime", buffer[0].get("start")), float("nan"))
                end = _number(word.get("endTime", word.get("end")), float("nan"))
                token = str(word.get("word", word.get("text", "")))
                if end - start >= 18 or token.rstrip().endswith((".", "?", "!")):
                    raw.append({"start": start, "end": end, "words": buffer})
                    buffer = []
            if buffer:
                raw.append({"start": buffer[0].get("startTime", buffer[0].get("start")),
                            "end": buffer[-1].get("endTime", buffer[-1].get("end")), "words": buffer})
        if not raw and payload.get("text"):
            raw = [payload]
    else:
        raw = []
    result: list[dict[str, Any]] = []
    cursor = 0.0
    for item in raw:
        if not isinstance(item, dict):
            continue
        bounds = item.get("timestamp") or item.get("timestamps")
        start = item.get("start", item.get("startTime", cursor))
        end = item.get("end", item.get("endTime", start))
        if isinstance(bounds, (list, tuple)) and len(bounds) >= 2:
            start, end = bounds[:2]
        start_f = _number(start, float("nan"))
        end_f = _number(end, float("nan"))
        words: list[dict[str, Any]] = []
        for word in item.get("words", []) if isinstance(item.get("words"), list) else []:
            if not isinstance(word, dict):
                continue
            token = str(word.get("word", word.get("text", ""))).strip()
            if not token:
                continue
            word_start = _number(word.get("start", word.get("startTime", start_f)), start_f)
            word_end = _number(word.get("end", word.get("endTime", word_start)), float("nan"))
            words.append(
                {
                    "word": token,
                    "start": word_start,
                    "end": word_end,
                    "confidence": _confidence(word.get("probability", word.get("confidence"))),
                    "confidence_source": "engine" if word.get("probability", word.get("confidence")) is not None else "unavailable",
                }
            )
        text = str(item.get("text") or item.get("transcript") or "").strip()
        text = re.sub(r"<\|[^|]+\|>", " ", text)
        if words and not text:
            text = " ".join(word["word"] for word in words)
        text = re.sub(r"\s+([,.;:!?])", r"\1", re.sub(r"\s+", " ", text)).strip()
        if not text or re.fullmatch(r"(?:\[ ?BLANK_AUDIO ?\] ?)+", text):  # What Whisper writes where nobody speaks.
            continue
        confidence = _number(item.get("confidence", item.get("score")), float("nan"))
        confidence_source = "engine"
        if words:
            known = [word["confidence"] for word in words if word["confidence_source"] != "unavailable"]
            confidence = sum(known) / len(known) if known else 0.0
            confidence_source = "word_average" if len(known) == len(words) else "partial_word_average" if known else "unavailable"
        elif not math.isfinite(confidence):
            logprob = _number(item.get("avgLogprob", item.get("avg_logprob")), float("nan"))
            if math.isfinite(logprob) and logprob <= 0:
                confidence = math.exp(logprob)
                confidence_source = "avg_logprob_proxy"
            else:
                confidence = 0.0
                confidence_source = "unavailable"
        normalized = {"start": start_f, "end": end_f, "text": text, "confidence": _confidence(confidence)}
        normalized["confidence_source"] = confidence_source
        for target, aliases in {"avg_logprob": ("avgLogprob", "avg_logprob"),
                                "compression_ratio": ("compressionRatio", "compression_ratio"),
                                "no_speech_prob": ("noSpeechProb", "no_speech_prob")}.items():
            value = next((item[key] for key in aliases if key in item), None)
            if value is not None:
                normalized[target] = _number(value, float("nan"))
        if words:
            normalized["words"] = words
        if item.get("speaker") or item.get("speakerId"):
            normalized["speaker"] = str(item.get("speaker") or item.get("speakerId"))
        result.append(normalized)
        cursor = end_f
    return result


@dataclass(frozen=True)
class EngineResult:
    engine: str
    model: str
    version: str
    segments: list[dict[str, Any]]
    timestamp_mode: str | None = None
    verified_empty: bool = False
    language: str | None = None


class SpeechEngine(Protocol):
    name: str

    def transcribe(
        self,
        audio: Path,
        output_dir: Path,
        *,
        model: str,
        language: str,
        vocabulary: list[str],
        prompt: str,
        clips: list[tuple[float, float]] | None = None,
    ) -> EngineResult: ...


_execution = contextvars.ContextVar("asr_execution", default=None)


def _run(command: list[str], *, timeout: int = 7200) -> subprocess.CompletedProcess[str]:
    """Drain both streams to private logs with bounded memory and real heartbeats."""
    execution = _execution.get()
    if execution is None:
        return _run_legacy(command, timeout=timeout)
    log_dir, update = execution
    log_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    prefix = uuid.uuid4().hex
    paths = {name: log_dir / f"{prefix}.{name}.log" for name in ("stdout", "stderr")}
    buffers = {name: bytearray() for name in paths}
    try:
        # Killed or not, this process never leaves an engine working for nobody: it would hold gigabytes for an hour.
        process = (subprocess.Popen if os.name == "nt" else popen_leashed)(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError as error:
        raise ASRError(f"ENGINE_START: {Path(command[0]).name}: {error}") from error
    is_engine = len(command) > 1 and (command[1] == "transcribe" or "--output-json-full" in command)
    update(None, subprocess_pid=process.pid, **({"engine_pid": process.pid, "engine_running": True, "engine_started_at": time.time()} if is_engine else {}))
    def drain(name, stream):
        with paths[name].open("wb") as handle:
            os.chmod(paths[name], 0o600)
            while chunk := stream.read1(65536):
                handle.write(chunk)
                handle.flush()
                buffers[name].extend(chunk)
                if len(buffers[name]) > 1024 * 1024:
                    del buffers[name][:-1024 * 1024]
        stream.close()
    threads = [threading.Thread(target=drain, args=(name, getattr(process, name)), daemon=True) for name in paths]
    for thread in threads:
        thread.start()
    if is_engine:  # A slow computer takes longer than the lesson lasts: that is not an engine that hangs.
        timeout = max(timeout, 3 * (getattr(update, "state", {}).get("audio_duration_seconds") or 0))
    waited = 0  # Not by the clock: on Windows it goes on while the computer sleeps.
    try:
        while True:
            step = min(5, timeout - waited)
            try:
                process.wait(timeout=step)
                break
            except subprocess.TimeoutExpired:
                waited += step
                update("processing", logs={name: str(path) for name, path in paths.items()})
                if waited >= timeout:
                    raise ASRError(f"TIMEOUT: {Path(command[0]).name} exceeded {timeout} seconds")
    except BaseException:
        # Only terminate the dedicated group created by this invocation.
        if os.name == "nt":
            # The native whisper-cli worker performs inference in this process.
            process.kill()
            process.wait()
        else:
            try:
                os.killpg(process.pid, signal.SIGTERM)
                process.wait(timeout=2)
            except (ProcessLookupError, PermissionError, subprocess.TimeoutExpired):  # macOS refuses for one that has just ended.
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass
                process.wait()
        raise
    finally:
        release(process)
        if is_engine:
            update(None, engine_running=False, engine_finished_at=time.time())
        for thread in threads:
            thread.join(timeout=5)
    stdout, stderr = (bytes(buffers[name]).decode("utf-8", errors="replace") for name in ("stdout", "stderr"))
    if process.returncode:
        raise ASRError(f"ENGINE_ERROR: {Path(command[0]).name}: {(stderr or stdout)[-2000:]}")
    return subprocess.CompletedProcess(command, process.returncode, stdout, stderr)


def _run_legacy(command: list[str], *, timeout: int = 7200) -> subprocess.CompletedProcess[str]:
    try:
        completed = subprocess.run(command, capture_output=True, text=True, timeout=timeout)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise ASRError(f"Local tool could not run: {command[0]}") from error
    if completed.returncode:
        detail = completed.stderr.strip() or completed.stdout.strip() or f"exit {completed.returncode}"
        raise ASRError(f"Local tool failed ({Path(command[0]).name}): {detail}")
    return completed


def _tool_version(executable: str) -> str:
    try:
        output = subprocess.run([executable, "--version"], capture_output=True, text=True, timeout=10)
        line = (output.stdout or output.stderr).strip().splitlines()[0]
        if output.returncode == 0 and re.search(r"\d+\.\d+", line) and 'Unknown command' not in line:
            return line
    except (OSError, subprocess.TimeoutExpired, IndexError):
        pass
    path = Path(executable)
    return 'sha256:' + file_sha256(path) if path.is_file() else "unknown"


def _latest_segments(directory: Path) -> list[dict[str, Any]]:
    for path in sorted(directory.rglob("*.json"), key=lambda item: item.stat().st_mtime, reverse=True):
        try:
            parsed = parse_asr_payload(json.loads(path.read_text(encoding="utf-8")))
        except (OSError, json.JSONDecodeError):
            continue
        if parsed:
            return parsed
    return []


def _progress(phase=None, **changes):
    execution = _execution.get()
    if execution:
        execution[1](phase, **changes)


def _ready_model(model_dir, tokenizer_dir, model):
    candidates = [p for p in model_dir.rglob(f"*{model}") if p.is_dir() and ".cache" not in p.parts]
    ready = []
    for path in candidates:
        if not all((path / (name + ".mlmodelc")).is_dir() and any((path / (name + ".mlmodelc")).iterdir())
                   for name in ("AudioEncoder", "TextDecoder", "MelSpectrogram")):
            continue
        # WhisperKit searches bundled tokenizer assets as well as its Hub cache.
        tokenizers = [path, tokenizer_dir, *[p.parent for p in tokenizer_dir.rglob("tokenizer.json")]]
        for tokens in tokenizers:
            try:
                if not all((tokens / name).is_file() and (tokens / name).stat().st_size > 0
                           for name in ("tokenizer.json", "tokenizer_config.json", "vocab.json", "merges.txt")):
                    continue
                for name in ("tokenizer.json", "tokenizer_config.json", "vocab.json"):
                    if not isinstance(json.loads((tokens/name).read_text()), dict):
                        raise ValueError("Invalid tokenizer")
                ready.append(path)
                break
            except (OSError, ValueError):
                continue
    return ready[0] if len(ready) == 1 else None


def engine_ready(workspace, settings) -> bool:
    """False when no recording could be transcribed now: the engine or its model is missing, or only half of it is there."""
    engine = default_engines(workspace, settings).get(settings.get('primary_engine'))
    if isinstance(engine, WhisperCppEngine):
        return (engine.model_dir / f"ggml-{settings['primary_model']}.bin").is_file()
    if isinstance(engine, ArgmaxEngine):
        return (shutil.which(engine.executable) is not None and engine.model_dir.is_dir()
                and _ready_model(engine.model_dir, engine.tokenizer_dir, settings['primary_model']) is not None)
    return engine is not None


@contextmanager
def _model_read_lease(model_dir, tokenizer_dir, model):
    """Prepared components are immutable readers; never hold EX during ASR."""
    lock = model_dir.parent / ".asr-model-preparation.lock"
    with lock.open("a+") as lease:
        _progress("waiting_model", engine_running=False)
        # Nonblocking polling keeps cancellation and liveness responsive.
        while True:
            try:
                file_lock.flock(lease, file_lock.LOCK_SH | file_lock.LOCK_NB)
                break
            except BlockingIOError:
                time.sleep(.1)
        path = _ready_model(model_dir, tokenizer_dir, model)
        if path is None:
            file_lock.flock(lease, file_lock.LOCK_UN)
            while True:
                try:
                    file_lock.flock(lease, file_lock.LOCK_EX | file_lock.LOCK_NB)
                    break
                except BlockingIOError:
                    time.sleep(.1)
            # A setup process may have prepared the assets while we waited.
            path = _ready_model(model_dir, tokenizer_dir, model)
            if path is None:
                raise ASRError(ENGINE_MISSING)
            if os.name == "nt":
                # Win32 locks stack on the same handle instead of converting.
                file_lock.flock(lease, file_lock.LOCK_SH)
                file_lock.flock(lease, file_lock.LOCK_UN)
            else:
                file_lock.flock(lease, file_lock.LOCK_SH)
        yield path


class ArgmaxEngine:
    name = "argmax"

    def __init__(self, executable: str, model_dir: Path, tokenizer_dir: Path, *, word_timestamps: bool = False, use_prompt: bool = False) -> None:
        self.timestamp_mode = "word" if word_timestamps else "segment"
        self.decoder_prompt = "provided" if use_prompt else "none"
        self.executable = executable
        self.model_dir = model_dir
        self.tokenizer_dir = tokenizer_dir

    def transcribe(self, audio: Path, output_dir: Path, *, model: str, language: str, vocabulary: list[str], prompt: str, clips: list[tuple[float, float]] | None = None) -> EngineResult:
        if not Path(self.executable).is_file() and shutil.which(self.executable) is None:
            raise ASRError(ENGINE_MISSING) from FileNotFoundError(self.executable)
        output_dir.mkdir(parents=True, exist_ok=True)
        if clips:
            combined: list[dict[str, Any]] = []
            version = _tool_version(self.executable)
            for number, (start, end) in enumerate(clips, start=1):
                clip = output_dir / "clips" / f"clip-{number:03d}.wav"
                offset = extract_audio_clip(audio, clip, start=start, duration=max(0.1, end - start))
                result = self.transcribe(
                    clip, output_dir / f"clip-{number:03d}", model=model, language=language,
                    vocabulary=vocabulary, prompt=prompt, clips=None,
                )
                version = result.version
                for segment in result.segments:
                    shifted = dict(segment)
                    shifted["start"] = _number(segment.get("start")) + offset
                    shifted["end"] = _number(segment.get("end")) + offset
                    if segment.get("words"):
                        shifted["words"] = [
                            {**word, "start": _number(word.get("start")) + offset, "end": _number(word.get("end")) + offset}
                            for word in segment["words"]
                        ]
                    combined.append(shifted)
            return EngineResult(self.name, model, version, combined, self.timestamp_mode)
        self.model_dir.mkdir(parents=True, exist_ok=True)
        self.tokenizer_dir.mkdir(parents=True, exist_ok=True)
        command = [
            self.executable, "transcribe", "--audio-path", str(audio),
            "--report",
            "--report-path", str(output_dir), "--download-model-path", str(self.model_dir),
            "--download-tokenizer-path", str(self.tokenizer_dir), "--concurrent-worker-count", "1",
        ]
        # WhisperKit 1.1.0 promptTokens + word alignment corrupts timings (#542).
        # Primary decoding is unprompted; vocabulary is reserved for local verification.
        if self.timestamp_mode == "word":
            command.append("--word-timestamps")
        command.append("--incremental-loading")
        if language != "auto":
            command.extend(["--language", language])
        combined_prompt = ", ".join(vocabulary)
        if prompt:
            combined_prompt = f"{prompt}. {combined_prompt}" if combined_prompt else prompt
        if combined_prompt and self.decoder_prompt == "provided":
            command.extend(["--prompt", combined_prompt])
        with _model_read_lease(self.model_dir, self.tokenizer_dir, model) as local_model:
            command.extend(["--model-path", str(local_model)])
            _progress("primary_pass", engine_running=False)
            completed = _run(command)
        segments = _latest_segments(output_dir)
        if not segments and completed.stdout.strip().startswith(("{", "[")):
            try:
                segments = parse_asr_payload(json.loads(completed.stdout))
            except json.JSONDecodeError:
                pass
        if not segments:
            raise ASRError("Argmax finished without a readable timestamped transcript")
        detected = None
        for report in sorted(output_dir.rglob('*.json'), key=lambda p:p.stat().st_mtime, reverse=True):
            try:
                value = json.loads(report.read_text()).get('language')
                if isinstance(value, str) and re.fullmatch(r'[a-z]{2,3}', value):
                    detected = value; break
            except (OSError, ValueError, AttributeError):
                pass
        return EngineResult(self.name, model, _tool_version(self.executable), segments, self.timestamp_mode, language=detected)

    def recognize(self, clips: list[Path], output_dir: Path, *, model: str) -> list[tuple[str | None, str]]:
        """(language, words) of each short clip. One process for all: loading the model takes longer than listening."""
        with _model_read_lease(self.model_dir, self.tokenizer_dir, model) as local_model:
            _progress("primary_pass", engine_running=False)
            _run([self.executable, "transcribe", *(part for clip in clips for part in ("--audio-path", str(clip))),
                  "--report", "--report-path", str(output_dir), "--download-model-path", str(self.model_dir),
                  "--download-tokenizer-path", str(self.tokenizer_dir), "--concurrent-worker-count", "1", "--model-path", str(local_model)])
        heard = []
        for clip in clips:
            report = output_dir / f"{clip.stem}.json"  # Not there for a clip without words.
            payload = json.loads(report.read_text(encoding="utf-8")) if report.is_file() else {}
            heard.append((payload.get("language"), " ".join(segment["text"] for segment in parse_asr_payload(payload))))
        return heard


class FluidAudioEngine:
    name = "fluidaudio"

    def __init__(self, executable: str) -> None:
        self.executable = executable

    def transcribe(self, audio: Path, output_dir: Path, *, model: str, language: str, vocabulary: list[str], prompt: str, clips: list[tuple[float, float]] | None = None) -> EngineResult:
        if clips:
            combined = []
            version = _tool_version(self.executable)
            for number, (start, end) in enumerate(clips, 1):
                clip = output_dir / f"clip-{number:03d}.wav"
                offset = extract_audio_clip(audio, clip, start=start, duration=end-start)
                result = self.transcribe(clip, output_dir / f"clip-{number:03d}", model=model,
                                        language=language, vocabulary=vocabulary, prompt=prompt)
                version = result.version
                for segment in result.segments:
                    combined.append({**segment, "start": segment["start"]+offset, "end": segment["end"]+offset,
                        "words": [{**word, "start": word["start"]+offset, "end": word["end"]+offset} for word in segment.get("words", [])]})
            return EngineResult(self.name, model, version, combined, "word")
        output_dir.mkdir(parents=True, exist_ok=True)
        output = output_dir / "transcription.json"
        vocabulary_path = output_dir / "vocabulary.txt"
        vocabulary_path.write_text("\n".join(vocabulary) + ("\n" if vocabulary else ""), encoding="utf-8")
        command = [
            self.executable, "transcribe", str(audio), "--model-version", model,
            "--metadata", "--word-timestamps", "--output-json", str(output),
        ]
        if language != "auto":
            command.extend(["--language", language])
        if vocabulary:
            command.extend(["--custom-vocab", str(vocabulary_path), "--vocab-short-term-taper-pivot", "5",
                            "--vocab-spotter-min-sim", "0.30", "--vocab-spotter-min-sim-multi", "0.50"])
        _run(command)
        if not output.is_file():
            raise ASRError("FluidAudio finished without its requested JSON output")
        payload = json.loads(output.read_text(encoding="utf-8"))
        segments = parse_asr_payload(payload)
        # A successful no-speech report is evidence of a completed comparison,
        # distinct from a missing or malformed engine report.
        verified_empty = (isinstance(payload, dict) and payload.get('text') == ''
                          and payload.get('wordTimings') == [] and payload.get('audioFile') == str(audio)
                          and math.isfinite(_number(payload.get('durationSeconds'), float('nan')))
                          and _number(payload.get('durationSeconds')) > 0)
        if not segments and not verified_empty:
            raise ASRError("FluidAudio produced no readable transcript segments")
        return EngineResult(self.name, model, _tool_version(self.executable), segments, "word", verified_empty)


def _normalize_with_pyav(source: Path, destination: Path) -> None:
    import av

    with av.open(str(source)) as input_container, av.open(str(destination), mode="w") as output_container:
        output_stream = output_container.add_stream("pcm_s16le", rate=16000)
        output_stream.layout = "mono"
        resampler = av.AudioResampler(format="s16", layout="mono", rate=16000)
        for frame in input_container.decode(audio=0):
            for converted in resampler.resample(frame):
                for packet in output_stream.encode(converted):
                    output_container.mux(packet)
        for converted in resampler.resample(None):
            for packet in output_stream.encode(converted):
                output_container.mux(packet)
        for packet in output_stream.encode(None):
            output_container.mux(packet)


def _not_converted(error: Exception) -> ASRError:
    """What to say of a file that no converter reads. The technical detail goes to the logs of the attempt."""
    import av
    execution = _execution.get()
    if execution is not None:
        execution[0].mkdir(parents=True, exist_ok=True, mode=0o700)
        (execution[0] / f"{uuid.uuid4().hex}.pyav.log").write_text(f"{type(error).__name__}: {error}\n")
    if isinstance(error, OSError) and error.errno in {errno.ENOSPC, errno.EDQUOT}:
        return ASRError(f"DISK_FULL: {error}")
    damaged = isinstance(error, (av.error.InvalidDataError, av.error.EOFError))
    return ASRError(f"AUDIO_DAMAGED: {DAMAGED}" if damaged else f"AUDIO_NOT_CONVERTED: {explain('AUDIO_NOT_CONVERTED')[1]}")


def normalize_audio(source: Path, destination: Path, *, afconvert: str = "/usr/bin/afconvert") -> Path:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if source.suffix.casefold() == ".wav" and os.name != "nt" and audio_duration(source):
        shutil.copy2(source, destination)  # Not one in 32-bit float, or whose recorder stopped before it wrote its length.
        return destination
    if os.name == "nt" or is_linux():
        try:
            _normalize_with_pyav(source, destination)
        except Exception as error:
            raise _not_converted(error) from error
        if not destination.is_file():
            raise ASRError("Audio normalization did not create the expected WAV file")
        return destination
    try:
        _run([afconvert, "-f", "WAVE", "-d", "LEI16@16000", "-c", "1", str(source), str(destination)], timeout=1800)
    except ASRError as native_error:
        try:
            _normalize_with_pyav(source, destination)
        except Exception as fallback_error:
            raise _not_converted(fallback_error) from native_error
    if not destination.is_file():
        raise ASRError("Audio normalization did not create the expected WAV file")
    return destination


def extract_audio_clip(source: Path, destination: Path, *, start: float, duration: float) -> float:
    """Write an exact local WAV excerpt without relying on fragile container seeking."""
    if source.suffix.casefold() == ".wav":
        destination.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(source), "rb") as original:
            rate = original.getframerate()
            first = max(0, math.floor(start * rate))
            last = min(original.getnframes(), math.ceil((start+duration) * rate))
            if last <= first:
                raise ASRError("Selective ASR clip is empty")
            original.setpos(first)
            with wave.open(str(destination), "wb") as target:
                target.setparams(original.getparams())
                remaining = last-first
                while remaining:
                    count = min(remaining, 65536)
                    target.writeframesraw(original.readframes(count))
                    remaining -= count
        return first / rate
    # All selective passes operate on normalized PCM, including external callers.
    normalized = destination.with_name(destination.stem + "-normalized.wav")
    try:
        normalize_audio(source, normalized)
        return extract_audio_clip(normalized, destination, start=start, duration=duration)
    finally:
        normalized.unlink(missing_ok=True)


def _similarity(left: str, right: str) -> float:
    clean = lambda value: re.sub(r"[^a-z0-9 ]", "", value.casefold())
    return SequenceMatcher(None, clean(left), clean(right)).ratio()


def _overlap_text(segments: list[dict[str, Any]], start: float, end: float) -> str:
    return " ".join(
        str(item["text"])
        for item in segments
        if _number(item.get("end")) >= start - 0.2 and _number(item.get("start")) <= end + 0.2
    ).strip()


def merge_passes(primary: list[dict[str, Any]], secondary: list[dict[str, Any]], *, threshold: float) -> tuple[list[dict[str, Any]], list[tuple[float, float]]]:
    merged: list[dict[str, Any]] = []
    review_windows: list[tuple[float, float]] = []
    for index, segment in enumerate(primary, start=1):
        start, end = _number(segment.get("start")), _number(segment.get("end"))
        alternative = _overlap_text(secondary, start, end) if secondary else ""
        agreement = _similarity(str(segment["text"]), alternative) if alternative else float(segment.get("confidence", 0.0))
        needs_review = agreement < threshold
        if needs_review:
            review_windows.append((max(0.0, start - 2.0), end + 2.0))
        merged.append(
            {
                "id": f"T{index:03d}", "start_seconds": start, "end_seconds": end,
                "start": timestamp(start), "end": timestamp(end),
                "speaker": str(segment.get("speaker", "UNKNOWN")),
                "speaker_role": speaker_role(segment.get("speaker")),
                "speaker_role_source": "asr_label" if speaker_role(segment.get("speaker")) != "UNKNOWN" else "unverified",
                "text": str(segment["text"]),
                "alternative": alternative or None, "agreement": round(agreement, 4),
                "confidence": round(_number(segment.get("confidence"), 0.0), 4), "needs_review": needs_review,
                **({"confidence_source": segment["confidence_source"]} if segment.get("confidence_source") else {}),
                **({"words": segment["words"]} if segment.get("words") else {}),
            }
        )
    return merged, review_windows


def _centroid(vectors: list[list[float]]) -> list[float]:
    if not vectors:
        return []
    size = min(len(vector) for vector in vectors)
    result = [sum(float(vector[index]) for vector in vectors) / len(vectors) for index in range(size)]
    norm = math.sqrt(sum(value * value for value in result)) or 1.0
    return [value / norm for value in result]


def _embedding_rows(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    payload = json.loads(path.read_text(encoding="utf-8"))
    rows = payload if isinstance(payload, list) else payload.get("embeddings", [])
    return [item for item in rows if isinstance(item, dict) and isinstance(item.get("embedding256"), list)]


def _cosine(left: list[float], right: list[float]) -> float:
    return sum(a * b for a, b in zip(left, right)) if left and right else 0.0


def _parse_turns(payload: Any) -> list[dict[str, Any]]:
    rows = payload if isinstance(payload, list) else payload.get("segments", payload.get("turns", [])) if isinstance(payload, dict) else []
    return [
        {
            "start": _number(item.get("start", item.get("startTime", item.get("startTimeSeconds")))),
            "end": _number(item.get("end", item.get("endTime", item.get("endTimeSeconds")))),
            "speaker": str(item.get("role") or item.get("speaker") or item.get("speakerId") or "UNKNOWN"),
            "confidence": _number(item.get("confidence", item.get("score", 1.0)), 1.0),
        }
        for item in rows if isinstance(item, dict)
    ]


def _diarize_and_apply(workspace: Workspace, course_code: str, audio: Path, run_dir: Path, settings: dict[str, Any], transcript: list[dict[str, Any]]) -> dict[str, Any]:
    if settings.get("diarization_engine") == "sherpa-onnx":
        from .speaker_diarization import model_paths
        segmentation, embedding = model_paths(settings)
        output = run_dir / "diarization.json"
        command = [sys.executable, "-I", "-m", "mynotes.speaker_diarization",
                   "--audio", str(audio), "--segmentation", str(segmentation),
                   "--embedding", str(embedding), "--output", str(output)]
        if settings.get("professor_reference"):
            command.extend(["--reference", settings["professor_reference"]])
        _run(command)
        try:
            report = json.loads(output.read_text(encoding="utf-8"))
            return _apply_speaker_turns(report["segments"], report["professor"], transcript)
        except (OSError, ValueError, TypeError, KeyError) as error:
            raise ASRError("Sherpa did not produce a usable speaker report") from error
    if settings.get("diarization_engine") != "fluidaudio":
        return {"status": "disabled"}
    executable = settings.get("tools", {}).get("fluidaudio") or shutil.which("fluidaudio") or shutil.which("fluidaudiocli")
    if not executable:
        raise ASRError("FluidAudio diarization was requested but no executable is configured")
    diarization = run_dir / "diarization.json"
    embeddings = run_dir / "speaker_embeddings.json"
    _run([executable, "process", str(audio), "--mode", "offline", "--output", str(diarization), "--export-embeddings", str(embeddings)])
    turns = _parse_turns(json.loads(diarization.read_text(encoding="utf-8"))) if diarization.is_file() else []
    professor_label: str | None = None
    reference_path = Path(settings["professor_reference"]) if settings.get("professor_reference") else None
    if reference_path and not reference_path.is_file():
        raise ASRError(f"Configured professor reference is missing: {reference_path}")
    profile_path = workspace.state_dir / "speaker_profiles" / f"{course_code}.json"
    reference_hash = file_sha256(reference_path) if reference_path and reference_path.is_file() else None
    cached_profile = json.loads(profile_path.read_text(encoding="utf-8")) if profile_path.is_file() else None
    if reference_hash and (cached_profile is None or cached_profile.get("source_sha256") != reference_hash):
        enrollment_dir = workspace.state_dir / "speaker_profiles" / f"{course_code}-enrollment"
        enrollment_dir.mkdir(parents=True, exist_ok=True)
        reference_embeddings = enrollment_dir / "embeddings.json"
        _run([executable, "process", str(reference_path), "--mode", "offline", "--num-speakers", "1", "--output", str(enrollment_dir / "turns.json"), "--export-embeddings", str(reference_embeddings)], timeout=3600)
        center = _centroid([row["embedding256"] for row in _embedding_rows(reference_embeddings)])
        if not center:
            raise ASRError("Professor enrollment clip produced no usable embedding")
        atomic_json_write(profile_path, {"course_code": course_code, "source_sha256": reference_hash, "centroid": center})
    if profile_path.is_file() and (not reference_hash or json.loads(profile_path.read_text(encoding="utf-8")).get("source_sha256") == reference_hash):
        reference = json.loads(profile_path.read_text(encoding="utf-8")).get("centroid", [])
        clusters: dict[int, list[list[float]]] = {}
        for row in _embedding_rows(embeddings):
            cluster = int(row.get("cluster", -1))
            if cluster >= 0:
                clusters.setdefault(cluster, []).append(row["embedding256"])
        scores = {cluster: _cosine(reference, _centroid(vectors)) for cluster, vectors in clusters.items()}
        if scores:
            cluster, score = max(scores.items(), key=lambda item: item[1])
            if score >= 0.75:
                professor_label = f"S{cluster + 1}"
    return _apply_speaker_turns(turns, professor_label, transcript)


def _apply_speaker_turns(turns: list[dict], professor_label: str | None, transcript: list[dict]) -> dict:
    speakers: dict[str, str] = {}
    for segment in transcript:
        best = max(
            turns,
            key=lambda turn: max(0.0, min(segment["end_seconds"], turn["end"]) - max(segment["start_seconds"], turn["start"])),
            default=None,
        )
        overlap = (
            max(0.0, min(segment["end_seconds"], best["end"]) - max(segment["start_seconds"], best["start"]))
            if best else 0.0
        )
        confidence = best.get("confidence") if best and overlap > 0 else None
        if not best or overlap <= 0 or (confidence is not None and confidence < 0.5):
            segment["speaker"] = "UNKNOWN"
        elif professor_label and best["speaker"] == professor_label:
            segment["speaker"] = "Professor"
        elif best["speaker"] == "UNKNOWN":
            segment["speaker"] = "UNKNOWN"
        else:
            prefix = "Student" if professor_label else "Speaker"
            speakers.setdefault(best["speaker"], f"{prefix} {len(speakers) + 1}")
            segment["speaker"] = speakers[best["speaker"]]
        segment["speaker_role"] = speaker_role(segment["speaker"])
        segment["speaker_role_source"] = "diarization" if segment["speaker_role"] != "UNKNOWN" else "unverified"
        segment["speaker_role_confidence"] = round(confidence, 4) if confidence is not None else None
    return {"status": "completed", "professor_identified": professor_label is not None, "turns": len(turns)}


class WhisperCppEngine:
    """CPU inference with a local GGML model and the upstream CLI JSON report."""

    name = "whispercpp"
    timestamp_mode = "segment"
    decoder_prompt = "none"

    def __init__(self, executable: str, model_dir: Path) -> None:
        self.executable = executable
        self.model_dir = model_dir

    def transcribe(self, audio: Path, output_dir: Path, *, model: str, language: str,
                   vocabulary: list[str], prompt: str, clips: list[tuple[float, float]] | None = None) -> EngineResult:
        if clips:
            raise ASRError("Whisper.cpp selective clip replay is not available")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", model):
            raise ASRError("Invalid Whisper.cpp model name")
        weights = self.model_dir / f"ggml-{model}.bin"
        if not weights.is_file():
            raise ASRError(ENGINE_MISSING) from FileNotFoundError(str(weights))
        output_dir.mkdir(parents=True, exist_ok=True)
        prefix = output_dir / f"whisper-{uuid.uuid4().hex}"
        _run([self.executable, "--no-gpu", "--model", str(weights), "--file", str(audio),
              "--language", language.split("-")[0], "--output-json-full", "--output-file", str(prefix)])
        report = prefix.with_suffix(".json")
        try:
            data = json.loads(report.read_text(encoding="utf-8"))
            items = data["transcription"]
            if not isinstance(items, list):
                raise ValueError("Expected a transcription array")
            segments = []
            for item in items:
                start, end = item["offsets"]["from"], item["offsets"]["to"]
                text = item["text"]
                # One without length is a time to doubt, not a transcript to lose: the checks after this one see to it.
                if type(start) is not int or type(end) is not int or not 0 <= start <= end or not isinstance(text, str):
                    raise ValueError("Invalid segment")
                if not text.strip():
                    continue
                probabilities = [
                    token["p"] for token in item.get("tokens", [])
                    if isinstance(token.get("p"), (int, float)) and 0 <= token["p"] <= 1
                    and not token["text"].startswith(("[_", "<|"))
                ]
                segment = {"start": start / 1000, "end": end / 1000, "text": text}
                if probabilities:
                    segment["confidence"] = sum(probabilities) / len(probabilities)
                segments.append(segment)
            detected = data["result"]["language"]
            if not isinstance(detected, str):
                raise ValueError("Invalid detected language")
        except (OSError, ValueError, TypeError, KeyError, AttributeError) as error:
            raise ASRError("Whisper.cpp did not produce a valid transcription report") from error
        # The upstream decoder can emit a subtitle phrase beyond EOF after
        # near-digital silence. Reject only an emission wholly unsupported by
        # the remaining PCM samples. Keep the upstream JSON and the evidence.
        duration = audio_duration(audio)
        if segments and duration is not None and segments[-1]["end"] > duration + 0.5:
            last = segments[-1]
            with wave.open(str(audio), "rb") as samples:
                duration = samples.getnframes() / samples.getframerate()
                if (samples.getsampwidth() == 2 and samples.getnchannels() == 1
                        and 0 <= last["start"] < duration - 0.25 and last["end"] > duration + 0.5
                        and all(segment["end"] <= last["start"] for segment in segments[:-1])):
                    import array
                    samples.setpos(math.floor(last["start"] * samples.getframerate()))
                    tail = array.array("h", samples.readframes(samples.getnframes() - samples.tell()))
                    if sys.byteorder != "little":
                        tail.byteswap()
                    peak = max((abs(value) for value in tail), default=32768)
                    if peak <= 1:
                        atomic_json_write(prefix.with_suffix(".silence.json"), {
                            "rejected_segment": last, "audio_sha256": file_sha256(audio),
                            "audio_seconds": duration, "tail_peak_pcm16": peak,
                            "reason": "Out-of-range terminal emission over near-digital silence",
                        })
                        segments.pop()
            # A recording stopped in the middle of a sentence: the engine works
            # on windows of 30 seconds and can end the last words after the
            # audio. They were heard, and asking again gives the same times: they
            # end with the recording. The upstream JSON keeps what it said.
            if segments and segments[-1]["start"] < duration < segments[-1]["end"]:
                segments[-1]["end"] = duration
        version = "sha256:" + file_sha256(Path(self.executable))
        spoken = parse_asr_payload(segments)
        if not spoken:
            raise ASRError("Whisper.cpp produced no readable transcript segments")
        return EngineResult(self.name, model, version, spoken,
                            timestamp_mode=self.timestamp_mode, language=detected)

    def recognize(self, clips: list[Path], output_dir: Path, *, model: str) -> list[tuple[str | None, str]]:
        """(language, words) of each short clip."""
        heard = []
        for clip in clips:
            try:
                result = self.transcribe(clip, output_dir / clip.stem, model=model, language="auto", vocabulary=[], prompt="")
                heard.append((result.language, " ".join(segment["text"] for segment in result.segments)))
            except ASRError:  # No words in it.
                heard.append((None, ""))
        return heard


def default_engines(workspace: Workspace, settings: dict[str, Any]) -> dict[str, SpeechEngine]:
    from .onboarding import managed_tools, managed_tool
    managed = managed_tools()
    # A course keeps the places of the computer where it was made: after a restore on another one, those of this one count.
    tools = {key: value for key, value in settings.get("tools", {}).items()
             if not managed.get(key) or Path(value).expanduser().exists() or shutil.which(value)}
    data_root = Path(tools.get("model_cache") or managed.get("model_cache") or workspace.root / "local-models").expanduser()
    result: dict[str, SpeechEngine] = {}
    if "whispercpp" in (settings.get("primary_engine"), settings.get("secondary_engine"), settings.get("extra_pass_engine")):
        configured = tools.get("whispercpp") or managed_tool("whispercpp")
        model_dir = data_root / "whisper.cpp"
        if os.name == "nt" or is_linux():
            from .windows_speech import model_directory, whisper_executable
            executable = whisper_executable(configured)
            if not (tools.get("model_cache") or managed.get("model_cache") or model_dir.is_dir()):
                model_dir = model_directory()
        else:
            executable = shutil.which(configured or "whisper-cli")
        if executable:
            result["whispercpp"] = WhisperCppEngine(executable, model_dir)
    if os.name == "nt":
        return result
    argmax = tools.get("argmax") or managed_tool("argmax") or shutil.which("argmax-cli")
    if argmax:
        result["argmax"] = ArgmaxEngine(argmax, data_root / "whisperkit", data_root / "tokenizers")
    fluid = tools.get("fluidaudio") or managed_tool("fluidaudio") or shutil.which("fluidaudio") or shutil.which("fluidaudiocli")
    if fluid:
        result["fluidaudio"] = FluidAudioEngine(fluid)
    return result


def recording_profile(course, audio):
    """A saved Capture language override is local recording metadata."""
    from copy import deepcopy
    metadata = Path(str(audio) + ".capture.json")
    if metadata.is_file():
        try:
            language = json.loads(metadata.read_text()).get("event", {}).get("transcriptionLanguage")
        except (OSError, ValueError, AttributeError) as error:
            raise ASRError("Recording metadata needs review") from error
        if language is not None:
            if not isinstance(language, str) or not re.fullmatch(r"auto|[a-z]{2,3}(?:-[A-Za-z]{2,4})?", language):
                raise ASRError("Recording language needs review")
            course = deepcopy(course)
            course["transcription"]["language"] = language
    return course


def cache_identity(workspace, course, audio, *, engines=None, legacy_timing=False, legacy_policy=False, repair_policy_version=None):
    course = recording_profile(course, audio)
    settings = course["transcription"]
    audio_hash = file_sha256(audio)
    relevant = {
        key: settings.get(key)
        for key in (
            "language", "vocabulary", "accent", "primary_engine", "primary_model",
            "secondary_engine", "secondary_model", "extra_pass_engine", "extra_pass_model",
            "agreement_threshold", "diarization_engine", "professor_reference",
        )
    }
    if not legacy_policy:
        from .asr_recovery import PARSER_VERSION, POLICY_VERSION
        relevant.update(verification_mode=settings.get('verification_mode', 'selective'),
                        recovery_engine=settings.get('recovery_engine', 'fluidaudio'),
                        recovery_model=settings.get('recovery_model', 'v2'), parser_version=PARSER_VERSION, repair_policy_version=repair_policy_version or POLICY_VERSION,
                        logprob_threshold=settings.get('logprob_threshold', -1.0),
                        compression_ratio_threshold=settings.get('compression_ratio_threshold', 2.4))
    registry = engines if engines is not None else default_engines(workspace, settings)
    identities = {}
    for name, engine in registry.items():
        executable = getattr(engine, "executable", None)
        path = Path(executable) if executable else None
        identities[name] = {"implementation": f"{type(engine).__module__}.{type(engine).__qualname__}",
                            "executable": str(path) if path else None,
                            "executable_sha256": file_sha256(path) if path and path.is_file() else None,
                            "model_directory": str(getattr(engine, "model_dir", "")),
                            "tokenizer_directory": str(getattr(engine, "tokenizer_dir", ""))}
    for name, engine in registry.items():
        root = getattr(engine, "model_dir", None)
        if root and Path(root).is_dir():
            identities[name]["model_files"] = [
                (str(path.relative_to(root)), path.stat().st_size, path.stat().st_mtime_ns)
                for path in sorted(Path(root).rglob("*")) if path.is_file() and ".cache" not in path.parts
            ]
    if not legacy_timing:
        for name, engine in registry.items():
            if getattr(engine, "timestamp_mode", None):
                identities[name]["timestamp_mode"] = engine.timestamp_mode
            if not legacy_policy and hasattr(engine, 'decoder_prompt'):
                identities[name]['decoder_prompt'] = engine.decoder_prompt
    relevant["cache_schema"] = 2
    relevant["engine_identity"] = identities
    relevant["configured_tools"] = settings.get("tools", {})
    if settings.get("diarization_engine") == "sherpa-onnx":
        from .speaker_diarization import identity
        relevant["diarization_identity"] = identity(settings)
    reference = Path(settings["professor_reference"]) if settings.get("professor_reference") else None
    relevant["professor_reference_sha256"] = file_sha256(reference) if reference and reference.is_file() else None
    settings_hash = hashlib.sha256(json.dumps(relevant, sort_keys=True).encode()).hexdigest()
    cache_key = hashlib.sha256(f"{audio_hash}:{settings_hash}".encode()).hexdigest()
    return audio_hash, settings_hash, cache_key, registry


def _transcribe_audio_locked(
    workspace: Workspace,
    lecture_id: str,
    course: dict[str, Any],
    audio: Path,
    *,
    engines: dict[str, SpeechEngine] | None = None,
    update=None,
    attempt_dir: Path | None = None,
    force: bool = False,
    recover_from: dict | None = None,
) -> dict[str, Any]:
    """Transcribe with configured passes and reuse an exact cache match."""
    update = update or (lambda *args, **kwargs: None)
    settings = course["transcription"]
    run_dir = workspace.runs_dir / lecture_id / "asr"
    run_dir.mkdir(parents=True, exist_ok=True)
    audio_hash, settings_hash, cache_key, registry = cache_identity(workspace, course, audio, engines=engines)
    for key in ("primary_engine",):
        if settings.get(key) and settings[key] not in registry:
            raise ASRError(ENGINE_MISSING) from LookupError(settings[key])
    manifest_path = run_dir / "transcript.json"
    if manifest_path.is_file() and not force and not recover_from:
        try:
            cached = json.loads(manifest_path.read_text(encoding="utf-8"))
            issues = validate_transcript(cached, cached.get("audio_duration_seconds"))
            if not wav_intact(cached) or cached.get("segments_sha256") != segments_digest(cached.get("segments")):
                issues.append({"reason": "Cache integrity mismatch"})
            compatible = cached.get("cache_key") == cache_key
            if not compatible and not issues and cached.get('status') == 'COMPLETED' and cached.get('repair_policy_version') == 2:
                compatible = cached.get('cache_key') == cache_identity(workspace, course, audio,
                    engines=registry, repair_policy_version=2)[2]
            # Preserve already validated legacy transcripts. Only fresh passes
            # change timing policy; a new explicit retry never consumes old passes.
            if not compatible and not issues and cached.get('status') == 'COMPLETED' and not cached.get('repair_policy_version'):
                from copy import deepcopy
                candidates = [(course, registry)]
                # Adding a repair tool cannot invalidate an already validated
                # final transcript from a single-primary legacy configuration.
                if not settings.get('secondary_engine') and not settings.get('extra_pass_engine'):
                    previous = deepcopy(course)
                    previous['transcription']['tools'].pop('fluidaudio', None)
                    candidates.append((previous, {k: v for k, v in registry.items() if k != 'fluidaudio'}))
                compatible = any(cached.get('cache_key') == cache_identity(workspace, previous, audio,
                    engines=old_registry, legacy_policy=True, legacy_timing=timing)[2]
                    for previous, old_registry in candidates for timing in (False, True))
            # The student corrected the language of the course, as proposed: this text is already in that one.
            check = cached.get("language_check") or {}
            if not compatible and not issues and check.get("used") == cached.get("language") == settings["language"].split("-")[0]:
                before = {**course, "transcription": {**settings, "language": check["configured"]}}
                compatible = cached.get("cache_key") == cache_identity(workspace, before, audio, engines=registry)[2]
            if compatible and not issues and cached.get("status") == "COMPLETED":
                cached["cache_reused"] = True
                update("completed", status="COMPLETED", cache_reused=True, transcript_json=str(manifest_path))
                return cached
        except (OSError, ValueError, TypeError, KeyError):
            cached = None
        # Retain cache and diagnosis; replacement happens only after a valid attempt.
        if cached is None or issues:
            quarantine = run_dir / "cache-review"
            quarantine.mkdir(exist_ok=True, mode=0o700)
            shutil.copy2(manifest_path, quarantine / f"{uuid.uuid4().hex}.json")
    if force:
        # A fresh attempt never consumes previous engine pass caches.
        pass_root = (attempt_dir or run_dir / 'attempts' / uuid.uuid4().hex) / 'fresh-pass-cache'
    else:
        pass_root = manifest_path.parent / 'pass-cache' / cache_key
    run_dir = attempt_dir or run_dir / "attempts" / uuid.uuid4().hex
    run_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    snapshot = run_dir / ("original" + audio.suffix.lower())
    shutil.copy2(audio, snapshot)
    if file_sha256(snapshot) != audio_hash or file_sha256(audio) != audio_hash:
        raise ASRError("SOURCE_CHANGED: L’audio è cambiato mentre lo copiavo: aspetta che finisca di essere salvato, poi riprova.")
    normalized_audio = run_dir / "input.wav"
    update("normalizing")
    recovered_primary = None
    if recover_from:
        from .asr_recovery import reuse_attested_audio
        try:
            reuse_attested_audio(recover_from, audio_hash, normalized_audio)
        except (ASRError, OSError, ValueError) as error:
            atomic_json_write(run_dir / "recovery-fallback.json", {"reason": str(error), "from": recover_from, "fallback": "fresh_local_once"})
            update("normalizing", recovery_notice="Il risultato precedente non è riutilizzabile; trascrivo nuovamente l’audio.")
            recover_from = None
            force = True
            pass_root = run_dir / "fresh-pass-cache"
    if not normalized_audio.is_file():
        normalize_audio(snapshot, normalized_audio, afconvert=settings.get("tools", {}).get("afconvert", "/usr/bin/afconvert"))
    duration = audio_duration(normalized_audio)
    if duration is None and engines is None:
        raise ASRError("INVALID_AUDIO: Questo file non contiene un audio che si può ascoltare: controlla di aver scelto quello giusto.")
    update("engine_started", audio_duration_seconds=duration)

    primary_name = settings["primary_engine"]
    if primary_name not in registry:
        raise ASRError(ENGINE_MISSING) from LookupError(primary_name)
    prompt = f"Spoken with {settings['accent']} accent" if settings.get("accent") else ""
    selective = primary_name in {'argmax', 'whispercpp'} and settings.get('verification_mode', 'selective') == 'selective'
    passes: list[EngineResult] = []
    update("primary_pass")
    if recover_from:
        from .asr_recovery import load_recovery
        try:
            recovered_primary = load_recovery(recover_from, audio_hash, normalized_audio)
        except (ASRError, OSError, ValueError) as error:
            atomic_json_write(run_dir / "recovery-fallback.json", {"reason": str(error), "from": recover_from, "fallback": "fresh_local_once"})
            update("primary_pass", recovery_notice="Il risultato precedente non è riutilizzabile; trascrivo nuovamente l’audio.")
            recover_from = None
            force = True
            pass_root = run_dir / "fresh-pass-cache"
    from . import spoken_language
    if recovered_primary is not None:
        language_check = spoken_language.listened(recover_from["directory"])
        if language_check:
            atomic_json_write(run_dir / spoken_language.LISTENED, language_check)
    else:
        language_check = spoken_language.listen(registry[primary_name], normalized_audio, run_dir,
            model=settings["primary_model"], configured=settings["language"], duration=duration)
    if language_check and language_check["used"] != settings["language"]:
        # The key stays that of what the student asked for: only the passes kept for a retry are apart.
        settings = {**settings, "language": language_check["used"]}
        pass_root = pass_root / settings["language"]
    if recovered_primary is not None:
        primary = recovered_primary
        atomic_json_write(run_dir/'primary-result.json', {'engine': primary.engine, 'model': primary.model,
            'version': primary.version, 'timestamp_mode': primary.timestamp_mode, 'language': primary.language, 'segments': primary.segments,
            'segments_sha256': segments_digest(primary.segments), 'recovered_from': recover_from})
    else:
        primary = _engine_pass(registry[primary_name], pass_root / "primary.json", duration,
            normalized_audio, run_dir / "primary", model=settings["primary_model"], language=settings["language"],
            vocabulary=settings["vocabulary"], prompt=prompt, validate_result=False)
    atomic_json_write(run_dir/'primary-binding.json', {'audio_sha256': audio_hash,
        'normalized_audio_sha256': file_sha256(normalized_audio), 'primary_sha256': file_sha256(run_dir/'primary-result.json'),
        'settings_hash': settings_hash, 'engine': primary.engine, 'model': primary.model, 'parser_version': 3,
        'engine_reports': {str(p.relative_to(run_dir)): file_sha256(p) for p in (run_dir/'primary').glob('*.json')}})
    repair_report = None
    if selective:
        from .asr_recovery import doubts_summary, repair, PARSER_VERSION, POLICY_VERSION
        recovery_name = settings.get('recovery_engine', 'fluidaudio')
        primary, repair_report = repair(primary, audio=normalized_audio, duration=duration,
            engine=registry.get(recovery_name), settings={**settings, 'language':primary.language if settings['language'] == 'auto' and primary.language else settings['language'], '_force_fresh': force}, directory=run_dir, update=update)
    else:
        validate_engine_result(primary, run_dir / "primary-result.json", duration)
    passes.append(primary)
    secondary_segments: list[dict[str, Any]] = []
    if settings.get("secondary_engine") and not selective:
        name = settings["secondary_engine"]
        if name not in registry:
            raise ASRError(ENGINE_MISSING) from LookupError(name)
        update("secondary_pass")
        secondary = _engine_pass(registry[name], pass_root / "secondary.json", duration,
            normalized_audio, run_dir / "secondary", model=settings["secondary_model"], language=settings["language"],
            vocabulary=settings["vocabulary"], prompt=prompt,
        )
        validate_engine_result(secondary, run_dir / "secondary-result.json", duration)
        passes.append(secondary)
        secondary_segments = secondary.segments
    merged, review_windows = merge_passes(primary.segments, secondary_segments, threshold=settings["agreement_threshold"])
    if selective:
        for source, segment in zip(primary.segments, merged):
            segment.update(needs_review=bool(source.get('uncertainty_codes')), agreement=None, agreement_source='selective_check' if source.get('recovery_window') else 'not_independently_measured')
            for key in ('source_engine', 'recovery_window', 'avg_logprob', 'compression_ratio', 'no_speech_prob', 'uncertainty_codes', 'asr_alternative', 'checked_by'):
                if key in source: segment[key] = source[key]
        review_windows = []
    if settings.get("extra_pass_engine") and review_windows and not selective:
        name = settings["extra_pass_engine"]
        if name not in registry:
            raise ASRError(ENGINE_MISSING) from LookupError(name)
        update("extra_pass")
        extra = _engine_pass(registry[name], pass_root / "extra.json", duration,
            normalized_audio, run_dir / "extra", model=settings["extra_pass_model"], language=settings["language"],
            vocabulary=settings["vocabulary"], prompt=prompt, clips=review_windows,
        )
        validate_engine_result(extra, run_dir / "extra-result.json", duration, ordered=False)
        passes.append(extra)
        for segment in merged:
            if segment["needs_review"]:
                alternative = _overlap_text(extra.segments, segment["start_seconds"], segment["end_seconds"])
                if alternative:
                    segment["extra_alternative"] = alternative
    try:
        diarization = _diarize_and_apply(workspace, course["code"], normalized_audio, run_dir, settings, merged)
    except ASRError as error:  # Who speaks is an extra: the text is there, and nobody waits another hour for it.
        diarization = {"status": "failed", "reason": str(error)[-400:]}
    manifest = {
        "schema_version": 2, "status": "COMPLETED", "audio_duration_seconds": duration, "attempt_id": run_dir.name, "lecture_id": lecture_id, "audio_path": str(audio), "audio_sha256": audio_hash,
        "normalized_audio_path": str(normalized_audio), "normalized_audio_sha256": file_sha256(normalized_audio),
        "settings_hash": settings_hash, "cache_key": cache_key, "cache_reused": False,
        "language": settings["language"], **({"language_check": language_check} if language_check else {}), "accent_hint": settings.get("accent", ""),
        "timestamp_mode": primary.timestamp_mode or ("word" if any(x.get("words") for x in primary.segments) else "segment"),
        "passes": [{"engine": item.engine, "model": item.model, "version": item.version, **({"timestamp_mode": item.timestamp_mode} if item.timestamp_mode else {})} for item in passes],
        "diarization": diarization, "segments": merged,
    }
    if selective:
        manifest.update(parser_version=PARSER_VERSION, repair_policy_version=POLICY_VERSION, timestamp_quality='indicative',
                        verification_mode='selective', repair=repair_report,
                        completion_policy='checked_with_warnings', human_verified=False,
                        quality_warnings=(repair_report or {}).get('warnings', []),
                        quality_summary=doubts_summary(repair_report),
                        primary_decoder_prompt='recovered_legacy_report' if recover_from else 'none',
                        recovered_from= recover_from)
        for receipt in (repair_report or {}).get('attempted_clips', []):
            manifest['passes'].append({k: receipt[k] for k in ('engine', 'model', 'version', 'window', 'clip', 'core', 'audio_sha256')})
    update("validating")
    issues = validate_transcript(manifest, duration)
    if file_sha256(audio) != audio_hash:
        raise ASRError("INPUT_CHANGED: L’audio è cambiato mentre lo trascrivevo: riprova. La trascrizione di prima è intatta.")
    if issues:
        manifest["status"] = "NEEDS_REVIEW"
        manifest["issues"] = issues
        atomic_json_write(run_dir / "transcript-review.json", manifest)
        raise ASRReviewError("NEEDS_REVIEW: invalid transcript timestamps", issues, run_dir / "transcript-review.json")
    manifest["segments_sha256"] = segments_digest(manifest["segments"])
    atomic_json_write(run_dir / "transcript.json", manifest)
    atomic_json_write(manifest_path, manifest)
    text_path = manifest_path.with_suffix(".txt")
    write_transcript_text(text_path, manifest)
    update("completed", status="COMPLETED", transcript_json=str(manifest_path), transcript_text=str(text_path), cache_reused=False)
    return manifest


class ASRReviewError(ASRError):
    in_plain_words = "Questa trascrizione ha passaggi che non tornano e non è stata pubblicata. L’audio è al sicuro: trascrivilo di nuovo."

    def __init__(self, message, issues, path):
        super().__init__(message)
        self.issues, self.path = issues, path


def save_primary_text(workspace, lecture_id, course, audio, attempt, error, *, engines=None):
    """A bound primary result is a finished text even if later checks fail."""
    from .spoken_language import listened
    try:
        binding = json.loads((attempt / 'primary-binding.json').read_text())
        raw = json.loads((attempt / 'primary-result.json').read_text())
        digest = file_sha256(audio)
        normalized = attempt / 'input.wav'
        if (digest != binding['audio_sha256'] or file_sha256(attempt / 'primary-result.json') != binding['primary_sha256']
                or file_sha256(normalized) != binding['normalized_audio_sha256']):
            return None
        rows = raw.get('segments')
        if not isinstance(rows, list) or not rows or any(not isinstance(x.get('text'), str) or not x['text'].strip() for x in rows):
            return None
        duration = audio_duration(normalized)
        segments, previous, untimed = [], -1.0, False
        for number, row in enumerate(rows, 1):
            segment = {'id': f'T{number:03d}', 'text': row['text'], 'speaker': 'UNKNOWN',
                       'start_seconds': row.get('start'), 'end_seconds': row.get('end')}
            check = {'segments': [segment]}
            bad = validate_transcript(check, duration)
            if bad or segment['start_seconds'] < previous:
                segment.update(start_seconds=None, end_seconds=None, start=None, end=None, timestamp_unavailable=True)
                untimed = True
            else:
                previous = segment['start_seconds']
            segments.append(segment)
        _, signature, key, _ = cache_identity(workspace, course, audio, engines=engines)
        if signature != binding['settings_hash']:
            return None
        manifest = {'schema_version': 3, 'status': 'COMPLETED', 'lecture_id': lecture_id,
                    'attempt_id': attempt.name, 'audio_path': str(audio), 'audio_sha256': digest,
                    'audio_duration_seconds': duration, 'normalized_audio_path': str(normalized),
                    'normalized_audio_sha256': binding['normalized_audio_sha256'],
                    'settings_hash': signature, 'cache_key': key, 'cache_reused': False,
                    'language': raw.get('language') or course['transcription']['language'], **({'language_check': check} if (check := listened(attempt)) else {}),
                    'timestamp_quality': 'mixed' if untimed else 'indicative',
                    'completion_policy': 'text_saved', 'human_verified': False,
                    'quality_warnings': [{'code': 'POSTPROCESSING_INCOMPLETE', 'message': 'La trascrizione è salvata, ma il controllo dei passaggi dubbi non è finito: rileggili prima di usarla.', 'detail': str(error)}],
                    'quality_summary': 'Trascrizione salvata. Il controllo successivo non è stato completato.' + (' Alcuni passaggi non hanno timestamp attendibili.' if untimed else ''),
                    'passes': [{k:raw.get(k) for k in ('engine','model','version')}], 'segments': segments}
        manifest['segments_sha256'] = segments_digest(segments)
        if validate_transcript(manifest, duration):
            return None
        atomic_json_write(attempt / 'transcript.json', manifest)
        destination = workspace.runs_dir / lecture_id / 'asr/transcript.json'
        atomic_json_write(destination, manifest)
        write_transcript_text(destination.with_suffix('.txt'), manifest)
        return manifest
    except (OSError, ValueError, TypeError, KeyError):
        return None


def audio_duration(path: Path) -> float | None:
    try:
        with wave.open(str(path), "rb") as handle:
            return handle.getnframes() / handle.getframerate()
    except (OSError, wave.Error, EOFError, ZeroDivisionError):
        return None


def validate_transcript(payload: Any, duration: float | None = None) -> list[dict[str, Any]]:
    if not isinstance(payload, dict) or not isinstance(payload.get("segments"), list) or not payload["segments"]:
        return [{"reason": "Transcript must have nonempty segments"}]
    issues = []
    if duration is not None and (not isinstance(duration, (float, int)) or not math.isfinite(duration) or duration <= 0):
        return [{"reason": "Invalid audio duration"}]
    previous = -1.0
    for index, segment in enumerate(payload["segments"]):
        code, detail = "INVALID_SEGMENT", {}
        try:
            if segment.get('timestamp_unavailable') and payload.get('timestamp_quality') in {'unavailable', 'mixed'}:
                if not isinstance(segment.get('text'), str) or not segment['text'].strip():
                    raise ValueError('Segment text must not be empty')
                if segment.get('start_seconds') is not None or segment.get('end_seconds') is not None:
                    raise ValueError('Unavailable timing must not contain fabricated timestamps')
                continue
            start, end = float(segment["start_seconds"]), float(segment["end_seconds"])
            detail = {"start_seconds": start, "end_seconds": end}
            if not math.isfinite(start) or not math.isfinite(end):
                code = "NON_FINITE_TIMESTAMP"
                raise ValueError("Segment timestamps must be finite")
            if start < -0.5 or end <= start:
                code = "INVALID_SEGMENT_INTERVAL"
                raise ValueError("Segment must have a nonnegative start and positive duration")
            if start < previous:
                code = "SEGMENTS_OUT_OF_ORDER"
                detail["previous_start_seconds"] = previous
                raise ValueError("Segment starts before the preceding segment")
            if duration is not None and end > duration + 0.5:
                code = "TIMESTAMP_BEYOND_AUDIO"
                detail["audio_duration_seconds"] = duration
                raise ValueError("Segment ends beyond the audio duration")
            if not isinstance(segment["text"], str) or not segment["text"].strip():
                code = "EMPTY_TRANSCRIPT_TEXT"
                raise ValueError("Segment text must not be empty")
            clamped_start = max(0.0, min(start, duration)) if duration is not None else max(0.0, start)
            clamped_end = min(end, duration) if duration is not None else end
            if clamped_end <= clamped_start:
                code = "EMPTY_INTERVAL_AFTER_ROUNDING"
                raise ValueError("Segment has no positive interval inside the audio")
            previous = start
            words = segment.get("words", [])
            if not isinstance(words, list):
                raise ValueError("Words must be a list")
            for word_index, word in enumerate(words):
                ws, we = float(word["start"]), float(word["end"])
                if not math.isfinite(ws) or not math.isfinite(we) or ws < start - 0.5 or we < ws or we > end + 0.5:
                    code = "WORD_OUTSIDE_SEGMENT"
                    detail.update(word=word_index + 1, word_start=ws, word_end=we)
                    raise ValueError("Word timestamps fall outside their segment or are reversed")
            segment["start_seconds"] = max(0.0, min(start, duration)) if duration is not None else max(0.0, start)
            segment["end_seconds"] = min(end, duration) if duration is not None else end
            segment["start"], segment["end"] = timestamp(segment["start_seconds"]), timestamp(segment["end_seconds"])
        except (KeyError, TypeError, ValueError, OverflowError) as error:
            issues.append({"segment": index + 1, "code": code, "reason": str(error), **detail})
    return issues


def validate_engine_result(result: EngineResult, path: Path, duration: float | None, *, ordered=True) -> None:
    raw = {"engine": result.engine, "model": result.model, "segments": result.segments,
           **({"timestamp_mode": result.timestamp_mode} if result.timestamp_mode else {})}
    atomic_json_write(path, raw)
    normalized = [{**segment, "start_seconds": segment.get("start"), "end_seconds": segment.get("end")} for segment in result.segments]
    if not ordered:
        normalized.sort(key=lambda segment: segment["start_seconds"])
    issues = validate_transcript({"segments": normalized}, duration)
    if issues:
        raise ASRReviewError("NEEDS_REVIEW: engine output has invalid timestamps: " + "; ".join(f"segment {x.get('segment', '?')}: {x['reason']}" for x in issues[:3]), issues, path)
    for raw_segment, checked in zip(result.segments, normalized):
        if ordered:
            raw_segment["start"], raw_segment["end"] = checked["start_seconds"], checked["end_seconds"]


def write_transcript_text(path: Path, manifest: dict) -> None:
    from tempfile import NamedTemporaryFile
    with NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as handle:
        if manifest.get('timestamp_quality') == 'indicative':
            handle.write('Timestamp indicativi. Trascrizione automatica.\n')
        if (manifest.get('language_check') or {}).get('message'):
            handle.write(manifest['language_check']['message'] + '\n')
        if manifest.get('quality_summary'):
            handle.write(manifest['quality_summary'] + '\nI passaggi incerti sono indicati con [passaggio incerto].\n')
        for segment in manifest["segments"]:
            marker = ' [passaggio incerto]' if segment.get('uncertainty_codes') else ''
            timing = '' if segment.get('timestamp_unavailable') else f"[{segment['start']}–{segment['end']}] "
            handle.write(f"{timing}{segment.get('speaker', 'UNKNOWN')}{marker}: {segment['text']}\n")
        temporary = handle.name
    replace_file(temporary, path)


@contextmanager
def asr_workspace_lock(workspace: Workspace):
    from .asr_slots import admission
    with admission(workspace):
        yield


def wav_intact(manifest) -> bool:
    """The WAV of a finished transcription is made again from the recording, so it is not kept: only one that is there, and
    is another, says that something is wrong."""
    path = Path(manifest.get("normalized_audio_path") or "")
    return not path.is_file() or file_sha256(path) == manifest.get("normalized_audio_sha256")


def spare_audio(directory: Path, audio: Path, *, finished: bool) -> list[Path]:
    """The copies of the recording in the attempts of this lesson, 115 MB of WAV for an hour, that can be made again from
    `audio`: only while that is there, on this computer and identical to them.

    `finished`: the text is complete and verified, no attempt has anything left to recover. Otherwise only the attempts that
    were stopped before any text are looked at."""
    from .recording_library import local_audio
    spare, digest = [], None
    if not local_audio(audio) or audio.resolve().is_relative_to(directory.resolve()):
        return []  # A lesson may point to one of the copies: then it is the only recording left.
    for attempt in sorted((directory / "attempts").glob("*")):
        if not re.fullmatch(r"[a-f0-9]{32}", attempt.name) or not finished and (
                (attempt / "primary-result.json").exists() or (attempt / "transcript.json").exists()):
            continue
        try:
            copies = list(attempt.glob("original*"))
            if not copies:
                continue  # Nothing says which recording a WAV that is alone was made from.
            digest = digest or file_sha256(audio)
            # A copy of another recording may be the only one left: then its WAV stays too.
            if all(copy.stat().st_size == audio.stat().st_size and file_sha256(copy) == digest for copy in copies):
                spare += [path for path in attempt.rglob("*.wav") if path not in copies] + copies  # The proof goes last.
        except OSError:
            continue
    return spare


def drop_files(paths) -> int:
    freed = 0
    for path in paths:
        try:
            size = path.stat().st_size
            path.unlink()
            freed += size
        except OSError:
            continue  # Only untidy: never a reason to stop.
    return freed


def transcribe_audio(workspace, lecture_id, course, audio, *, engines=None, progress=False, _lecture_locked=False, recording_id=None, force=False, recover_from=None, queue_context=None):
    from contextlib import nullcontext
    from .workflow import _generation_lock, WorkflowError, parse_lecture_id
    course = recording_profile(course, audio)
    if recording_id is None:
        lecture_id = lecture_id.upper()
        parse_lecture_id(lecture_id)
    else:
        if not re.fullmatch(r"[a-f0-9]{32}", recording_id):
            raise ASRError("Invalid standalone recording ID")
        lecture_id = "_recordings/" + recording_id
    try:
        from .execution import prevent_idle_sleep
        from .transcription_queue import present
        with (nullcontext() if _lecture_locked else _generation_lock(workspace, lecture_id)), asr_workspace_lock(workspace), present(workspace), prevent_idle_sleep():
            directory = workspace.runs_dir / lecture_id / "asr"
            drop_files(spare_audio(directory, Path(audio), finished=False))
            attempt_id = uuid.uuid4().hex
            attempt_dir = directory / "attempts" / attempt_id
            attempt_dir.mkdir(parents=True, mode=0o700)
            from .asr_progress import AttemptProgress, continuous_time
            state = {"schema_version": 2, "lecture_id": lecture_id, "attempt_id": attempt_id, "pid": os.getpid(),
                     "started_at": time.time(), "started_clock": continuous_time(), "status": "RUNNING", **(queue_context or {})}
            update = AttemptProgress(workspace, directory, attempt_dir, state, progress=progress).start()
            token = _execution.set((attempt_dir / "logs", update))
            previous_handler = None
            if threading.current_thread() is threading.main_thread():
                previous_handler = signal.getsignal(signal.SIGTERM)
                def interrupted(signum, frame):
                    raise SystemExit("Transcription interrupted by SIGTERM")
                signal.signal(signal.SIGTERM, interrupted)
            try:
                try:
                    result = _transcribe_audio_locked(workspace, lecture_id, course, Path(audio), engines=engines, update=update, attempt_dir=attempt_dir, force=force, recover_from=recover_from)
                except (ASRError, OSError, ValueError) as error:
                    result = save_primary_text(workspace, lecture_id, course, Path(audio), attempt_dir, error, engines=engines)
                    if result is None:
                        raise
                if result.get("cache_reused"):
                    text_path = directory / "transcript.txt"
                    write_transcript_text(text_path, result)
                    if state.get("phase") != "completed":
                        update("completed", status="COMPLETED", transcript_text=str(text_path))
                from .recording_library import finish_audio
                update("finalizing", engine_running=False)
                result.update(finish_audio(workspace, audio, directory / 'transcript.json'))
                update.finish("COMPLETED", archive_status=result.get('archive_status'))
            except BaseException as error:
                status = "NEEDS_REVIEW" if isinstance(error, ASRReviewError) else "INTERRUPTED" if isinstance(error, (KeyboardInterrupt, SystemExit)) else "FAILED"
                update.finish(status, error=str(error), **({"issues": error.issues, "review_path": str(error.path)} if isinstance(error, ASRReviewError) else {}))
                drop_files(spare_audio(directory, Path(audio), finished=False))
                raise
            finally:
                if previous_handler is not None:
                    signal.signal(signal.SIGTERM, previous_handler)
                _execution.reset(token)
            # Out of the `try`: whoever stops it here has a finished transcription all the same.
            if result.get('completion_policy') != 'text_saved':  # That one stopped at a check: its audio stays with the report.
                drop_files(spare_audio(directory, Path(result.get('current_audio_path') or audio), finished=True))
            return result
    except WorkflowError as error:
        raise ASRBusyError(f"BUSY: {error}", transcription_status_read(workspace, lecture_id)) from error



def segments_digest(segments) -> str:
    return hashlib.sha256(json.dumps(segments, sort_keys=True, ensure_ascii=False).encode()).hexdigest()



def _engine_pass(engine, cache_path, duration, audio, output_dir, *, model, language, vocabulary, prompt, clips=None, validate_result=True):
    """Reuse only an explicitly verified pass bound to the complete request key."""
    try:
        saved = json.loads(cache_path.read_text())
        if saved.get("segments_sha256") != segments_digest(saved.get("segments")) or saved.get("model") != model or saved.get("engine") != engine.name or saved.get("timestamp_mode") != getattr(engine, "timestamp_mode", None) or saved.get("clips") != (list(map(list, clips)) if clips else None):
            raise ValueError("Pass cache mismatch")
        result = EngineResult(saved["engine"], saved["model"], saved["version"], saved["segments"], saved.get("timestamp_mode"), language=saved.get("language"))
        # Implicit retry may reuse valid work only. Invalid raw reports are
        # consumed exclusively by the explicitly attested recovery action.
        validate_engine_result(result, output_dir.parent / f"{output_dir.name}-result.json", duration, ordered=not bool(clips))
        if not validate_result:
            atomic_json_write(output_dir.parent/f'{output_dir.name}-result.json', saved)
        return result
    except (OSError, ValueError, TypeError, KeyError, ASRReviewError):
        pass
    result = engine.transcribe(audio, output_dir, model=model, language=language, vocabulary=vocabulary, prompt=prompt, clips=clips)
    if validate_result:
        validate_engine_result(result, output_dir.parent / f"{output_dir.name}-result.json", duration, ordered=not bool(clips))
    else:
        atomic_json_write(output_dir.parent/f'{output_dir.name}-result.json', {'engine': result.engine, 'model': result.model,
            'version': result.version, 'segments': result.segments, 'timestamp_mode': result.timestamp_mode, 'language': result.language, 'segments_sha256': segments_digest(result.segments)})
    atomic_json_write(cache_path, {"engine": result.engine, "model": result.model, "version": result.version,
        "segments": result.segments, "segments_sha256": segments_digest(result.segments), "language": result.language,
        **({"timestamp_mode": result.timestamp_mode} if result.timestamp_mode else {}),
        "clips": list(map(list, clips)) if clips else None})
    return result



def transcription_status_read(workspace, lecture_id):
    if lecture_id.startswith("_recordings/"):
        path = workspace.runs_dir / lecture_id / "asr/status.json"
        try:
            return json.loads(path.read_text())
        except (OSError, ValueError):
            return {"status": "NOT_STARTED"}
    from .transcription import transcription_status
    return transcription_status(workspace, lecture_id)
