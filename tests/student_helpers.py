"""One student with the real engine, through the methods the apps call.

Every call goes through `mynotes serve`'s own method table (validation, arguments, result or
error), in this process: jobs too, so that a whole lesson takes a fraction of a second. Only the
speech engine, the agent and LibreOffice are synthetic. The words of a source say where they came
from: the audio lasting N seconds says VOICE<N>, and the notes repeat every KEYWORD they received.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import wave
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from docx import Document

from mynotes import asr, cli_invoke, ingestion, providers, serve_methods
from mynotes.asr import EngineResult
from mynotes.workspace import Workspace

KEYWORD = re.compile(r'\b(?:VOICE|TEXT|SLIDE|MINE)[A-Z0-9]+\b')
# Words that belong to a developer, not to a student.
TECHNICAL = re.compile(r'Traceback|Errno|Error\b|Exception|\bNone\b|\bJSON\b|utf-8|codec|0x[0-9a-f]+|\bT\d{3}\b|source pack|sha256', re.I)
ITALIAN = re.compile(r'\b(?:il|lo|la|le|gli|un|una|di|del|della|che|non|è|sono|per|questa|questo|nel|nella|con|già|scegli|file)\b', re.I)


@dataclass
class Reply:
    code: int
    data: Any = None
    error: str = ''
    detail: dict = field(default_factory=dict)

    @property
    def status(self) -> str:
        return str(self.data.get('status', '')) if isinstance(self.data, dict) else ''

    @property
    def message(self) -> str:
        """The sentence an app shows: the error, or the engine's own message inside the result."""
        if self.error or not isinstance(self.data, dict):
            return self.error
        inner = self.data.get('notes') or self.data
        rows = [self.data.get('message'), (self.data.get('transcription') or {}).get('message'), (inner.get('problem') or {}).get('message'),
                *(row.get('message') for row in self.data.get('lessons_needing_preparation') or [])]
        return ' '.join(str(row) for row in rows if row)

    @property
    def word(self) -> Path | None:
        inner = (self.data or {}).get('notes') or self.data if isinstance(self.data, dict) else {}
        path = ((inner or {}).get('publication') or {}).get('output')
        return Path(path) if path else None

    @property
    def points(self) -> set[str]:
        inner = (self.data.get('notes') or self.data) if isinstance(self.data, dict) else {}
        return {row.get('code', '') for row in inner.get('warnings') or []}


class Voice:
    """A speech engine that hears how long the audio is."""
    name = 'argmax'

    def __init__(self) -> None:
        self.calls = 0
        self.languages: list[str] = []

    def transcribe(self, audio, output_dir, **options):
        self.calls += 1
        self.languages.append(options['language'])
        seconds = asr.audio_duration(audio)
        return EngineResult(self.name, options['model'], 'fixture', [
            {'start': 0.0, 'end': seconds, 'text': f'La scorta di sicurezza protegge dalla domanda incerta VOICE{round(seconds)}.', 'confidence': 1.0}])


class Writer:
    """What the agent's process answers: the keywords of each lesson's own sources.

    The adapter is the real one, so its checks and saved attempts are too.
    """

    def __init__(self) -> None:
        self.requests: list = []

    def run(self, command, request, environment, timeout, prompt):
        self.requests.append(request)
        rows = []
        for lecture in request.batch_context['lessons']:
            mine = set(request.batch_context['lesson_evidence'][lecture])
            evidence = [row for row in request.source_pack['evidence'] if row['id'] in mine]
            words = sorted({word for row in evidence for word in KEYWORD.findall(str(row.get('text') or row.get('content') or ''))})
            turns = [row['id'] for row in evidence if row['id'].startswith('T')]
            rows.append({'lecture_id': lecture, 'notes': {'title': f'Titolo {lecture}', 'blocks': [
                {'kind': 'paragraph', 'text': f'Appunti di {lecture}: ' + ' '.join(words), 'evidence_ids': turns[:1]},
                {'kind': 'recap', 'text': f'In breve, {lecture}.'}]}})
        answer = {'type': 'result', 'subtype': 'success', 'is_error': False, 'model': 'claude-sonnet-5', 'usage': {},
                  'structured_output': {'lessons': rows, 'slides_not_explained': []}}
        return subprocess.CompletedProcess(command, 0, json.dumps(answer), '')


def fake_render(path, output, **_kwargs):
    output.mkdir(parents=True, exist_ok=True)
    pdf = output / f'{path.stem}.pdf'
    pdf.write_bytes(b'test')
    return {'pdf': str(pdf), 'pages': [{'page': 1, 'characters': 1, 'images': 0}], 'renderer': 'test'}


class Student:
    def __init__(self, root: Path, monkeypatch, *, setup: bool = True) -> None:
        from mynotes import batch_documents, publication
        self.root, self.home, self.downloads = root, root / 'home', root / 'Downloads'
        for folder in (self.home, self.downloads, root / 'bin'):
            folder.mkdir(parents=True, exist_ok=True)
        for key in [key for key in os.environ if key.startswith('MYNOTES_')]:
            monkeypatch.delenv(key)
        for key, value in {'HOME': self.home, 'MYNOTES_USER_HOME': self.home, 'MYNOTES_HOME': root / 'runtime', 'MYNOTES_CAPTURE_HOME': root / 'capture',
                           'MYNOTES_PREFIX': root / 'prefix', 'PATH': f'{root / "bin"}{os.pathsep}/usr/bin{os.pathsep}/bin'}.items():
            monkeypatch.setenv(key, str(value))
        self.voice, self.writer = Voice(), Writer()
        monkeypatch.setattr(asr, 'default_engines', lambda *_: {'argmax': self.voice, 'fluidaudio': self.voice})
        # Only the agent of this student: the one of the Mac that runs the tests is never found.
        monkeypatch.setattr(providers, 'provider_environment', lambda: {**os.environ, 'PATH': str(root / 'bin')})
        self.agent(True)
        monkeypatch.setattr(providers, '_run_structured_worker', self.writer.run)
        monkeypatch.setattr(publication, '_render_and_validate', fake_render)
        monkeypatch.setattr(batch_documents, '_render_and_validate', fake_render)
        monkeypatch.setattr(ingestion, 'SETTLE_SECONDS', 0)
        self.workspace = Workspace.from_value(root / 'workspace')
        if setup:
            self.cli('init')
            self.cli('preferences', '--provider', 'claude', '--model', 'claude-sonnet-5', '--effort', 'medium')

    def agent(self, installed: bool) -> None:
        program = self.root / 'bin/claude'
        program.unlink(missing_ok=True)
        if installed:
            program.write_text('#!/bin/sh\nexit 1\n')
            program.chmod(0o700)

    # What the apps do -----------------------------------------------------
    def cli(self, *argv) -> cli_invoke.Invocation:
        return cli_invoke.invoke([*map(str, argv), '--workspace', str(self.workspace.root)])

    def call(self, method: str, **params) -> Reply:
        """One `mynotes serve` request; a job is run to its end."""
        spec = serve_methods.BY_NAME[method]
        try:
            params = serve_methods.validate(spec, params)
            if spec.direct is not None and not spec.command:
                return Reply(0, spec.direct(str(self.workspace.root), params))
            argv, files = serve_methods.build_argv(spec, params, str(self.workspace.root))
            try:
                done = cli_invoke.invoke(argv)
            finally:
                serve_methods.remove(files)
            assert 'Traceback' not in done.stderr, done.stderr
            result = serve_methods.cli_result(done)
            return Reply(result['exitCode'], result['data'])
        except serve_methods.RpcError as error:
            detail = error.data if isinstance(error.data, dict) else {}
            return Reply(detail.get('exitCode', 2), detail.get('data'), error.message, detail)

    def course(self, name: str = 'Gestione operativa', **params) -> str:
        reply = self.call('course.add', name=name, deferContext=True, **params)
        assert reply.data, reply.error
        return reply.data['course']['code']

    def library(self) -> dict:
        reply = self.call('library.list')
        assert not reply.error, reply.error
        return reply.data

    def lesson(self, course: str, number: int) -> dict:
        return next(row for row in self.library()['lessons'] if not row['hidden'] and (row['course'], row['number']) == (course, number))

    def import_audio(self, path: Path, course: str | None = None, lesson: int | None = None, **item) -> str:
        reply = self.call('library.importAudio', items=[{'path': str(path), 'course': course, 'lesson': lesson, **item}])
        assert not reply.error, reply.error
        return reply.data['imported'][0]['recording_id']

    def edit_lesson(self, identifier: str, **patch) -> Reply:
        """Change a lesson as the apps do: a preview, then the same request with its token."""
        first = self.call('library.editLesson', edit={'action': 'update', 'id': identifier, 'patch': patch, 'preview': True})
        if first.error or first.status == 'CONFLICT':
            return first
        return self.call('library.editLesson', edit={'action': 'update', 'id': identifier, 'patch': patch, 'token': first.data['token']})

    def transcribe(self, recording: str) -> Reply:
        return self.call('transcription.run', recordingId=recording)

    def notes(self, course: str, *lessons: int, **params) -> Reply:
        return self.call('notes.run', course=course, lessons=','.join(map(str, lessons)), **params)

    def process(self, course: str, lesson: int, **params) -> Reply:
        return self.call('lesson.process', lectureId=f'{course}-L{lesson:02d}', **{key: str(value) if isinstance(value, Path) else value for key, value in params.items()})

    # Files of the student --------------------------------------------------
    def audio(self, name: str, seconds: int, folder: Path | None = None) -> Path:
        path = (folder or self.downloads) / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(path), 'wb') as handle:
            handle.setnchannels(1); handle.setsampwidth(2); handle.setframerate(8000)
            handle.writeframes(b'\1\0' * 8000 * seconds)
        os.utime(path, (1_700_000_000 + seconds, 1_700_000_000 + seconds))
        return path

    def text(self, name: str, keyword: str, folder: Path | None = None, *, encoding: str = 'utf-8') -> Path:
        path = (folder or self.downloads) / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(f'La scorta di sicurezza protegge dalla domanda incerta perché il fornitore è lento {keyword}.'.encode(encoding))
        return path

    def slides(self, name: str, keyword: str, folder: Path) -> Path:
        from pptx import Presentation
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[1])
        slide.shapes.title.text, slide.placeholders[1].text = 'Scorta di sicurezza', f'Protegge dalla domanda incerta {keyword}'
        path = folder / name
        folder.mkdir(parents=True, exist_ok=True)
        deck.save(path)
        return path

    def folder(self, course: str, role: str) -> Path:
        row = next(row for row in self.workspace.configuration_store().load()['courses'] if row['code'] == course)
        return Path(row['folders'][role])


def words(path: Path) -> str:
    document = Document(path)
    return '\n'.join([p.text for p in document.paragraphs] + [c.text for t in document.tables for r in t.rows for c in r.cells])


def section(path: Path, lecture: str) -> str:
    """The text between the markers of one lesson."""
    assert path, "No Word was written"
    return words(path).split(f'MYNOTES START {lecture}', 1)[-1].split(f'MYNOTES END {lecture}', 1)[0]


def plain(message: str) -> bool:
    """A sentence in Italian without developers' words."""
    return bool(message) and bool(ITALIAN.search(message)) and not TECHNICAL.search(message)
