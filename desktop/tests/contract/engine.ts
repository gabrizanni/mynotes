/** The real `mynotes serve` on a temporary computer of its own: a private HOME, runtime folders and a PATH without agent CLIs. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createStdioTransport, type StdioTransport } from "./stdioTransport";

export const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function serveCheckout(): string {
  const explicit = process.env.MYNOTES_SERVE_REPO;
  if (explicit) return resolve(explicit);
  const repo = resolve(DESKTOP, "..");
  if (existsSync(join(repo, "src/mynotes/serve.py"))) return repo;
  throw new Error("No serve checkout: set MYNOTES_SERVE_REPO to a checkout that has `mynotes serve`.");
}

/** A 1-second silent 16 kHz mono WAV. */
export function silentWav(seconds = 1): Buffer {
  const rate = 16_000;
  const data = Buffer.alloc(rate * 2 * seconds);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** An hour old: import checks refuse files that may still be copying. */
export function writeRecording(path: string, seconds = 1): string {
  const settled = new Date(Date.now() - 3_600_000);
  writeFileSync(path, silentWav(seconds));
  utimesSync(path, settled, settled);
  return path;
}

export interface Fixture {
  root: string;
  workspace: string;
  env: NodeJS.ProcessEnv;
  python: string;
}

export function buildEnvironment(repo: string): Fixture {
  // The serve checkout's interpreter, resolved (and synced) with the developer's own uv setup.
  const python = execFileSync("uv", ["run", "--project", repo, "python", "-c", "import sys; print(sys.executable)"], {
    encoding: "utf8",
  }).trim();
  // Python resolves paths when indexing files; macOS aliases /var to /private/var.
  const root = realpathSync(mkdtempSync(join(tmpdir(), "mynotes-contract-")));
  // Not `home`: `/home/<name>/` reads as a personal path to the public-tree audit.
  const dirs = { home: join(root, "user-home"), bin: join(root, "bin"), workspace: join(root, "workspace"), recordings: join(root, "recordings") };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    HOME: dirs.home,
    USERPROFILE: dirs.home,
    PATH: [dirs.bin, "/usr/bin", "/bin"].join(":"),
    LANG: "C.UTF-8",
    MYNOTES_HOME: join(root, "runtime"),
    MYNOTES_CAPTURE_HOME: join(root, "capture-runtime"),
    MYNOTES_USER_HOME: dirs.home,
    MYNOTES_WORKSPACE: dirs.workspace,
    // Nobody listens there: no report of a test leaves this computer.
    MYNOTES_FEEDBACK_URL: "http://127.0.0.1:1/api/report",
    // Nor a search for a newer version: GitHub is never asked from a test.
    MYNOTES_UPDATE_URL: "http://127.0.0.1:1/releases",
    TMPDIR: tmpdir(),
  };
  execFileSync(python, ["-I", "-X", "utf8", "-m", "mynotes", "init", "--workspace", dirs.workspace], { env, stdio: "ignore" });
  for (const lesson of [1, 2]) writeRecording(join(dirs.recordings, `DEMO-L0${lesson}.wav`));
  return { root, workspace: dirs.workspace, env, python };
}

/** One `mynotes serve` on the fixture workspace, like one window of the app. */
export function startServer({ python, workspace, env }: Fixture): StdioTransport {
  return createStdioTransport({
    command: python,
    args: ["-I", "-X", "utf8", "-m", "mynotes", "serve", "--stdio", "--workspace", workspace],
    env,
    callTimeoutMs: 90_000,
  });
}
