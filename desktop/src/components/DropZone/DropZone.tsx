import { FileAudio, type LucideIcon } from "lucide-react";
import { useId, useRef, useState, type DragEvent } from "react";

import { cx } from "../../design/cx";
import { useT } from "../../i18n";
import { Button } from "../Button";
import { Icon } from "../Icon";
import styles from "./DropZone.module.css";

export interface DropZoneProps {
  title: string;
  body?: string;
  /** e.g. "audio/*,.txt" */
  accept?: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  buttonLabel?: string;
  /** Glyph above the title; defaults to an audio file. */
  icon?: LucideIcon;
  /** Replaces the hidden file input, e.g. a native file or folder picker. */
  onChoose?: () => void;
  /** Something is being dragged over the window, when the page itself gets no drag events. */
  dragging?: boolean;
}

/** Drag-and-drop target whose keyboard path is the "Choose files" button. */
export function DropZone({ title, body, accept, multiple = true, onFiles, buttonLabel, icon = FileAudio, onChoose, dragging = false }: DropZoneProps) {
  const t = useT();
  const [over, setOver] = useState(false);
  const active = over || dragging;
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setOver(false);
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 0) onFiles(multiple ? files : files.slice(0, 1));
  };

  return (
    <div
      role="group"
      aria-labelledby={titleId}
      className={cx(styles.zone, active && styles.active)}
      onDragEnter={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragOver={(event) => event.preventDefault()}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={onDrop}
    >
      <Icon icon={icon} size={24} className={styles.icon} />
      <p className={styles.title} id={titleId}>
        {active ? t.common.dropRelease : title}
      </p>
      {body && <p className={styles.body}>{body}</p>}
      <div className={styles.actions}>
        <Button variant="outline" size="sm" onClick={() => (onChoose ? onChoose() : input.current?.click())}>
          {buttonLabel ?? t.common.chooseFiles}
        </Button>
      </div>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) onFiles(files);
          event.target.value = "";
        }}
      />
    </div>
  );
}
