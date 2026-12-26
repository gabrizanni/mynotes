"""Where the agents' programs come from, and how Windows finds one that was just installed."""
import os
import re
import sys
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import urlsplit

import pytest

from mynotes import chat, onboarding, providers

ROOT = Path(__file__).resolve().parents[1]


@pytest.mark.parametrize(("name", "provider", "command"), [
    ("posix", "agy", "curl -fsSL https://antigravity.google/cli/install.sh | bash"),
    ("nt", "agy", "irm https://antigravity.google/cli/install.ps1 | iex"),
    ("posix", "codex", "curl -fsSL https://chatgpt.com/codex/install.sh | sh"),
    ("nt", "codex", 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"'),
    ("posix", "claude", "curl -fsSL https://claude.ai/install.sh | bash"),
    ("nt", "claude", "irm https://claude.ai/install.ps1 | iex"),
])
def test_each_system_gets_its_own_line_and_the_official_page(monkeypatch, name, provider, command):
    monkeypatch.setattr(providers, "os", SimpleNamespace(name=name))
    assert providers.provider_install(provider) == {"install_url": providers.PROVIDER_INSTALL[provider]["url"],
                                                    "install_command": command}


@pytest.mark.parametrize("provider", ["codex", "agy", "claude"])
def test_a_missing_program_says_how_to_install_it(monkeypatch, provider):
    monkeypatch.setattr(providers, "provider_executable", lambda _: None)
    check = onboarding.provider_check(provider)
    assert check["status"] == "missing" and "non bastano" in check["action"]
    assert {key: check[key] for key in ("install_url", "install_command")} == providers.provider_install(provider)
    message = chat.not_installed(provider)
    assert check["install_url"] in message and check["install_command"] in message and "non l’app o il sito" in message


@pytest.mark.parametrize(("name", "provider", "folder", "line"), [
    # The page of Codex gives the line that installs it for this too; the installer of agy stops when agy is there.
    ("posix", "codex", ".local/bin", "curl -fsSL https://chatgpt.com/codex/install.sh | sh"),
    ("nt", "codex", "Programs", 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"'),
    ("posix", "agy", "elsewhere", "agy update"),
    ("nt", "agy", "agy/bin", "agy update"),
    ("posix", "claude", "homebrew", "claude update"),
    # The installer of Claude Code leaves the PATH as it is: a new terminal may not find it by its name alone.
    ("posix", "claude", ".local/bin", "~/.local/bin/claude update"),
    ("nt", "claude", ".local/bin", '& "$HOME\\.local\\bin\\claude.exe" update'),
])
def test_an_old_program_gets_a_line_that_updates_it(tmp_path, monkeypatch, name, provider, folder, line):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setattr(providers, "os", SimpleNamespace(name=name))
    assert providers.provider_update(provider, str(tmp_path / folder / provider)) == {"update_command": line}


def test_the_check_of_an_old_program_carries_that_line(monkeypatch):
    monkeypatch.setattr(providers, "provider_executable", lambda _: "/opt/bin/agy")
    monkeypatch.setattr(onboarding, "_provider_probe", lambda *_, **__: SimpleNamespace(returncode=0, stdout="0.1", stderr=""))
    check = onboarding.provider_check("agy")
    assert (check["status"], check["update_command"]) == ("incompatible", "agy update")
    monkeypatch.setattr(providers, "provider_executable", lambda _: None)
    assert "update_command" not in onboarding.provider_check("agy")


def test_the_app_opens_every_install_page_of_the_engine():
    rust = (ROOT / "desktop/src-tauri/src/external.rs").read_text(encoding="utf-8")
    allowed = re.findall(r'"([^"]+)"', re.search(r"ALLOWED_HOSTS: &\[&str\] =\s*&\[(.*?)\];", rust, re.S)[1])
    for entry in providers.PROVIDER_INSTALL.values():
        url = urlsplit(entry["url"])
        assert url.scheme == "https" and url.hostname in allowed, entry["url"]


def test_the_windows_path_adds_what_the_registry_holds_now():
    found = providers.windows_search_path(
        r"C:\Windows;C:\old",
        [r"%SystemRoot%\System32;C:\Windows", r"%userprofile%\bin;;%UNKNOWN%\x"],
        [r"C:\known", r"C:\old"],
        {"SYSTEMROOT": r"C:\Windows", "USERPROFILE": r"C:\student"},
    )
    assert found.split(";") == [r"C:\Windows", r"C:\old", r"C:\Windows\System32", r"C:\student\bin", r"%UNKNOWN%\x", r"C:\known"]


def test_windows_reads_the_path_again_at_every_check(tmp_path, monkeypatch):
    """The app keeps the PATH it started with: an agent installed afterwards is found from the registry."""
    now = [r"C:\first"]
    environment = {"PATH": r"C:\inherited", "LOCALAPPDATA": str(tmp_path), "CODEX_INSTALL_DIR": str(tmp_path / "chosen")}
    monkeypatch.setattr(providers, "os", SimpleNamespace(name="nt", environ=environment, pathsep=";"))
    monkeypatch.setattr(providers, "_stored_windows_paths", lambda: list(now))
    path = providers.provider_environment()["PATH"].split(";")
    assert path[:2] == [r"C:\inherited", r"C:\first"]
    assert str(tmp_path / "chosen") in path and str(tmp_path / "Programs/OpenAI/Codex/bin") in path
    now.append(r"C:\just-installed")
    assert r"C:\just-installed" in providers.provider_environment()["PATH"].split(";")


def test_the_registry_gives_the_computer_and_the_user_path(monkeypatch):
    class Key:
        def __init__(self, value):
            self.value = value

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

    held = {("machine", r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment"): r"C:\Windows"}

    def open_key(root, key):
        if (root, key) not in held:
            raise FileNotFoundError(key)  # A user who never had a PATH of their own.
        return Key(held[root, key])

    registry = SimpleNamespace(HKEY_LOCAL_MACHINE="machine", HKEY_CURRENT_USER="user", OpenKey=open_key,
                               QueryValueEx=lambda key, name: (key.value, 2))
    monkeypatch.setitem(sys.modules, "winreg", registry)
    assert providers._stored_windows_paths() == [r"C:\Windows"]
    held["user", "Environment"] = r"%USERPROFILE%\bin"
    assert providers._stored_windows_paths() == [r"C:\Windows", r"%USERPROFILE%\bin"]
