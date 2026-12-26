"""The assistants as npm installs them on Windows: MyNotes starts the program, never the batch file. No request is made."""
import sys

from mynotes.provider_process import run_windows_job
from mynotes.providers import provider_executable

for name in sys.argv[1:]:
    program = provider_executable(name)
    assert program and program.lower().endswith(".exe"), f"{name}: {program}"
    said = run_windows_job([program, "--version"], timeout=60)
    print(name, said.returncode, said.stdout.strip(), program)
    assert said.returncode == 0 and said.stdout.strip(), said.stderr
