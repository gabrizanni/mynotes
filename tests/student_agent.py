#!/usr/bin/env python3
"""A stand-in for `agy`, `codex` and `claude`: the real adapters start it, no account is contacted.

It writes a line in $FAKE_AGENT/calls for each request, then does what $FAKE_AGENT/plan says:
one word per call, the last one repeated. `write` answers with the lessons it was asked for.
$FAKE_AGENT/asked has what each request said: its lessons, the earlier ones it could read, the slides already explained.
"""
import json
import os
from pathlib import Path
import re
import signal
import sys
import time

HOME = Path(os.environ['FAKE_AGENT'])
NAME = Path(sys.argv[0]).name
SAID = {'quota': 'RESOURCE_EXHAUSTED: You have reached your quota limit. Resets in 3h', 'login': 'You are not logged in. Please sign in.',
        'offline': 'dial tcp: lookup example.googleapis.com: no such host', 'internal': 'internal provider error'}


def lesson(lecture, turns, slides, *, words='', times=1):
    text = f'{words}The professor explains how {lecture} settles its orders, step by step, with the costs of each choice.'
    blocks = [{'kind': 'overview', 'items': ['Orders and costs']}, {'kind': 'heading', 'level': 3, 'text': 'Orders'}]
    blocks += [{'kind': 'paragraph', 'text': f'{text} Part {n}.', 'evidence_ids': turns} for n in range(1, times + 1)]
    blocks += [{'kind': 'paragraph', 'text': f'The slide {s} shows the same rule for {lecture}.', 'evidence_ids': [s]} for s in slides]
    return {'lecture_id': lecture, 'notes': {'title': f'Orders in {lecture}', 'blocks': [*blocks, {'kind': 'recap', 'text': f'Recap of {lecture}.'}]}}


def listed(ranges):
    """`S001-S003, S007` as four ids."""
    for part in ranges.split(', '):
        first, last = part.split('-') if '-' in part else (part, part)
        yield from (f'S{n:03d}' for n in range(int(first[1:]), int(last[1:]) + 1))


def code_of(lesson, settings):
    """An earlier lesson arrives as "lesson 2", never with the code of the course: that ended up in the notes."""
    word, number = lesson.split()
    assert word == 'lesson'
    return f"{settings['lessons'][0].rpartition('-L')[0]}-L{int(number):02d}"


def answer(prompt, mode):
    lines = prompt.splitlines()
    settings, index = (json.loads(lines[next(i for i, line in enumerate(lines) if line.startswith(title)) + 1]) for title in ('SETTINGS saved', 'SOURCE INDEX'))
    earlier = index.get('earlier_lessons_for_continuity_not_evidence', [])
    explained = [page for pages in settings.get('slides_explained_in_earlier_lessons', {}).values() for page in listed(pages)]
    with (HOME / 'asked').open('a') as log:
        log.write(json.dumps({'lessons': settings['lessons'], 'earlier': {code_of(row['lesson'], settings): ' '.join(row.get('passages', [])) for row in earlier},
                              'explained': explained, 'rule': 'what the student has just read' in prompt}) + '\n')
    files = [f'{folder}/{name}' for folder, names in (json.loads(lines[-1]).items() if lines[-1].startswith('{') else ()) for name in names]
    rows = [json.loads(line) for line in ([row for file in files for row in Path(file).read_text().splitlines()] or lines) if line.startswith('["')]
    turns, slides = (list(dict.fromkeys(row[0] for row in rows if row[0][0] == kind)) for kind in 'TS')
    slides, left = [s for s in slides if s not in explained], []
    if mode == 'half of the slides':
        slides, left = slides[:len(slides) // 2], slides[len(slides) // 2:]
    lessons = settings['lessons']
    words = settings.get('this_lesson', '')
    value = {'lessons': [lesson(lecture, [turns[min(n, len(turns) - 1)]], slides if n == 0 else [], words=words + ' ' if words else '',
                                times=400 if mode == 'huge' else 1) for n, lecture in enumerate(lessons)], 'slides_not_explained': left}
    if mode in {'one topic', 'one topic of the first'}:  # Every topic listed, one written, and it ends as if it had finished.
        for row in value['lessons'][:None if mode == 'one topic' else 1]:
            notes = row['notes']; notes['blocks'] = [{'kind': 'overview', 'items': [f'Topic {n}' for n in range(1, 11)]}, *notes['blocks'][1:3]]
    if mode == 'other lesson':
        for n, row in enumerate(value['lessons']):
            row['lecture_id'] = f'OTHER-L{n + 50}'
    if mode == 'empty lessons':
        value['lessons'] = []
    if mode == 'refusal':
        value['lessons'] = [{'lecture_id': lecture, 'notes': {'title': '', 'blocks': [{'kind': 'paragraph', 'text': 'I cannot help with that.'}]}} for lecture in lessons]
    return value


def linger(until=None, seconds=120):
    """Stay alive until told, but never longer than the tests: a job outlives a test run that is killed, and this would outlive it for hours."""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline and HOME.is_dir() and not (until and until.exists()):
        time.sleep(.02)


def event(value):
    print(json.dumps(value), flush=True)


def main():
    if 'login' in sys.argv or 'auth' in sys.argv:
        print('{"loggedIn": true}' if NAME == 'claude' else 'Logged in')
        return 0
    if '--version' in sys.argv or '--help' in sys.argv:
        print('9.9.9')
        return 0
    prompt = json.loads(sys.stdin.readline())['message']['content'] if NAME == 'agy' else sys.stdin.read()
    calls = HOME / 'calls'
    plan = (HOME / 'plan').read_text().split(',')
    with calls.open('a') as log:
        log.write(f'{NAME} {os.getpid()}\n')
    mode = plan[min(len(calls.read_text().splitlines()), len(plan)) - 1].strip()
    if NAME == 'agy':
        event({'event': 'init', 'conversation_id': 'one', 'init': {'model': 'fake'}})
    if mode in SAID or mode == 'said on stderr':
        said = SAID.get(mode, SAID['login'])
        if mode == 'said on stderr':
            print(said, file=sys.stderr)
        elif NAME == 'agy':
            event({'event': 'result', 'result': {'conversation_id': 'one', 'status': 'ERROR', 'error': said, 'response': ''}})
        elif NAME == 'codex':
            event({'type': 'turn.failed', 'error': {'message': said}})
        else:
            event({'type': 'result', 'subtype': 'error_during_execution', 'is_error': True, 'result': said})
        return 0 if (HOME / 'exit zero').exists() else 1
    if mode == 'endless' and NAME == 'agy':  # As Agy 1.6.4 does: the event has no words, its own record has them.
        import sqlite3
        one = '00000000-0000-4000-8000-000000000001'
        folder = Path.home() / '.gemini/antigravity-cli/conversations'
        folder.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(folder / f'{one}.db') as db:
            db.execute('CREATE TABLE IF NOT EXISTS steps (idx INTEGER, step_type INTEGER, step_payload BLOB)')
            db.execute('INSERT INTO steps VALUES (2, 17, ?)', (b'A response attempt was discarded because its combined reasoning and output exceeded the output token limit\n'
                                                              b'Please keep your reasoning and response shorter\nRetries remaining: 3',))
        event({'event': 'step_update', 'step_update': {'conversation_id': one, 'step_index': 1, 'state': 'ERROR', 'step_type': 'agent_response', 'usage': {'output_tokens': 262144}}})
        event({'event': 'step_update', 'step_update': {'conversation_id': one, 'step_index': 2, 'state': 'DONE', 'step_type': 'error_message', 'duration_seconds': 0}})
        time.sleep(600)  # It would write another one.
    if mode == 'loops' and NAME == 'agy':
        for _ in range(60):
            event({'event': 'step_update', 'step_update': {'conversation_id': 'one', 'step_index': 1, 'state': 'ACTIVE', 'step_type': 'agent_response', 'text_delta': 'The orders are settled step by step. '}})
        time.sleep(600)
    if mode == 'hang':
        linger()
    if mode == 'suicide':
        os.kill(os.getpid(), signal.SIGKILL)
    if mode == 'half':  # The model has begun, then the line drops.
        if NAME == 'agy':
            event({'event': 'step_update', 'step_update': {'conversation_id': 'one', 'step_index': 1, 'state': 'DONE', 'step_type': 'agent_response', 'text_delta': '{"lessons": [{'}})
        if NAME == 'codex':
            event({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': '{"lessons": [{'}})
        event({'event': 'result', 'result': {'status': 'ERROR', 'error': SAID['offline'], 'response': '{"lessons": [{'}} if NAME == 'agy' else
              {'type': 'turn.failed', 'error': {'message': SAID['offline']}} if NAME == 'codex' else
              {'type': 'result', 'is_error': True, 'result': SAID['offline'], 'structured_output': {'lessons': []}})
        return 1
    if mode == 'slow':
        (HOME / 'writing').touch()
        linger(HOME / 'finish')
        if not (HOME / 'finish').exists():
            return 1
    text = '' if mode == 'nothing' else 'Ecco gli appunti della lezione.' if mode == 'prose' else json.dumps(answer(prompt, mode))
    if mode == 'cut':
        text = text[:len(text) // 2]
    if NAME == 'agy':
        event({'event': 'step_update', 'step_update': {'conversation_id': 'one', 'step_index': 1, 'state': 'DONE', 'step_type': 'agent_response', 'text_delta': text[:40]}})
        event({'event': 'result', 'result': {'conversation_id': 'one', 'status': 'SUCCESS', 'response': text, 'usage': {'output_tokens': len(text) // 4}}})
    elif NAME == 'codex':
        Path(sys.argv[sys.argv.index('--output-last-message') + 1]).write_text(text)
        event({'type': 'item.completed', 'item': {'type': 'agent_message', 'text': text}})
        event({'type': 'turn.completed', 'usage': {'output_tokens': len(text) // 4}})
    else:
        try:
            value = json.loads(text)
        except ValueError:
            value = None
        print(json.dumps({'type': 'result', 'subtype': 'success', 'is_error': False, 'result': text, **({'structured_output': value} if value else {})}))
    if mode == 'lingers':
        (HOME / 'answered').touch()
        linger()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
