/** Modifier naming: ⌘ on macOS, Ctrl elsewhere (shortcut hints and handlers). */
export function isMac(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

/** The keys that record from anywhere, as Rust registers them (`RECORD_SHORTCUT` in lib.rs), in the order of each system. */
export function recordKeys(): string[] {
  return isMac() ? ["⌥", "⇧", "⌘", "R"] : ["Alt", "Shift", "R"];
}

export function recordShortcut(): string {
  return recordKeys().join(isMac() ? "" : "+");
}

export function shortcutLabel(key: string): string {
  return isMac() ? `⌘${key}` : `Ctrl+${key}`;
}
