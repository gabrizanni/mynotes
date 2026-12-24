/**
 * What only a real machine has, made of small scripts: a speech engine, an agent and LibreOffice.
 * They come first on PATH, also `codex` and `agy`, so nothing here can reach a real account.
 * What the engine does with them is all its own.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Fixture } from "./engine";

/** It hears how long the audio is: a lesson of N seconds says VOCE<N>. */
const SPEECH = `
import json, sys, wave
from pathlib import Path
if sys.argv[1:2] != ["transcribe"]:
    print("argmax 1.0"); raise SystemExit(0)
option = lambda name: sys.argv[sys.argv.index(name) + 1]
with wave.open(option("--audio-path")) as audio:
    seconds = audio.getnframes() / audio.getframerate()
folder = Path(option("--report-path")); folder.mkdir(parents=True, exist_ok=True)
(folder / "report.json").write_text(json.dumps({"language": "it", "segments": [
    {"start": 0.0, "end": seconds, "text": f"La media del campione stima la media della popolazione VOCE{round(seconds)}."}]}))
`;

/** One paragraph a lesson, with the words it was given. \`agent-says\` next to bin, when there, is what it says instead of any answer. */
const AGENT = `
import json, re, sys
from pathlib import Path
root = Path(__file__).resolve().parents[1]
request = sys.stdin.read() + " ".join(sys.argv)
if "--version" in sys.argv:
    print("2.0.0 (Claude Code)"); raise SystemExit(0)
if "auth" in sys.argv[1:3]:
    print(json.dumps({"loggedIn": True})); raise SystemExit(0)
with (root / "agent-requests").open("a") as saved:
    saved.write(json.dumps(sys.argv[1:]) + "\\n" + request + "\\n=====\\n")
if (root / "agent-says").exists():
    print((root / "agent-says").read_text()); raise SystemExit(1)
rows = []
for index, lecture in enumerate(sorted(set(re.findall(r"\\b[A-Z][A-Z0-9]*-L\\d+\\b", request))), 1):
    heard = " ".join(sorted(set(re.findall(r"VOCE\\d+", request))))
    rows.append({"lecture_id": lecture, "notes": {"title": f"Lezione {int(lecture.split('-L')[1])}", "blocks": [
        {"kind": "paragraph", "text": f"La media del campione stima quella della popolazione {heard}.", "evidence_ids": [f"T{index:03d}"]},
        {"kind": "recap", "text": "In breve, la media campionaria."}]}})
print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "model": "claude-sonnet-5", "usage": {},
                  "structured_output": {"lessons": rows, "slides_not_explained": []}}))
`;

const OFFICE = `
import sys
from pathlib import Path
body = b"BT /F1 12 Tf 100 600 Td (Synthetic page) Tj ET"
objects = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
           b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
           b"<< /Length %d >>\\nstream\\n" % len(body) + body + b"\\nendstream", b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
data, offsets = b"%PDF-1.4\\n", []
for number, value in enumerate(objects, 1):
    offsets.append(len(data)); data += b"%d 0 obj\\n" % number + value + b"\\nendobj\\n"
start = len(data)
data += b"xref\\n0 6\\n0000000000 65535 f \\n" + b"".join(b"%010d 00000 n \\n" % value for value in offsets)
data += b"trailer << /Size 6 /Root 1 0 R >>\\nstartxref\\n%d\\n%%%%EOF" % start
(Path(sys.argv[sys.argv.index("--outdir") + 1]) / (Path(sys.argv[-1]).stem + ".pdf")).write_bytes(data)
`;

/** The files the engine looks for before it says that a model is there. */
const MODEL = `
import json, sys
from pathlib import Path
model, words = Path(sys.argv[1]) / "whisperkit" / "large-v3-v20240930_626MB", Path(sys.argv[1]) / "tokenizers"
for name in ("AudioEncoder", "TextDecoder", "MelSpectrogram"):
    (model / f"{name}.mlmodelc").mkdir(parents=True)
    (model / f"{name}.mlmodelc" / "weights").write_text("x")
words.mkdir()
for name in ("tokenizer.json", "tokenizer_config.json", "vocab.json"):
    (words / name).write_text("{}")
(words / "merges.txt").write_text("x")
`;

/** The machine of who can turn a recording into notes. Call it before the server starts. */
export function equip({ root, workspace, env, python }: Fixture): void {
  const script = (name: string, body: string) => {
    const path = join(root, "bin", name);
    writeFileSync(path, `#!${python} -I\n${body}`);
    chmodSync(path, 0o700);
  };
  script("argmax-cli", SPEECH);
  for (const agent of ["claude", "codex", "agy"]) script(agent, AGENT);
  script("soffice", OFFICE);
  env.MYNOTES_SOFFICE = join(root, "bin", "soffice");
  execFileSync(python, ["-I", "-c", MODEL, join(workspace, "local-models")], { env });
}


/** A Word file with a heading and these paragraphs. */
export function writeWord({ python }: Pick<Fixture, "python">, path: string, ...paragraphs: string[]): string {
  mkdirSync(dirname(path), { recursive: true });
  execFileSync(python, ["-I", "-c", "import sys\nfrom docx import Document\nword = Document()\nword.add_heading('I miei appunti', 1)\nfor text in sys.argv[2:]:\n    word.add_paragraph(text)\nword.save(sys.argv[1])", path, ...paragraphs]);
  return path;
}

/** The text of a Word file, a line for each paragraph. */
export function readWord({ python }: Pick<Fixture, "python">, path: string): string {
  return execFileSync(python, ["-I", "-X", "utf8", "-c", "import sys\nfrom docx import Document\nprint('\\n'.join(p.text for p in Document(sys.argv[1]).paragraphs))", path], { encoding: "utf8" });
}
