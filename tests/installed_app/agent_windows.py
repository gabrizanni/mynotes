"""What answers in place of Claude Code in the walk: no request leaves the computer. `claude.exe` runs it (agent_windows.ps1)."""
import json
import re
import sys

FLAGS = ("--print --output-format --input-format --permission-mode --no-session-persistence --json-schema --append-system-prompt-file"
         " --add-dir --setting-sources --strict-mcp-config --tools --allowedTools --disallowedTools --model --effort --resume --verbose")
arguments = sys.argv[1:]


def say(value) -> None:
    sys.stdout.write(json.dumps(value) + "\n")
    sys.stdout.flush()


if "--version" in arguments:
    print("2.1.0 (Claude Code)")
elif "--help" in arguments:
    print("\n".join("  " + flag for flag in FLAGS.split()))
elif arguments[:2] == ["auth", "status"]:
    say({"loggedIn": True})
elif "--input-format" in arguments:  # The list of the models: it asks nothing of any of them.
    asked = json.loads(sys.stdin.readline())
    models = [{"value": "default", "displayName": "Default", "description": "Recommended"},
              {"value": "sonnet", "displayName": "Sonnet", "supportedEffortLevels": ["low", "medium", "high"]}]
    say({"type": "control_response", "response": {"subtype": "success", "request_id": asked["request_id"],
         "response": {"models": models, "account": {"type": "subscription", "subscriptionType": "pro"}}}})
elif "stream-json" in arguments:  # The assistant's panel.
    question = sys.stdin.buffer.read().decode("utf-8")
    words = "Sampling distributions describe how a statistic varies from sample to sample. È già tutto pronto."
    say({"type": "system", "subtype": "init", "session_id": "walk", "tools": ["Read"]})
    say({"type": "stream_event", "event": {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}}})
    for word in words.split(" "):
        say({"type": "stream_event", "event": {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": word + " "}}})
    say({"type": "assistant", "message": {"content": [{"type": "text", "text": words}]}})
    say({"type": "result", "subtype": "success", "is_error": False, "result": words, "session_id": "walk", "usage": {"input_tokens": len(question), "output_tokens": 5}})
else:
    request = sys.stdin.buffer.read().decode("utf-8")
    rows = []
    for index, lecture in enumerate(sorted(set(re.findall(r"\b[A-Z][A-Z0-9]*-L\d+\b", request + " ".join(arguments)))), 1):
        evidence = [f"T{index:03d}"]
        rows.append({"lecture_id": lecture, "notes": {"title": "Che cosa può fare ciascuno", "blocks": [
            {"kind": "paragraph", "text": "Il discorso chiede a ciascuno che cosa può fare per il proprio Paese: è un invito, non un ordine.", "evidence_ids": evidence},
            {"kind": "bullets", "items": ["Prima viene ciò che si dà.", "Poi ciò che si riceve."], "evidence_ids": evidence},
            {"kind": "recap", "text": "In breve: la domanda va rovesciata.", "evidence_ids": evidence}]}})
    say({"type": "result", "subtype": "success", "is_error": False, "model": "claude-sonnet-5", "usage": {},
         "structured_output": {"lessons": rows, "slides_not_explained": []}})
