#!/usr/bin/env python3
"""What stands for Claude Code where no account is signed in: it answers with one paragraph a lesson, from the words it was given."""
import json
import re
import sys

if "--version" in sys.argv:
    print("2.0.0 (Claude Code)")
    raise SystemExit(0)
if "--help" in sys.argv:
    print("--print --output-format --permission-mode --no-session-persistence --json-schema --append-system-prompt-file --add-dir --setting-sources --strict-mcp-config --tools")
    raise SystemExit(0)
if "auth" in sys.argv[1:3]:
    print(json.dumps({"loggedIn": True}))
    raise SystemExit(0)
request = sys.stdin.read() + " ".join(sys.argv)
lessons = [{"lecture_id": lecture, "notes": {"title": "The inaugural address", "blocks": [
    {"kind": "paragraph", "evidence_ids": [f"T{index:03d}"],
     "text": "The speaker turns a question round: not what the country can do for its citizens, but what they can do for it."},
    {"kind": "recap", "text": "In short, a duty is asked of those who listen."}]}}
    for index, lecture in enumerate(sorted(set(re.findall(r"\b[A-Z][A-Z0-9]*-L\d+\b", request))), 1)]
print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "model": "claude-sonnet-5", "usage": {},
                  "structured_output": {"lessons": lessons, "slides_not_explained": []}}))
