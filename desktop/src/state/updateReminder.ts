/**
 * What the student answered to "MyNotes X is out", kept on this computer for that version alone: a
 * newer one starts again. "Later" brings the reminder back after 1 day, then 3, then every 7.
 */
export interface Reminder {
  readonly version: string;
  /** How many times it was put off. */
  readonly times: number;
  /** Quiet until then (epoch ms). */
  readonly until: number;
  readonly skipped: boolean;
  /** Its one system notification was asked for. */
  readonly notified: boolean;
}

export const REMINDER_KEY = "mynotes.update.reminder";
export const AUTO_KEY = "mynotes.update.auto";

const DAY_MS = 86_400_000;
const WAIT_DAYS = [1, 3, 7] as const;

export const reminderFor = (kept: Reminder | null, version: string): Reminder =>
  kept?.version === version ? kept : { version, times: 0, until: 0, skipped: false, notified: false };

/** Skipped, or put off and not due yet: no banner and no notification. */
export const isQuiet = (reminder: Reminder, now: number): boolean => reminder.skipped || now < reminder.until;

/** While it is quiet already, asking again does not make the next wait longer. */
export function putOff(reminder: Reminder, now: number): Reminder {
  if (now < reminder.until) return reminder;
  const days = WAIT_DAYS[Math.min(reminder.times, WAIT_DAYS.length - 1)] ?? 7;
  return { ...reminder, times: reminder.times + 1, until: now + days * DAY_MS };
}

function isReminder(value: unknown): value is Reminder {
  if (typeof value !== "object" || value === null) return false;
  const { version, times, until, skipped, notified } = value as Record<string, unknown>;
  return typeof version === "string" && typeof times === "number" && typeof until === "number" && typeof skipped === "boolean" && typeof notified === "boolean";
}

// Storage blocked or damaged: the defaults, and what the student says lasts for this session only.
export function readReminder(): Reminder | null {
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(REMINDER_KEY) ?? "null");
    return isReminder(kept) ? kept : null;
  } catch {
    return null;
  }
}

/** Tell the student of new versions: on, until they turn it off. */
export function readAuto(): boolean {
  try {
    return window.localStorage.getItem(AUTO_KEY) !== "off";
  } catch {
    return true;
  }
}

export function keep(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // As above.
  }
}
