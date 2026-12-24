"""What the documents promise exists: every command and option they quote, every page they link, every method of the contract."""
import argparse
import html
from pathlib import Path
import re

import pytest

from mynotes import serve
from mynotes.cli import build_parser

ROOT = Path(__file__).resolve().parents[1]
DOCUMENTS = [*ROOT.glob("*.md"), *(ROOT / "docs").glob("*.md"), ROOT / "docs/Guida.html",
             *(ROOT / name / "README.md" for name in ("scripts", "desktop", "examples", "integrations"))]
names = [path.relative_to(ROOT).as_posix() for path in DOCUMENTS]


def _subcommands(parser):
    return next((action.choices for action in parser._actions if isinstance(action, argparse._SubParsersAction)), {})


def _problem(parser, command):
    words = command.split("#")[0].split()[1:]
    if not words or words[0].startswith(("-", "<")):
        return None
    top = parser
    while words and words[0] in _subcommands(parser):
        parser = _subcommands(parser)[words.pop(0)]
    if parser is top or (words and _subcommands(parser) and re.fullmatch(r"[a-z-]+", words[0])):
        return f"unknown command: {command}"
    unknown = [word for word in re.findall(r"(?<!\S)--[a-z][a-z-]*", " ".join(words)) if word not in parser._option_string_actions]
    return f"{command}: unknown {unknown}" if unknown else None


@pytest.mark.parametrize("path", DOCUMENTS, ids=names)
def test_every_quoted_command_exists(path):
    text, parser = path.read_text(encoding="utf-8").replace("\\\n", " "), build_parser()
    blocks = re.findall(r"^```sh\n(.*?)^```", text, re.M | re.S)
    quoted = [line.strip() for block in blocks for line in block.splitlines()] + [" ".join(span.split()) for span in re.findall(r"`(mynotes [^`]+)`", text)]
    commands = [found[1] for line in quoted if (found := re.search(r"(?:^|\buv run )(mynotes .*)", line))]
    assert not [problem for command in commands if (problem := _problem(parser, command))]


def _anchors(path):
    text = path.read_text(encoding="utf-8")
    if path.suffix == ".html":
        return set(re.findall(r'\bid="([^"]+)"', text))
    titles = re.findall(r"^#+ (.+)$", re.sub(r"^```.*?^```", "", text, flags=re.M | re.S), re.M)
    return {re.sub(r"[^\w\- ]", "", re.sub(r"\]\([^)]*\)", "", title).lower()).strip().replace(" ", "-") for title in titles}


@pytest.mark.parametrize("path", DOCUMENTS, ids=names)
def test_every_link_leads_somewhere(path):
    text = path.read_text(encoding="utf-8")
    links = re.findall(r'href="([^"]+)"', text) if path.suffix == ".html" else re.findall(r"\]\(([^)\s]+)\)", text)
    missing = []
    for link in links:
        if re.match(r"[a-z]+:", link):
            continue
        name, _, anchor = html.unescape(link).partition("#")
        target = (path.parent / name).resolve() if name else path
        if not target.exists() or (anchor and anchor not in _anchors(target)):
            missing.append(link)
    assert not missing


def test_the_contract_lists_the_methods_of_the_server():
    rows = {}
    for line in (ROOT / "docs/SERVE.md").read_text(encoding="utf-8").split("\n## Methods\n")[1].splitlines():
        if match := re.match(r"\| `([\w.]+)` \| (\w+)[^|]* \| (.*?)(?<!\\) \| ", line):
            rows[match[1]] = (match[2], {name: not optional for name, optional in re.findall(r"`(\w+)`(\??): ", match[3])})
    assert rows == {row["name"]: (row["lane"], {field["name"]: bool(field.get("required")) for field in row["params"]}) for row in serve.method_table()}


def test_the_contract_lists_why_a_job_stopped():
    from mynotes.notes_outcome import CAUSES
    text = (ROOT / "docs/SERVE.md").read_text(encoding="utf-8")
    table = text.split("## Why a notes job stopped")[1].split("| `code` | When |")[1].split("\n\n")[0]
    assert set(re.findall(r"^\| `(\w+)` \|", table, re.M)) == set(CAUSES)


def test_the_contract_lists_why_a_calendar_cannot_be_read():
    from mynotes import capture_links
    errors = next(value for value in vars(capture_links).values() if isinstance(value, dict) and "INVALID_URL" in value)
    table = (ROOT / "docs/SERVE.md").read_text(encoding="utf-8").split("| `suggestedAction` | `code` |")[1].split("\n\n")[0]
    listed = {code: action for action, codes in re.findall(r"^\| `(\w+)` \| (.+) \|$", table, re.M) for code in re.findall(r"`([A-Z_]+)`", codes)}
    assert listed == {code: action for code, (_, _, action) in errors.items()}


def test_the_pages_the_agent_is_sent_to_are_installed():
    prompts = " ".join(path.read_text(encoding="utf-8") for path in (ROOT / "src/mynotes/resources/prompts").glob("*.md"))
    installer = (ROOT / "scripts/install-mynotes.sh").read_text(encoding="utf-8")
    pages = set(re.findall(r"docs/[\w.-]+\.md", prompts))
    assert pages and not [page for page in pages if not (ROOT / page).is_file() or f'"$version_dir/{page}"' not in installer]
