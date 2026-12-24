"""One row, one sentence of an agent that stopped, and what the student is told. The sentences are the agents' own.

Read in Codex 0.179, Agy 1.6.4 and Claude Code 2.1.357, in the documentation of Claude Code, or in an answer to a
request for a model that does not exist. `requires a newer version` comes from public reports.
"""
import json
import subprocess

import pytest

from mynotes import providers
from mynotes.notes_outcome import cause
from mynotes.providers import ProviderRequest, RequestedModel

CODEX_GONE = "The 'gpt-5.9-terra' model is not supported when using Codex with a ChatGPT account."
SAID = [
    (CODEX_GONE, 'agent_unavailable'),
    ("The 'gpt-6.1-sol' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again.", 'agent_unavailable'),
    ('invalid model selection (--model "gemini-3-hydrogen-medium" --effort ""): model gemini-3-hydrogen-medium is not recognized as a known model or custom model in settings', 'agent_unavailable'),
    ('Claude Code 2.1.100 does not support this model; version 2.1.300 or newer is required', 'agent_unavailable'),
    ('Claude Opus is not available with the Claude Pro plan.', 'agent_unavailable'),
    ("You\u2019ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again at 3:45 PM.", 'quota_exhausted'),
    ('You hit your spend cap set in your workspace. Increase your spend cap to continue.', 'quota_exhausted'),
    ("You've hit your session limit \u00b7 resets 3:45pm (Europe/Rome)", 'quota_exhausted'),
    ("You've hit your weekly limit", 'quota_exhausted'),
    ("You've hit your Opus limit", 'quota_exhausted'),
    ("You've hit your team's shared budget", 'quota_exhausted'),
    ("You've reached your Fable limit for this week.", 'quota_exhausted'),
    ("You're out of extra usage", 'quota_exhausted'),
    ('Your org is out of usage \u00b7 contact your admin', 'quota_exhausted'),
    ('individual quota reached', 'quota_exhausted'),
    ('Your access token could not be refreshed. Please log out and sign in again.', 'sign_in_needed'),
    ('Login expired \u00b7 Please run /login', 'sign_in_needed'),
    ('You are currently not signed in.', 'sign_in_needed'),
    ('Unable to connect to API: SSL certificate verification failed', 'offline'),
    ('Our servers are experiencing high traffic right now, please try again in a minute.', 'offline'),
    ('Server is temporarily limiting requests (not your usage limit)', 'offline'),
    ('exceeded retry limit, last status: 429 Too Many Requests', 'offline'),
    ('Connection lost while your computer was asleep', 'computer_slept'),
    ('Prompt is too long', 'agent_error'),
    ('The model reached the output token limit', 'agent_error'),
    ("The response reached its maximum output token limit", 'agent_error'),
]


@pytest.mark.parametrize('said,code', SAID, ids=[said[:40] for said, _ in SAID])
def test_the_words_of_an_agent_say_why_it_stopped(said, code):
    assert cause(providers.failure_type(said)(said)) == code


def ask(tmp_path, monkeypatch, provider, code, stdout, stderr=''):
    monkeypatch.setattr(providers, 'provider_executable', lambda name, **_: '/synthetic/' + name)
    monkeypatch.setattr(providers, '_run_structured_worker', lambda command, *_: subprocess.CompletedProcess(command, code, stdout, stderr))
    request = ProviderRequest('OPS-L01', {}, {'transcript': 'Words'}, RequestedModel(provider, 'chosen', 'medium', 'standard'), run_dir=tmp_path)
    return providers.default_adapter(provider).generate(request)


def test_codex_without_the_model_is_not_a_generic_error(tmp_path, monkeypatch):
    events = [{'type': 'thread.started', 'thread_id': 'x'},
              {'type': 'item.completed', 'item': {'id': 'item_0', 'type': 'error', 'message': 'Model metadata for `gpt-5.9-terra` not found. Defaulting to fallback metadata; this can degrade performance and cause issues.'}},
              {'type': 'turn.started'}, {'type': 'error', 'message': CODEX_GONE}, {'type': 'turn.failed', 'error': {'message': CODEX_GONE}}]
    with pytest.raises(providers.ProviderError) as stopped:
        ask(tmp_path, monkeypatch, 'codex', 1, '\n'.join(map(json.dumps, events)), 'Reading additional input from stdin. Close stdin to start the turn.\n')
    assert cause(stopped.value) == 'agent_unavailable'
