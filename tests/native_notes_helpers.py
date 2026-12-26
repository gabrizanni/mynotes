"""The real engine behind the native notes screens, with a synthetic agent and Word renderer.

Nothing here contacts a provider: `claude` and `soffice` are scripts in the test
folder and come first on PATH, and every MyNotes and home folder is private.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

from mynotes.configuration import course_template
from mynotes.workspace import Workspace
from swift_modules import module_cache

COURSE = 'DEMO'
SOURCES = Path(__file__).parents[1] / 'setup/Sources/MyNotesSetup'

AGENT = r'''
"""Synthetic agent. The `mode` file next to the bin folder decides its behaviour."""
import json, re, sys, time
from pathlib import Path
root = Path(__file__).resolve().parents[1]
mode = (root / 'mode').read_text().strip()
with (root / 'agent-calls').open('a') as calls:
    calls.write(mode + '\n')
if mode == 'hang':
    time.sleep(120); sys.exit(1)
if mode == 'quota':
    print("You've hit your usage limit"); sys.exit(1)
if mode == 'slow':
    time.sleep(4)
wording = 'explains' if mode != 'reworded' else 'describes again'
rows = []
for index, lecture in enumerate(sorted(set(re.findall(r'DEMO-L\d\d', sys.stdin.read()))), 1):
    number, evidence = int(lecture[-2:]), [f'T{index:03d}']
    rows.append({'lecture_id': lecture, 'notes': {
        'title': f'Lesson {number}', 'summary': 'Synthetic', 'bullets': [], 'table': [], 'formula': None, 'formulas': [],
        'sections': [], 'evidence_coverage': [], 'visual_decisions': [], 'model_knowledge': [],
        'review_questions': ['Ask how long the lead time is.'] if mode == 'doubt' and number == 2 else [], 'blocks': [
            {'kind': 'overview', 'items': ['Buffer stock'], 'evidence_ids': evidence},
            {'kind': 'paragraph', 'text': f'Lecture {number} {wording} policy number {number}: buffer stock protects from uncertain demand and lead time.',
             'evidence_ids': evidence, 'coverage_role': 'full'},
            {'kind': 'qa', 'question': 'What does buffer stock protect from?', 'answer': 'From uncertainty in demand.', 'evidence_ids': evidence},
            {'kind': 'recap', 'text': f'Nella lezione {number} la scorta di sicurezza protegge dalla domanda incerta.', 'evidence_ids': evidence}]}})
print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False, 'model': 'claude-sonnet-5',
                  'structured_output': {'lessons': rows, 'organization': []}, 'usage': {}}))
'''

RENDERER = r'''
"""Synthetic renderer: one PDF page with text inside the margins."""
import sys
from pathlib import Path
arguments = sys.argv
body = b"BT /F1 12 Tf 100 600 Td (Synthetic page) Tj ET"
objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
           b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
           b"<< /Length %d >>\nstream\n" % len(body) + body + b"\nendstream", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
data, offsets = b"%PDF-1.4\n", []
for number, value in enumerate(objects, 1):
    offsets.append(len(data)); data += b"%d 0 obj\n" % number + value + b"\nendobj\n"
start = len(data)
data += b"xref\n0 6\n0000000000 65535 f \n" + b"".join(b"%010d 00000 n \n" % value for value in offsets)
data += b"trailer << /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF" % start
(Path(arguments[arguments.index('--outdir') + 1]) / (Path(arguments[-1]).stem + '.pdf')).write_bytes(data)
'''


def _script(path: Path, body: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f'#!{sys.executable}\n{body}')
    path.chmod(0o700)


class NotesSandbox:
    """A course with transcripts, reachable by the native code through its usual launcher path."""

    def __init__(self, root: Path, monkeypatch, *, lessons=(1, 2), review=False) -> None:
        self.root = root
        home = root / 'home'
        home.mkdir(parents=True)
        self.env = {key: value for key, value in os.environ.items() if not key.startswith('MYNOTES_')}
        self.env.update(HOME=str(home), PATH=os.pathsep.join([str(root / 'bin'), '/usr/bin', '/bin']), MYNOTES_USER_HOME=str(home),
                        MYNOTES_HOME=str(root / 'runtime'), MYNOTES_CAPTURE_HOME=str(root / 'capture'), MYNOTES_PREFIX=str(root / 'prefix'),
                        MYNOTES_WORKSPACE=str(root / 'workspace'), MYNOTES_SOFFICE=str(root / 'bin/soffice'))
        for key, value in self.env.items():
            if key.startswith('MYNOTES_') or key == 'HOME':
                monkeypatch.setenv(key, value)
        _script(root / 'bin/claude', AGENT)
        _script(root / 'bin/soffice', RENDERER)
        _script(root / 'prefix/bin/mynotes', 'from mynotes.cli import main\nraise SystemExit(main())\n')
        self.mode('ok')
        folders = {name: root / 'course' / name for name in ('materials', 'personal_notes', 'handout')}
        for folder in folders.values():
            folder.mkdir(parents=True)
        self.materials = folders['materials']
        self.word = folders['handout'] / 'DEMO_NOTES.docx'
        self.workspace = Workspace.from_value(root / 'workspace')
        self.workspace.initialize()
        store = self.workspace.configuration_store()
        config = store.load()
        course = course_template()
        course.update(code=COURSE, name='Synthetic Systems')
        course['folders'].update({name: str(folder) for name, folder in folders.items()})
        course['files'] = {**course.get('files', {}), 'handout': str(self.word)}
        course['publication'] = {**course.get('publication', {}), 'mode': 'review' if review else 'automatic'}
        config['courses'] = [course]
        config['providers'].update(default='claude', configured={'claude': {'model': 'claude-sonnet-5', 'effort': 'medium'}})
        store.save(config)
        self.transcripts = {number: self.transcript(number) for number in lessons}

    def transcript(self, number: int) -> Path:
        path = self.root / 'transcripts' / f'lesson-{number}.txt'
        path.parent.mkdir(exist_ok=True)
        path.write_text(f'Lesson {number} explains inventory policy number {number}. A buffer stock protects from uncertainty in demand, '
                        'and the lead time affects how much stock is required.')
        return path

    def mode(self, value: str) -> None:
        (self.root / 'mode').write_text(value)

    def agent_calls(self) -> list[str]:
        path = self.root / 'agent-calls'
        return path.read_text().split() if path.exists() else []

    def jobs(self, method='notes.run') -> list[dict]:
        records = (json.loads(path.read_text()) for path in (self.workspace.root / 'state/desktop-jobs').glob('*.json'))
        return sorted((row for row in records if row['method'] == method), key=lambda row: row['startedAt'])

    def run(self, binary: Path, scenario: str, **extra) -> str:
        env = {**self.env, 'NOTES_TEST_ROOT': str(self.root), **{key: str(value) for key, value in extra.items()}}
        done = subprocess.run([str(binary), scenario], env=env, cwd=self.root, capture_output=True, text=True, timeout=120)
        assert done.returncode == 0, f'{scenario}\n{done.stdout}\n{done.stderr}'
        return done.stdout


def compile_driver(folder: Path, driver: str, *sources: str) -> Path:
    """One binary with the app's own notes code; no window and no SwiftUI."""
    path, binary = folder / 'Driver.swift', folder / 'driver'
    path.write_text(driver)
    built = subprocess.run(['swiftc', '-parse-as-library', '-swift-version', '5', '-target', 'arm64-apple-macosx14.0',
                            '-module-cache-path', module_cache(), *(str(SOURCES / name) for name in ('CaptureDashboard.swift', 'WorkspaceModels.swift', 'ModelChoices.swift', 'ModelRoles.swift', *sources)),
                            str(path), '-o', str(binary)], capture_output=True, text=True)
    assert built.returncode == 0, built.stderr
    assert 'warning:' not in built.stderr, built.stderr
    return binary


native = sys.platform == 'darwin' and shutil.which('swiftc') is not None
