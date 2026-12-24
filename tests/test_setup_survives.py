"""The app's setup, run as the app runs it, and stopped or started again at every step.

Whatever stops it (the app closed, the computer off, no space, a broken file), the student goes on with one
click: the same button finishes the work, and the agent, the folder and the lessons stay the ones of before.
The scripts are the real ones; only `uv` and the installed MyNotes are doubles, because the real ones need the network.
"""
import hashlib
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

pytestmark = pytest.mark.skipif(sys.platform != "darwin", reason="the Mac package")
SCRIPTS = Path(__file__).parents[1] / "scripts"
VERSION = "0.5.0"

# Each step says its name before it starts; with HOLD_AT the test stops everything there.
STEP = """step() { echo "$1" >> "$STEPS"; if [ "${HOLD_AT:-}" = "$1" ]; then touch "$STEPS.held"; sleep 60; fi; [ "${FAIL_AT:-}" != "$1" ] || { echo "${FAIL_TEXT:-failed}" >&2; exit 1; }; }
"""
UV = "#!/bin/sh\n" + STEP + """case "$1 ${2:-}" in
"python find") [ -x "$UV_PYTHON_INSTALL_DIR/python" ] && echo "$UV_PYTHON_INSTALL_DIR/python" ;;
"python install") step python; mkdir -p "$UV_PYTHON_INSTALL_DIR" && ln -s "$REAL_PYTHON" "$UV_PYTHON_INSTALL_DIR/python" ;;
"export "*) step export; while [ "$1" != --output-file ]; do shift; done; echo "# locked" > "$2" ;;
"venv "*) step venv; for last; do :; done
  mkdir -p "$last/bin" "$last/lib/python3.12/site-packages"
  printf '#!/bin/sh\\nPYTHONPATH="%s" exec "%s" "$@"\\n' "$ENGINE" "$REAL_PYTHON" > "$last/bin/python"; chmod 755 "$last/bin/python" ;;
"pip "*) case "$*" in *require-hashes*) step packages; exit 0 ;; esac; step wheel
  while [ "$1" != --python ]; do shift; done; bin=$(dirname "$2"); mkdir -p "$bin/../lib/python3.12/site-packages/mynotes-$VERSION.dist-info"
  cp "$ENGINE/mynotes-command" "$bin/mynotes"; chmod 755 "$bin/mynotes" ;;
esac
"""
COMMAND = "#!/bin/sh\n" + STEP + 'step "$1"\n'
ENGINE = """import json, os, subprocess, sys
def step(name):
    with open(os.environ["STEPS"], "a") as log: log.write(name + "\\n")
    if os.environ.get("HOLD_AT") == name:
        open(os.environ["STEPS"] + ".held", "w").close(); __import__("time").sleep(60)
    if os.environ.get("FAIL_AT") == name: raise SystemExit(os.environ.get("FAIL_TEXT", "failed"))
def prepare_setup_preferences(workspace, provider):
    step("preferences"); os.makedirs(workspace, exist_ok=True)
    with open(os.path.join(workspace, "agent"), "w") as out: out.write(provider)
    return {}
def restore_setup_preferences(workspace, receipt): return True
def verify_local_components(workspace): step("verify")
"""


class Mac:
    def __init__(self, folder: Path):
        self.folder, self.root, self.user = folder, folder / "MyNotes Desktop.app/Contents/Resources/payload", folder / "user"
        self.home = self.user / "Library/Application Support/MyNotes"
        self.steps, self.engine = folder / "steps", folder / "engine"
        self.user.mkdir(parents=True)
        for directory in ("bin", "scripts", "dist", "docs", "capture/output/MyNotes Capture.app/Contents/MacOS"):
            (self.root / directory).mkdir(parents=True)
        for name in ("start_setup.sh", "setup_runtime.py", "capture_install_guard.py", "install-mynotes.sh"):
            shutil.copy2(SCRIPTS / name, self.root / "scripts" / name)
        # The real one edits this Mac's list of apps.
        (self.root / "scripts/cleanup_launch_services.py").write_text('import os, sys\nsys.path.insert(0, os.environ["ENGINE"])\nfrom mynotes.onboarding import step\nstep("cleanup")\n')
        self.write("bin/uv", UV)
        self.write("bin/argmax-cli", "#!/bin/sh\nexit 0\n")
        self.write("capture/output/MyNotes Capture.app/Contents/MacOS/MyNotesCapture", "#!/bin/sh\nexit 0\n")
        self.write("capture/output/MyNotes Capture.app/Contents/Info.plist", '<plist version="1.0"><dict><key>CFBundleExecutable</key><string>MyNotesCapture</string>'
                   '<key>CFBundleIdentifier</key><string>test.mynotes.capture</string></dict></plist>\n')
        subprocess.run(["codesign", "--force", "--sign", "-", str(self.root / "capture/output/MyNotes Capture.app")], check=True, capture_output=True)
        for name in ("docs/CAPTURE.md", "docs/GENERATION.md", "docs/NOTES_FLOW.md", "uv.lock"):
            self.write(name, "text\n")
        self.write("pyproject.toml", f'[project]\nversion = "{VERSION}"\n')
        self.write(f"dist/mynotes-{VERSION}-py3-none-any.whl", "wheel\n")
        self.write("setup-components.json", json.dumps({"schema_version": 1, "python_version": "3.12.13", "components": []}))
        self.seal()
        (self.engine / "mynotes").mkdir(parents=True)
        (self.engine / "mynotes/__init__.py").write_text("")
        (self.engine / "mynotes/onboarding.py").write_text(ENGINE)
        (self.engine / "mynotes/workspace.py").write_text("class Workspace:\n    from_value = staticmethod(lambda value: value)\n")
        (self.engine / "mynotes-command").write_text(COMMAND)

    def write(self, name, text):
        (self.root / name).write_text(text)
        if name.startswith("bin/") or "MacOS" in name:
            (self.root / name).chmod(0o755)

    def seal(self):
        files = {str(path.relative_to(self.root)): hashlib.sha256(path.read_bytes()).hexdigest() for path in self.root.rglob("*") if path.is_file() and path.name != "release-manifest.json"}
        (self.root / "release-manifest.json").write_text(json.dumps({"version": VERSION, "files": files}))

    def begin(self, *arguments, **extra):
        """As installer.rs starts it: its own process group, and one JSON object per line."""
        self.steps.with_name("steps.held").unlink(missing_ok=True)
        environment = {"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": str(self.user), "TMPDIR": str(self.folder), "STEPS": str(self.steps), "ENGINE": str(self.engine),
                       "REAL_PYTHON": sys.executable, "VERSION": VERSION, **extra}
        return subprocess.Popen(["/bin/sh", str(self.root / "scripts/start_setup.sh"), *arguments], env=environment, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, start_new_session=True)

    def run(self, *arguments, **extra):
        process = self.begin(*arguments, **extra)
        output, self.errors = process.communicate(timeout=60)
        assert output, self.errors
        last = json.loads(output.splitlines()[-1])
        assert (process.returncode == 0) == (last["stage"] == "ready"), (process.returncode, last, self.errors)
        return last

    def stop_at(self, step, how, *arguments, **extra):
        process = self.begin(*arguments, HOLD_AT=step, **extra)
        until = time.monotonic() + 40
        while not self.steps.with_name("steps.held").exists():
            assert process.poll() is None and time.monotonic() < until, process.communicate()
            time.sleep(0.02)
        if how == "app closed":
            os.killpg(process.pid, signal.SIGTERM)  # Installer::shutdown
        else:  # The computer goes off: nobody can clean up.
            table = [line.split() for line in subprocess.check_output(["ps", "-axo", "pid=,ppid=,pgid="], text=True).splitlines()]
            family = {process.pid}
            while grown := {int(pid) for pid, parent, _ in table if int(parent) in family} - family:
                family |= grown
            for pid in family:
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        process.communicate(timeout=30)

    @property
    def current(self):
        link = self.home / "app/current"
        return link.resolve().name if link.exists() else None

    def saved(self, name="setup.json"):
        return json.loads((self.home / name).read_text())

    def older(self):
        """MyNotes 0.4.1 with the student's agent, folder and lessons."""
        old = self.home / "app/versions/0.4.1/venv"
        (old / "bin").mkdir(parents=True)
        (old / "lib/python3.12/site-packages/mynotes-0.4.1.dist-info").mkdir(parents=True)
        for name in ("python", "mynotes"):
            (old / "bin" / name).write_text("#!/bin/sh\nexit 0\n")
            (old / "bin" / name).chmod(0o755)
        (self.home / "app/current").symlink_to(self.home / "app/versions/0.4.1")
        lessons = self.user / "Università/Anna’s lessons"
        lessons.mkdir(parents=True)
        (lessons / "notes.docx").write_text("my notes")
        (self.home / "setup.json").write_text(json.dumps({"schema_version": 1, "workspace": str(lessons), "provider": "agy", "version": "0.4.1"}))
        (self.home / "tools.json").write_text(json.dumps({"schema_version": 1, "argmax": "/old/argmax"}))
        return lessons


@pytest.fixture
def mac(tmp_path):
    return Mac(tmp_path)


STEPS = ["python", "export", "venv", "packages", "wheel", "init", "doctor", "verify"]


@pytest.mark.parametrize("how", ["app closed", "computer off"])
@pytest.mark.parametrize("step", [*STEPS, "preferences"])
def test_the_first_setup_goes_on_after_a_stop_at_any_step(mac, step, how):
    mac.stop_at(step, how, "--provider", "claude")
    assert mac.run("--provider", "claude")["stage"] == "ready", mac.errors
    assert mac.current == VERSION and mac.saved()["provider"] == "claude"


@pytest.mark.parametrize("how", ["app closed", "computer off"])
@pytest.mark.parametrize("step", STEPS)
def test_the_update_goes_on_after_a_stop_at_any_step(mac, step, how):
    lessons = mac.older()
    mac.stop_at(step, how)
    if how == "app closed":
        assert mac.current == "0.4.1" and mac.saved()["version"] == "0.4.1"
    assert mac.run()["stage"] == "ready", mac.errors
    assert mac.current == VERSION
    assert mac.saved() == {"schema_version": 1, "workspace": str(lessons), "provider": "agy", "version": VERSION}
    assert [path.name for path in lessons.iterdir()] == ["notes.docx"] and (lessons / "notes.docx").read_text() == "my notes"


def test_an_engine_that_is_selected_always_has_its_tools(mac):
    """The app opens whatever is selected: with the power off before the last checks it must work all the same."""
    mac.stop_at("cleanup", "computer off", "--provider", "claude")
    assert mac.current == VERSION and Path(mac.saved("tools.json")["argmax"]).is_file()


def test_no_network_in_the_middle_is_said(mac):
    offline = "error: Request failed after 3 retries in 10.3s\n  Caused by: Failed to fetch: `https://pypi.org/simple/idna/`"
    assert mac.run("--provider", "claude", FAIL_AT="packages", FAIL_TEXT=offline)["code"] == "OFFLINE"
    assert "Failed to fetch" in mac.errors  # For the log.
    assert mac.run("--provider", "claude")["stage"] == "ready"


def test_no_space_in_the_middle_is_said(mac):
    assert mac.run("--provider", "claude", FAIL_AT="wheel", FAIL_TEXT="error: No space left on device (os error 28)")["code"] == "DISK_FULL"
    shutil.rmtree(mac.home / "app/python")
    assert mac.run("--provider", "claude", FAIL_AT="python", FAIL_TEXT="error: No space left on device (os error 28)")["code"] == "DISK_FULL"


def test_a_folder_that_cannot_be_written_is_said(mac):
    mac.home.mkdir(parents=True)
    mac.home.chmod(0o500)
    try:
        assert mac.run("--provider", "claude")["code"] == "NO_PERMISSION"
    finally:
        mac.home.chmod(0o700)
    (mac.home / "app").mkdir()
    (mac.home / "app").chmod(0o500)
    try:
        assert mac.run("--provider", "claude")["code"] == "NO_PERMISSION"
    finally:
        (mac.home / "app").chmod(0o700)
    assert mac.run("--provider", "claude")["stage"] == "ready"


@pytest.mark.parametrize("content", [b"", b"{\"workspace\": ", b"[]", b'{"workspace": 7, "provider": 7}'])
def test_a_spoiled_record_does_not_lose_the_folder_and_the_agent(mac, content):
    lessons = mac.older()
    assert mac.run()["stage"] == "ready"
    mac.write("pyproject.toml", '[project]\nversion = "0.5.1"\n')
    mac.seal()
    (mac.home / "setup.json").write_bytes(content)
    assert mac.run()["stage"] == "ready", mac.errors
    assert (mac.saved()["workspace"], mac.saved()["provider"]) == (str(lessons), "agy")
    assert not (mac.home / "workspace").exists()


@pytest.mark.parametrize("name", ["tools.json", "Capture/active.json", "setup-progress.json"])
def test_a_spoiled_file_of_mynotes_does_not_stop_the_update(mac, name):
    lessons = mac.older()
    (mac.home / name).parent.mkdir(exist_ok=True)
    (mac.home / name).write_text("{")
    assert mac.run()["stage"] == "ready", mac.errors
    assert mac.current == VERSION and mac.saved()["workspace"] == str(lessons)


def test_a_shell_file_of_the_student_does_not_stop_the_setup(mac):
    """The app never needs it: the block only adds the `mynotes` command to the Terminal."""
    shell = mac.user / ".zshrc"
    shell.write_bytes("alias perch\u00e9=ls\n".encode("latin-1"))
    assert mac.run("--provider", "claude")["stage"] == "ready", mac.errors
    assert shell.read_bytes().startswith("alias perch\u00e9=ls\n".encode("latin-1"))
    shell.write_text("# >>> MyNotes managed PATH >>>\n")
    assert mac.run()["stage"] == "ready", mac.errors
    assert shell.read_text() == "# >>> MyNotes managed PATH >>>\n"
    shell.unlink()
    shell.mkdir()
    assert mac.run()["stage"] == "ready", mac.errors


def test_another_program_called_mynotes_is_kept_and_said_before_the_downloads(mac):
    other = mac.user / ".local/bin/mynotes"
    other.parent.mkdir(parents=True)
    other.write_text("#!/bin/sh\n# mine\n")
    assert mac.run("--provider", "claude")["code"] == "COMMAND_TAKEN"
    assert other.read_text() == "#!/bin/sh\n# mine\n" and "export" not in mac.steps.read_text()
    other.unlink()
    other.parent.chmod(0o500)
    try:
        assert mac.run("--provider", "claude")["code"] == "COMMAND_TAKEN"
    finally:
        other.parent.chmod(0o700)
    assert mac.run("--provider", "claude")["stage"] == "ready"


def test_two_setups_together_do_not_disturb_each_other(mac):
    first = mac.begin("--provider", "claude", HOLD_AT="packages")
    while not mac.steps.with_name("steps.held").exists():
        assert first.poll() is None
        time.sleep(0.02)
    second = mac.run("--provider", "codex")
    assert second["code"] == "ALREADY_RUNNING"
    os.killpg(first.pid, signal.SIGTERM)
    first.communicate(timeout=30)
    assert mac.run("--provider", "claude")["stage"] == "ready"


def test_what_is_already_downloaded_counts_for_the_space(mac):
    """A first setup stopped after 3 of its 5 GB needs 2 more, not 5."""
    fake = mac.folder / "tools"
    fake.mkdir()
    (fake / "df").write_text("#!/bin/sh\necho header; echo disk 9 9 3000000 9 /\n")
    (fake / "du").write_text("#!/bin/sh\necho \"${GOT:-0} total\"\n")
    for tool in fake.iterdir():
        tool.chmod(0o755)
    path = f"{fake}:/usr/bin:/bin:/usr/sbin:/sbin"
    assert mac.run("--provider", "claude", PATH=path)["code"] == "DISK_FULL"
    (mac.home / "downloads").mkdir(parents=True, exist_ok=True)
    assert mac.run("--provider", "claude", PATH=path, GOT="3000000")["stage"] == "ready"


@pytest.mark.parametrize("name", ["Anna Maria", "Nicolò Università", "D'Angelo", "studente 🎓"])
def test_the_home_folder_can_have_any_name(tmp_path, name):
    mac = Mac(tmp_path / name)
    lessons = mac.older()
    assert mac.run()["stage"] == "ready", mac.errors
    assert mac.current == VERSION and mac.saved()["workspace"] == str(lessons)
    launcher = subprocess.run([str(mac.user / ".local/bin/mynotes"), "status"], env={"PATH": "/usr/bin:/bin", "STEPS": str(mac.steps), "HOME": str(mac.user)}, capture_output=True, text=True)
    assert launcher.returncode == 0 and mac.steps.read_text().endswith("status\n"), launcher.stderr


def test_going_back_and_forward_keeps_everything(mac):
    lessons = mac.older()
    assert mac.run()["stage"] == "ready"
    back = subprocess.run(["/bin/zsh", str(mac.root / "scripts/install-mynotes.sh"), "--rollback", "0.4.1"], capture_output=True, text=True,
                          env={"PATH": "/usr/bin:/bin", "HOME": str(mac.user), "MYNOTES_PYTHON": sys.executable, "ENGINE": str(mac.engine), "STEPS": str(mac.steps)})
    assert back.returncode == 0 and mac.current == "0.4.1", back.stderr
    assert mac.run()["stage"] == "ready", mac.errors
    assert mac.current == VERSION and mac.saved()["workspace"] == str(lessons) and mac.saved()["provider"] == "agy"


@pytest.mark.parametrize("gone", ["app", "app/versions/0.4.1", "app/python", "tools", "app/current"])
def test_what_was_deleted_by_hand_comes_back(mac, gone):
    lessons = mac.older()
    assert mac.run()["stage"] == "ready"
    target = mac.home / gone
    target.unlink() if target.is_symlink() else shutil.rmtree(target)
    assert mac.run()["stage"] == "ready", mac.errors
    assert mac.current == VERSION and mac.saved()["workspace"] == str(lessons) and Path(mac.saved("tools.json")["argmax"]).is_file()


def test_spoiled_settings_do_not_keep_the_student_on_the_old_version(mac):
    """The recorder cannot be refreshed with them, and only the new version can repair them."""
    lessons = mac.older()
    for name in ("config/settings.json", "state/mynotes.sqlite3"):
        (lessons / name).parent.mkdir()
        (lessons / name).write_text("{spoiled")
    (mac.home / "Capture").mkdir()
    (mac.home / "Capture/active.json").write_text(json.dumps({"workspace": str(lessons)}))
    assert mac.run(FAIL_AT="capture")["stage"] == "ready", mac.errors
    assert mac.current == VERSION and "recorder-unreadable" in mac.errors
    assert (lessons / "config/settings.json").read_text() == "{spoiled"


def test_a_setup_whose_app_crashed_ends_by_itself_and_can_be_done_again(mac):
    lessons = mac.older()
    process = mac.begin()
    process.stdout.close()  # Nobody reads any more.
    process.stderr.read()
    process.wait(timeout=40)
    assert mac.current in {"0.4.1", VERSION} and mac.saved()["workspace"] == str(lessons)
    assert mac.run()["stage"] == "ready", mac.errors
    assert mac.current == VERSION and mac.saved()["provider"] == "agy"
