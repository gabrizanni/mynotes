/**
 * Desktop bridges used by the course and lesson screens: open or reveal a file (Rust checks the
 * path first, paths.rs), pick files or a folder, copy text. Outside Tauri (browser, tests) the mock has no
 * files to open, so these report what they would do and never throw.
 */
import { isTauriRuntime } from "../../rpc/transports/tauri";

export type BridgeResult = "done" | "preview";

async function invokeCommand(command: "open_path" | "reveal_path", path: string): Promise<BridgeResult> {
  if (!isTauriRuntime()) return "preview";
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke(command, { path });
  return "done";
}

/** Opens a file with its default app (Word for .docx). Rejects when the path is refused. */
export function openPath(path: string): Promise<BridgeResult> {
  return invokeCommand("open_path", path);
}

/** Shows the file in Finder / Explorer / the file manager. */
export function revealPath(path: string): Promise<BridgeResult> {
  return invokeCommand("reveal_path", path);
}

/** Opens a web page named in a reply of the assistant in the browser. Rejects anything but http and https. */
export async function openWebPage(url: string): Promise<BridgeResult> {
  if (!isTauriRuntime()) return "preview";
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("open_web_link", { url });
  return "done";
}

/** A folder chosen in the native dialog; `null` when cancelled or outside the app. */
export async function pickFolder(title: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const chosen = await open({ directory: true, multiple: false, title });
  return typeof chosen === "string" ? chosen : null;
}

/** What Windows and Linux show next to the file name: a few types, not a line as long as the window. */
function typeNames(extensions: readonly string[]): string {
  const names = extensions.map((extension) => extension.toUpperCase());
  return names.length > 10 ? `${names.slice(0, 5).join(", ")}…` : names.join(", ");
}

/**
 * Real paths of the files chosen in the native dialog; empty when cancelled. Only for the app: a
 * page's `<input type="file">` hides the path, and the backend cannot find a file by its name.
 */
export async function pickFiles({ title, multiple, extensions }: { title: string; multiple: boolean; extensions: readonly string[] }): Promise<string[]> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  // On Linux the dialog tells `wav` from `WAV`, as many recorders write it, and hides what is not in the list.
  const shown = navigator.userAgent.includes("Linux") ? extensions.flatMap((extension) => [extension, extension.toUpperCase()]) : [...extensions];
  const chosen: string | string[] | null = await open({ directory: false, multiple, title, filters: [{ name: typeNames(extensions), extensions: shown }] });
  return chosen === null ? [] : Array.isArray(chosen) ? chosen : [chosen];
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** The provider is always named when data leaves the computer (UX-SPEC §5). */
export function assistantName(provider: string | null | undefined): string {
  if (provider === "codex") return "Codex";
  if (provider === "agy" || provider === "antigravity") return "Antigravity";
  return "Claude Code";
}
