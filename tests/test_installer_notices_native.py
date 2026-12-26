"""The setup app shows what the installer survived, and nothing else of its output."""
from pathlib import Path
import re
import shutil
import subprocess
import sys

import pytest
from swift_modules import module_cache

ROOT = Path(__file__).parents[1]
SOURCE = ROOT / 'setup/Sources/MyNotesSetup/InstallerNotices.swift'
MARK = re.compile(r'MyNotes notice \[([a-z-]+)\]|notice\("([a-z-]+)"')


def test_every_notice_the_scripts_print_has_an_italian_text():
    printed = {a or b for name in ('capture_install_guard.py', 'install-mynotes.sh', 'setup_runtime.py')
               for a, b in MARK.findall((ROOT / 'scripts' / name).read_text())}
    assert printed == set(re.findall(r'^ +"([a-z-]+)": "', SOURCE.read_text(), re.M)) and len(printed) == 5


@pytest.mark.skipif(sys.platform != 'darwin' or not shutil.which('swiftc'), reason='native macOS helper')
def test_only_marked_lines_are_shown_once_and_unknown_codes_survive(tmp_path):
    main = tmp_path / 'main.swift'
    main.write_text('''import Foundation
let output = "Resolved 90 packages\\nMyNotes notice [recorder-stopped]: raw\\n{\\"stage\\": \\"ready\\"}\\nMyNotes notice [recorder-stopped]: again\\nMyNotes notice [new-code]: Something new.\\n"
let shown = InstallerNotices.texts(in: output)
precondition(shown.count == 2 && shown[0].hasPrefix("Il registratore potrebbe") && shown[1] == "Something new.", "\\(shown)")
precondition(InstallerNotices.texts(in: "all fine\\n").isEmpty)
''')
    binary = tmp_path / 'notices'
    built = subprocess.run(['swiftc', '-module-cache-path', module_cache(), str(SOURCE), str(main), '-o', str(binary)],
                           capture_output=True, text=True)
    assert built.returncode == 0, built.stderr
    result = subprocess.run([str(binary)], capture_output=True, text=True, timeout=15)
    assert result.returncode == 0, result.stderr
