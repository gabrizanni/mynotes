/** Results only an agent, a speech model or Word can make, written the way the engine writes them. */
import { execFileSync } from "node:child_process";

const SEEDS = {
  /** A finished speech recognition. Arguments: workspace, recording id, audio path. */
  transcript: `
import hashlib, json, sys
from pathlib import Path
from mynotes.asr import segments_digest, validate_transcript
workspace, recording, audio = sys.argv[1:]
folder = Path(workspace) / "runs" / "_recordings" / recording / "asr"
folder.mkdir(parents=True, exist_ok=True)
segments = [{"start_seconds": 0.0, "end_seconds": 1.0, "speaker": "UNKNOWN", "text": "Hello there."}]
issues = validate_transcript({"segments": segments}, 2.0)  # It also completes the segments.
if issues:
    raise SystemExit(f"the engine refuses the seeded transcript: {issues}")
(folder / "transcript.json").write_text(json.dumps({
    "status": "COMPLETED", "segments": segments, "segments_sha256": segments_digest(segments),
    "audio_sha256": hashlib.sha256(Path(audio).read_bytes()).hexdigest(), "audio_duration_seconds": 2.0,
}), encoding="utf-8")
(folder / "transcript.txt").write_text("[00:00:00–00:00:01] UNKNOWN: Hello there.\\n", encoding="utf-8")
`,
  /** Claude chosen, and never started. Argument: workspace. */
  provider: `
import sys
from mynotes.workspace import Workspace
def choose(config):
    config["providers"].update(configured={"claude": {}}, default="claude")
    return config
Workspace.from_value(sys.argv[1]).configuration_store().update(choose)
`,
  /** An empty Word file for each path. */
  notebook: `
import sys
from docx import Document
for path in sys.argv[1:]:
    Document().save(path)
`,
} as const;

export function plant({ python, env }: { python: string; env: NodeJS.ProcessEnv }, seed: keyof typeof SEEDS, ...args: string[]): void {
  execFileSync(python, ["-I", "-X", "utf8", "-c", SEEDS[seed], ...args], { env, stdio: "pipe" });
}
