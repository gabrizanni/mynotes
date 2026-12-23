import type { LucideIcon } from "lucide-react";
import { useRef, useState } from "react";

import { DropZone } from "../../components";
import { useT } from "../../i18n";
import { isTauriRuntime } from "../../rpc/transports/tauri";
import { useActions } from "../../state";
import { pickFiles } from "../lesson/platform";
import { usePathDrop } from "./usePathDrop";

export interface PathDropZoneProps {
  title: string;
  body?: string;
  buttonLabel?: string;
  icon?: LucideIcon;
  multiple?: boolean;
  /** File types the native dialog offers, without the dot. */
  extensions?: readonly string[];
  /** Replaces the file dialog, e.g. with a folder picker. */
  onChoose?: () => void;
  onPaths: (paths: string[]) => void;
}

/**
 * A DropZone for the backend, which needs real paths: they come from the native dialog and from
 * Tauri's window-level drop. In a browser there are none, so the mock gets the file names.
 */
export function PathDropZone({ title, body, buttonLabel, icon, multiple = false, extensions = [], onChoose, onPaths }: PathDropZoneProps) {
  const t = useT();
  const actions = useActions();
  const inApp = isTauriRuntime();
  const root = useRef<HTMLDivElement>(null);
  const [picking, setPicking] = useState(false);

  const give = (paths: readonly string[]) => {
    if (paths.length > 0) onPaths(multiple ? [...paths] : paths.slice(0, 1));
  };
  // The drop reaches every listener of the window: only the zone the student sees on top takes it.
  const onTop = () => {
    const dialogs = document.querySelectorAll("dialog[open]");
    const front = dialogs[dialogs.length - 1];
    return !front || front.contains(root.current);
  };
  const dragging = usePathDrop((paths) => {
    if (onTop()) give(paths);
  }, inApp);

  const pick = async () => {
    if (picking) return;
    setPicking(true);
    try {
      give(await pickFiles({ title: buttonLabel ?? t.common.chooseFiles, multiple, extensions }));
    } catch {
      actions.ui.toast({ message: t.common.chooseError, tone: "danger" });
    } finally {
      setPicking(false);
    }
  };

  return (
    <div ref={root}>
      <DropZone
        title={title}
        body={body}
        buttonLabel={buttonLabel}
        icon={icon}
        multiple={multiple}
        accept={extensions.map((extension) => `.${extension}`).join(",") || undefined}
        dragging={dragging && onTop()}
        onChoose={onChoose ?? (inApp ? () => void pick() : undefined)}
        onFiles={(files) => {
          if (!inApp) give(files.map((file) => file.name));
        }}
      />
    </div>
  );
}
