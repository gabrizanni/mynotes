import { CircleAlert, CircleCheck, Info, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cx } from "../../design/cx";
import { useT } from "../../i18n";
import { useTopModal } from "../Dialog";
import { Icon } from "../Icon";
import styles from "./Toast.module.css";

export type ToastTone = "neutral" | "success" | "warning" | "danger";

export interface ToastItem {
  id: string;
  message: string;
  tone: ToastTone;
  action?: { label: string; run: () => void };
}

const icons: Record<ToastTone, LucideIcon> = { neutral: Info, success: CircleCheck, warning: TriangleAlert, danger: CircleAlert };

/** How long a notice stays (UX-SPEC §4 Feedback). */
export const TOAST_MS = 6000;
/** An error, or a notice with a button: time to read it and to decide. */
export const LONG_TOAST_MS = 12_000;
/** After the student has been on it, or away, it does not go at once. */
export const TOAST_AGAIN_MS = 3000;
/** The same as `--duration-slow`, with which it fades. */
const FADE_MS = 320;

function ToastView({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: string) => void }) {
  const t = useT();
  // Under the pointer or the focus it stays: its button must not vanish while the student reaches for it.
  const [pointed, setPointed] = useState(false);
  const [focused, setFocused] = useState(false);
  const [away, setAway] = useState(() => document.visibilityState === "hidden");
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const look = () => setAway(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  const held = pointed || focused || away;
  const left = useRef(toast.tone === "danger" || toast.action ? LONG_TOAST_MS : TOAST_MS);
  useEffect(() => {
    if (held) return undefined;
    const from = Date.now();
    const fade = setTimeout(() => setLeaving(true), left.current);
    const gone = setTimeout(() => onDismiss(toast.id), left.current + FADE_MS);
    return () => {
      clearTimeout(fade);
      clearTimeout(gone);
      setLeaving(false);
      left.current = Math.max(TOAST_AGAIN_MS, left.current - (Date.now() - from));
    };
  }, [toast.id, held, onDismiss]);
  return (
    <div
      className={cx(styles.toast, styles[toast.tone], leaving && styles.leaving)}
      onPointerEnter={() => setPointed(true)}
      onPointerLeave={() => setPointed(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <Icon icon={icons[toast.tone]} size={20} className={styles.icon} />
      <p className={styles.message}>{toast.message}</p>
      {toast.action && (
        <button
          type="button"
          className={styles.action}
          onClick={() => {
            toast.action?.run();
            onDismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button type="button" className={styles.dismiss} aria-label={t.common.dismiss} onClick={() => onDismiss(toast.id)}>
        <Icon icon={X} size={16} />
      </button>
    </div>
  );
}

/**
 * Always mounted so screen readers hear new toasts (aria-live polite). It takes room under the page and
 * covers nothing. While a dialog or a sheet is open it moves inside, over it: anywhere else a notice is
 * behind the scrim, and its button cannot be clicked.
 */
export function ToastRegion({ toasts, onDismiss, inline = false }: { toasts: readonly ToastItem[]; onDismiss: (id: string) => void; inline?: boolean }) {
  const modal = useTopModal();
  const region = (
    <div className={inline ? undefined : modal ? styles.over : styles.region} role="status" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => (
        <ToastView key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
  return modal && !inline ? createPortal(region, modal) : region;
}
