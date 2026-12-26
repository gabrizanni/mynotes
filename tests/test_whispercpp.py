"""Whisper.cpp adapter contract with a representative upstream JSON report."""
from pathlib import Path
import json
import wave

import pytest

from mynotes.asr import ASRError, WhisperCppEngine, transcribe_audio
from mynotes.configuration import course_template
from mynotes.workspace import Workspace


@pytest.mark.parametrize("peak", [1, 2])
def test_whispercpp_rejects_out_of_range_tail_only_with_pcm_silence_evidence(tmp_path, monkeypatch, peak):
    import struct
    exe = tmp_path / "whisper-cli.exe"
    exe.write_bytes(b"fixture")
    (tmp_path / "ggml-large-v3-turbo.bin").touch()
    audio = tmp_path / "audio.wav"
    with wave.open(str(audio), "wb") as sample:
        sample.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        sample.writeframes(struct.pack("<h", 1000) * 16000 + struct.pack("<h", peak) * 32000)

    def run(argv):
        Path(argv[argv.index("--output-file") + 1]).with_suffix(".json").write_text(json.dumps({
            "result": {"language": "it"}, "transcription": [
                {"text": "Parlato.", "offsets": {"from": 0, "to": 1000}},
                {"text": "Frase estranea.", "offsets": {"from": 1500, "to": 31000}},
            ],
        }))

    monkeypatch.setattr("mynotes.asr._run", run)
    output = tmp_path / "result"
    result = WhisperCppEngine(str(exe), tmp_path).transcribe(
        audio, output, model="large-v3-turbo", language="it", vocabulary=[], prompt="")
    assert len(result.segments) == (1 if peak == 1 else 2)
    evidence = list(output.glob("*.silence.json"))
    assert bool(evidence) == (peak == 1)
    raw = next(path for path in output.glob("*.json") if not path.name.endswith(".silence.json"))
    assert len(json.loads(raw.read_text())["transcription"]) == 2


@pytest.mark.parametrize("last,kept", [((18140, 26720), True), ((25100, 26720), False)])
def test_a_recording_stopped_in_the_middle_of_a_sentence_keeps_its_transcript(tmp_path, monkeypatch, last, kept):
    """The times are those whisper.cpp gave to a clip of 24.89 seconds, the same at every try."""
    import struct
    from mynotes.asr import validate_engine_result
    exe = tmp_path / "whisper-cli"
    exe.write_bytes(b"fixture")
    (tmp_path / "ggml-large-v3-turbo.bin").touch()
    audio = tmp_path / "audio.wav"
    with wave.open(str(audio), "wb") as sample:
        sample.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        sample.writeframes(struct.pack("<h", 1000) * 398240)

    def run(argv):
        Path(argv[argv.index("--output-file") + 1]).with_suffix(".json").write_text(json.dumps({
            "result": {"language": "en"}, "transcription": [
                {"text": "Ask not what your country can do for you.", "offsets": {"from": 8460, "to": 18140}},
                {"text": "And so, my fellow Americans", "offsets": {"from": last[0], "to": last[1]}},
            ],
        }))

    monkeypatch.setattr("mynotes.asr._run", run)
    result = WhisperCppEngine(str(exe), tmp_path).transcribe(
        audio, tmp_path / "result", model="large-v3-turbo", language="en", vocabulary=[], prompt="")
    assert [segment["text"] for segment in result.segments][-1] == "And so, my fellow Americans"
    if kept:
        validate_engine_result(result, tmp_path / "checked.json", 24.89)
        assert result.segments[-1]["end"] == 24.89 and result.segments[0]["end"] == 18.14
    else:  # Words that begin after the end were not heard there: still refused.
        with pytest.raises(ASRError):
            validate_engine_result(result, tmp_path / "checked.json", 24.89)


def test_whispercpp_keeps_segment_timing_confidence_and_language(tmp_path, monkeypatch):
    exe = tmp_path / "whisper-cli.exe"
    exe.write_bytes(b"fixture")
    (tmp_path / "ggml-large-v3-turbo.bin").touch()
    audio = tmp_path / "Lezione città.wav"
    commands = []

    def run(argv):
        commands.append(argv)
        base = Path(argv[argv.index("--output-file") + 1])
        base.with_suffix(".json").write_text(json.dumps({
            "result": {"language": "it"},
            "transcription": [{
                "text": " La città.",
                "offsets": {"from": 1250, "to": 3290},
                "tokens": [{"text": "[_BEG_]", "p": 0.1}, {"text": " La", "p": 0.8},
                           {"text": " città.", "p": 0.9}],
            }],
        }), encoding="utf-8")

    monkeypatch.setattr("mynotes.asr._run", run)
    result = WhisperCppEngine(str(exe), tmp_path).transcribe(
        audio, tmp_path / "result", model="large-v3-turbo", language="it-IT",
        vocabulary=[], prompt="",
    )
    argv = commands[0]
    assert "--no-gpu" in argv
    assert argv[argv.index("--file") + 1] == str(audio)
    assert argv[argv.index("--language") + 1] == "it"
    assert result.language == "it"
    assert result.timestamp_mode == "segment"
    assert result.version.startswith("sha256:")
    assert result.segments == [{
        "start": 1.25, "end": 3.29, "text": "La città.",
        "confidence": pytest.approx(0.85), "confidence_source": "engine",
    }]


def test_whispercpp_failed_report_cannot_reuse_a_previous_transcript(tmp_path, monkeypatch):
    exe = tmp_path / "whisper-cli.exe"
    exe.touch()
    (tmp_path / "ggml-large-v3-turbo.bin").touch()
    (tmp_path / "whisper-old.json").write_text('{"transcription":[],"result":{"language":"it"}}')
    monkeypatch.setattr("mynotes.asr._run", lambda argv: None)
    with pytest.raises(ASRError, match="valid transcription report"):
        WhisperCppEngine(str(exe), tmp_path).transcribe(
            tmp_path / "audio.wav", tmp_path, model="large-v3-turbo",
            language="it", vocabulary=[], prompt="",
        )


@pytest.mark.parametrize("voices", [False, True])
def test_whispercpp_transcription_uses_existing_validation_and_cache(tmp_path, monkeypatch, voices):
    workspace = Workspace.from_value(tmp_path / "workspace")
    workspace.initialize()
    exe = tmp_path / "whisper-cli.exe"
    exe.write_bytes(b"fixture")
    models = tmp_path / "models"
    models.mkdir()
    (models / "ggml-large-v3-turbo.bin").touch()
    audio = tmp_path / "audio.wav"
    with wave.open(str(audio), "wb") as sample:
        sample.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        sample.writeframes(b"\0\0" * 16000 * 2)

    def run(argv):
        if "mynotes.speaker_diarization" in argv:
            raise ASRError("Sherpa diarization failed: the local models are missing")
        report = Path(argv[argv.index("--output-file") + 1]).with_suffix(".json")
        report.write_text(json.dumps({
            "result": {"language": "it"},
            "transcription": [{
                "text": "Prova.", "offsets": {"from": 0, "to": 1500},
                "tokens": [{"text": "Prova.", "p": 0.9}],
            }],
        }), encoding="utf-8")

    monkeypatch.setattr("mynotes.asr._run", run)
    course = course_template()
    course.update(code="TEST", name="Test")
    course["transcription"].update(primary_engine="whispercpp", primary_model="large-v3-turbo",
                                   language="it", diarization_engine="sherpa-onnx" if voices else None)
    engines = {"whispercpp": WhisperCppEngine(str(exe), models)}
    transcript = transcribe_audio(workspace, "TEST-L01", course, audio, engines=engines)
    assert transcript["status"] == "COMPLETED"
    # The voices are an extra: without their models the transcript is there all the same.
    assert transcript["diarization"]["status"] == ("failed" if voices else "disabled")
    assert transcript["segments"][0]["text"] == "Prova."
    assert transcript["segments"][0]["end_seconds"] == 1.5
    assert (workspace.runs_dir / "TEST-L01/asr/transcript.txt").is_file()
    monkeypatch.setattr("mynotes.asr._run", lambda argv: pytest.fail("Expected the validated transcript cache"))
    assert transcribe_audio(workspace, "TEST-L01", course, audio, engines=engines)["cache_reused"]


@pytest.mark.parametrize("fault, rows", [
    ("a hair before the one above", [("Prima frase.", 0, 900), ("Seconda frase.", 1400, 1500), ("Terza frase.", 1100, 1900)]),
    ("without length", [("Prima frase.", 0, 900), ("Seconda frase.", 900, 900), ("Terza frase.", 900, 1900)]),
    ("said again and again", [("Una frase sola.", 300 * n, 300 * n + 300) for n in range(6)]),
])
def test_a_doubtful_time_or_passage_never_costs_the_transcript(tmp_path, monkeypatch, fault, rows):
    """As on the Mac: whisper.cpp had a check of its own, and one wrong time out of a thousand lost the whole lecture."""
    workspace = Workspace.from_value(tmp_path / "workspace")
    workspace.initialize()
    exe, models, audio = tmp_path / "whisper-cli.exe", tmp_path / "models", tmp_path / "audio.wav"
    exe.write_bytes(b"fixture")
    models.mkdir()
    (models / "ggml-large-v3-turbo.bin").touch()
    with wave.open(str(audio), "wb") as sample:
        sample.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        sample.writeframes(b"\0\0" * 16000 * 2)
    report = {"result": {"language": "it"}, "transcription": [
        {"text": text, "offsets": {"from": start, "to": end}, "tokens": [{"text": text, "p": 0.9}]}
        for text, start, end in rows]}
    monkeypatch.setattr("mynotes.asr._run", lambda argv: Path(argv[argv.index("--output-file") + 1]).with_suffix(".json")
                        .write_text(json.dumps(report), encoding="utf-8"))
    course = course_template()
    course.update(code="TEST", name="Test")
    course["transcription"].update(primary_engine="whispercpp", primary_model="large-v3-turbo", language="it", diarization_engine=None)
    transcript = transcribe_audio(workspace, "TEST-L01", course, audio, engines={"whispercpp": WhisperCppEngine(str(exe), models)})
    segments = transcript["segments"]
    assert transcript["status"] == "COMPLETED" and [item["text"] for item in segments] == [text for text, _, _ in rows]
    text = (workspace.runs_dir / "TEST-L01/asr/transcript.txt").read_text(encoding="utf-8")
    if fault == "without length":  # Its words stay, without a time made up for them.
        assert [bool(item.get("timestamp_unavailable")) for item in segments] == [False, True, False]
    elif fault == "said again and again":
        assert text.count("[passaggio incerto]") == 7 and all(item["needs_review"] for item in segments)
    else:
        assert [item["start_seconds"] for item in segments] == [0, 1.4, 1.4] and "[passaggio incerto]" not in text
