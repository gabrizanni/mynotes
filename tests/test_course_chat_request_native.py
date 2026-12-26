"""The request sent to the chat saves a course only over the version that was read."""
from pathlib import Path
import shutil
import subprocess
import sys

import pytest
from swift_modules import module_cache


@pytest.mark.skipif(sys.platform != 'darwin' or not shutil.which('swiftc'), reason='native macOS helper')
def test_a_course_edit_carries_its_revision_and_a_conflict_is_shown(tmp_path):
    source = Path(__file__).parents[1] / 'setup/Sources/MyNotesSetup/CourseChatRequest.swift'
    main = tmp_path / 'main.swift'
    main.write_text('print(CourseChatRequest.edit("DEMO"))\n')
    binary = tmp_path / 'request'
    subprocess.run(['swiftc', '-module-cache-path', module_cache(), str(source), str(main), '-o', str(binary)],
                   check=True, capture_output=True, text=True)
    text = subprocess.run([str(binary)], check=True, capture_output=True, text=True, timeout=15).stdout
    steps = ['courseRevisions di mynotes config show --json', 'mynotes transcription-queue course-profile --course DEMO',
             'mynotes course edit DEMO --file FILE --expected-revision REVISIONE', 'COURSE_CONFLICT', 'Non riprovare subito',
             'solo dopo la mia conferma', 'memory show/update']
    positions = [text.index(step) for step in steps]
    assert positions == sorted(positions), 'The revision is read before the profile, and preferences are saved last'
    assert text.count('course edit DEMO') == 1, 'No way to save without a revision'


def test_no_other_native_text_edits_a_course_without_a_revision():
    sources = Path(__file__).parents[1] / 'setup/Sources/MyNotesSetup'
    mentions = [(path.name, line) for path in sources.glob('*.swift') for line in path.read_text(encoding='utf-8').splitlines()
                if 'mynotes course edit' in line or 'usa course edit' in line]
    assert [name for name, _ in mentions] == ['CourseChatRequest.swift']
    assert '--expected-revision' in mentions[0][1]
