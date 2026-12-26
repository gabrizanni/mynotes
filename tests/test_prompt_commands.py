"""Instructions given to the agents name only commands and options that exist."""
import argparse
from importlib.resources import files
import re

import pytest

from mynotes.cli import build_parser

PROMPTS = sorted(path.name for path in files("mynotes.resources").joinpath("prompts").iterdir() if path.name.endswith(".md"))


def _subcommands(parser):
    return next((action.choices for action in parser._actions if isinstance(action, argparse._SubParsersAction)), {})


def _problem(command):
    words = command.split()[1:]
    parser = build_parser()
    while words and words[0] in _subcommands(parser):
        parser = _subcommands(parser)[words.pop(0)]
    if parser.prog == build_parser().prog:
        return f"unknown command: {command}"
    unknown = [word for word in re.findall(r"--[a-z][a-z-]*", " ".join(words)) if word not in parser._option_string_actions]
    return f"{command}: unknown {unknown}" if unknown else None


@pytest.mark.parametrize("name", PROMPTS)
def test_every_quoted_command_exists(name):
    text = " ".join(files("mynotes.resources").joinpath("prompts", name).read_text(encoding="utf-8").split())
    commands = re.findall(r"`(mynotes [^`]+)`", text)
    assert [problem for command in commands if (problem := _problem(command))] == []


def test_the_check_notices_a_wrong_command():
    assert _problem("mynotes notes CODE --lesson-range 1") and _problem("mynotes nots CODE")
    assert _problem("mynotes notes CODE --resume BATCH_ID") is None
