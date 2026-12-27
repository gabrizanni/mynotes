import { isTauriRuntime } from "../rpc/transports/tauri";

/** In the app, Rust opens the page in the browser (https, known hosts); the preview uses a tab. */
export function openPage(url: string): void {
  if (!isTauriRuntime()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void import("../rpc/native").then(({ openExternal }) => openExternal(url)).catch(() => undefined);
}
