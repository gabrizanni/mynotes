"""Sign-in reports the agent's real state, never the exit code of its sign-in command.

Every agent is a fake script on a private PATH: no real CLI is started, not even for its status.
"""
import json
import os
import subprocess
import sys

import pytest

from mynotes import chat, cli, onboarding
from serve_helpers import Client, build_workspace, environment

PROVIDERS = ("codex", "agy", "claude")
SIGN_IN = {"codex": "codex login", "agy": "agy", "claude": "claude auth login"}
FAKE = """#!/bin/sh
echo "$*" >> "{home}/{name}.log"
case "$*" in
  --version) echo "{name} 1.0" ;;
  *--help) echo "--sandbox --cd --output-schema --output-last-message --json --ephemeral --skip-git-repo-check --print \
--output-format --permission-mode --no-session-persistence --json-schema --append-system-prompt-file --add-dir --setting-sources --strict-mcp-config --tools --ignore-user-config --agent \
--mode --prompt-interactive" ;;
  "login status") [ -e "{home}/{name}.signed" ] && echo "Logged in using ChatGPT" || {{ echo "Not logged in"; exit 1; }} ;;
  "auth status") {claude_status} ;;
  "")
    if ! ( : < /dev/tty ) 2>/dev/null; then
      echo "CLI error: bubbletea: error opening TTY: could not open a new TTY: open /dev/tty: device not configured"
      exit 0
    fi ;;
  *) echo "Open https://example.invalid/sign-in"; {sign_in} ;;
esac
"""
CLAUDE_STATUS = '[ -e "{home}/{name}.signed" ] && echo \'{{"loggedIn": true}}\' || {{ echo \'{{"loggedIn": false}}\'; exit 1; }}'


def fake(tmp_path, name, sign_in="exit 0", claude_status=CLAUDE_STATUS):
    values = {"home": tmp_path, "name": name}
    script = tmp_path / "bin" / name
    script.write_text(FAKE.format(**values, sign_in=sign_in.format(**values), claude_status=claude_status.format(**values)))
    script.chmod(0o755)
    return tmp_path / f"{name}.log"


@pytest.fixture
def client(tmp_path, monkeypatch):
    if os.name == "nt":
        pytest.skip("fake agents are POSIX scripts")
    workspace = build_workspace(tmp_path, monkeypatch)
    env = environment(tmp_path)
    for name in PROVIDERS:  # Never fall through to an agent installed on this machine.
        fake(tmp_path, name)
    result = Client(workspace.root, env)
    yield result
    result.close()


def login(client, provider):
    job = client.call("provider.login", {"provider": provider})["jobId"]
    return client.notification("job.finished", where=lambda p: p["jobId"] == job), job


def test_an_agent_that_needs_a_terminal_is_not_started_and_never_succeeds(client, tmp_path):
    """Seen live: `agy` printed "error opening TTY", exited with 0 and the app called it a success."""
    finished, _ = login(client, "agy")
    assert finished["state"] == "FAILED" and finished["exitCode"] == 1
    data = finished["result"]["data"]
    assert (data["provider"], data["status"], data["reason"]) == ("agy", "unverified", "terminal_required")
    assert "apri il Terminale" in data["message"] and "agy" in data["message"] and "TTY" not in data["message"]
    # Only --version and --help ran; on a busy computer they may have been given up before the first line.
    log = tmp_path / "agy.log"
    assert not log.exists() or "" not in log.read_text().split("\n")[:-1]


@pytest.mark.parametrize("provider", ["codex", "claude"])
@pytest.mark.parametrize(("sign_in", "ready"), [
    ("exit 0", False), ("exit 1", False),
    ('touch "{home}/{name}.signed"', True), ('touch "{home}/{name}.signed"; exit 1', True),
], ids=["exit-0-not-signed", "exit-1-not-signed", "signed", "exit-1-signed"])
def test_the_result_is_the_real_state_whatever_the_exit_code(client, tmp_path, provider, sign_in, ready):
    fake(tmp_path, provider, sign_in)
    finished, job = login(client, provider)
    data = finished["result"]["data"]
    assert (finished["state"], finished["exitCode"]) == (("COMPLETED", 0) if ready else ("FAILED", 1))
    assert (data["provider"], data["status"]) == (provider, "ready" if ready else "login_required")
    assert "error" not in finished and "reason" not in data
    assert ready or SIGN_IN[provider] in data["message"]
    # What the agent prints reaches the app while it runs, and does not spoil the answer.
    assert client.notification("job.output", where=lambda p: p["jobId"] == job)["text"] == "Open https://example.invalid/sign-in"


def test_an_unreadable_status_is_unverified_not_a_success(client, tmp_path):
    fake(tmp_path, "claude", claude_status="echo Hello")
    finished, _ = login(client, "claude")
    assert finished["state"] == "FAILED" and finished["result"]["data"]["status"] == "unverified"


def signed_in_by_hand(monkeypatch, provider, status):
    """`mynotes provider-login` in a real terminal, with a synthetic agent."""
    calls = []
    monkeypatch.setattr(sys, "stdin", type("Terminal", (), {"isatty": lambda self: True})())
    monkeypatch.setattr(chat, "provider_executable", lambda name: f"/fake/{name}")
    monkeypatch.setattr(chat, "_run_interactive", lambda *args, **options: calls.append(args[1]) or 0)
    monkeypatch.setattr(onboarding, "provider_check", lambda name: {"status": status, "action": f"Update {name}."})
    return calls


@pytest.mark.parametrize(("status", "code", "text"), [
    ("ready", 0, "accesso a claude"), ("login_required", 1, "claude auth login"),
    ("unverified", 1, "non può controllare"), ("incompatible", 1, "Update claude.")])
def test_in_a_terminal_the_command_says_what_really_happened(monkeypatch, capsys, status, code, text):
    calls = signed_in_by_hand(monkeypatch, "claude", status)
    assert cli.main(["provider-login", "--provider", "claude"]) == code
    said = capsys.readouterr().out
    assert calls == [["/fake/claude", "auth", "login"]]
    assert text in said and not said.startswith("{") and len(said.splitlines()) == 1


def test_agy_opens_in_a_terminal_but_its_sign_in_stays_unverified(monkeypatch, capsys):
    calls = signed_in_by_hand(monkeypatch, "agy", "unverified")
    assert cli.main(["provider-login", "--provider", "agy"]) == 1
    assert calls == [["/fake/agy"]]
    assert "non può controllare" in capsys.readouterr().out


def test_a_script_without_a_terminal_gets_the_same_answer_as_the_app(tmp_path):
    if os.name == "nt":
        pytest.skip("fake agents are POSIX scripts")
    env = environment(tmp_path)
    log = fake(tmp_path, "agy")
    for options in ([], ["--json"]):
        result = subprocess.run([sys.executable, "-m", "mynotes", "provider-login", "--provider", "agy", *options], env=env,
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=60, start_new_session=True)
        assert result.returncode == 1, result
        message = json.loads(result.stdout)["message"] if options else result.stdout
        assert "apri il Terminale" in message
    assert not log.exists() or "\n\n" not in "\n" + log.read_text()
