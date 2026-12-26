/**
 * The report a student sends with "Feedback": what is in it, and how the window's own errors are cleaned.
 * It is written here once, as text: the preview, Copy and Send all use that same text, and the
 * engine sends those bytes or none (src/mynotes/feedback.py, with the closed list of the fields). Pure; tested.
 */
import { z } from "zod";

import type { CollectedError } from "../../app/crashGuard";
import type { CallFailure } from "../../rpc/failures";
import type { Route } from "../../state/routes";
import { redactText } from "../settings/diagnostics";

export const KINDS = ["problem", "idea"] as const;
export type Kind = (typeof KINDS)[number];

export const TEXT_MAX = 5000;
export const EMAIL_MAX = 200;
/** The rule of `email` in feedback/lib/schema.json. */
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/;

export const emailFits = (email: string): boolean => email.trim() === "" || EMAIL.test(email.trim());

export interface Draft {
  kind: Kind;
  text: string;
  email: string;
}
export const EMPTY_DRAFT: Draft = { kind: "problem", text: "", email: "" };

export type Technical = Record<string, unknown>;

/** The random name of a report: the only thing that finds it again, to delete it. */
export interface Stamp {
  id: string;
  createdAt: string;
}

const seconds = (iso: string) => `${iso.slice(0, 19)}Z`;

export function newStamp(now = new Date()): Stamp {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { id, createdAt: seconds(now.toISOString()) };
}

export function writeReport({ id, createdAt, kind, text, email, technical }: Stamp & Draft & { technical: Technical | null }): string {
  return JSON.stringify({ schema: 1, id, createdAt, kind, text: text.trim(), email: email.trim() || null, technical }, null, 2);
}

/** Where the student is, in words of ours: never the course, the lesson or what they were looking for. */
export function screenOf(route: Route): string {
  switch (route.name) {
    case "course":
      return `course/${route.tab}`;
    case "settings":
      return `settings/${route.section}`;
    case "welcome":
    case "new-course":
      return `${route.name}/${route.step}`;
    case "today":
    case "calendar":
    case "courses":
    case "library":
    case "activity":
    case "lesson":
    case "gallery":
      return route.name;
  }
}

export interface ErrorRow {
  kind: CollectedError["kind"] | "call";
  name: string;
  code: string | null;
  message: string | null;
  where: string | null;
  at: string;
}

/** Errors of the browser itself: their message speaks of the code. Any other may repeat what the student wrote. */
const OF_THE_CODE = new Set(["TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError"]);
const MESSAGE_MAX = 200;
/** What is between quotes is a value: a property, a piece of a file. An apostrophe inside a word is not a quote. */
const QUOTED = /"[^"]*"|`[^`]*`|“[^”]*”|«[^»]*»|‘[^’]*’|(?<![\p{L}\p{N}])'(?:[^']|(?<=\p{L})'(?=\p{L}))*'(?!\p{L})/gu;
const LEFT_OPEN = /["`“”«»‘]|(?<![\p{L}\p{N}])'|'(?!\p{L})/u;

export function cleanMessage(message: string): string | null {
  const clean = redactText(message).replace(QUOTED, "…");
  const open = clean.search(LEFT_OPEN);
  return (open === -1 ? clean : `${clean.slice(0, open)}…`).slice(0, MESSAGE_MAX).trim() || null;
}

function errorRow({ kind, message, where, at }: CollectedError): ErrorRow {
  const [, name = "Error", rest = ""] = /^([A-Za-z][\w.$]{0,59}): ([\s\S]*)$/.exec(message) ?? [];
  return { kind, name: OF_THE_CODE.has(name) || /^[A-Z][A-Za-z]*Error$/.test(name) ? name : "Error", code: null, message: OF_THE_CODE.has(name) ? cleanMessage(rest) : null, where: where ?? null, at: seconds(at) };
}

/** The last things that went wrong in the window, the newest last. */
export function errorRows(errors: readonly CollectedError[], calls: readonly CallFailure[]): ErrorRow[] {
  const rows = [...errors.map(errorRow), ...calls.map(({ method, code, at }): ErrorRow => ({ kind: "call", name: method, code, message: null, where: null, at: seconds(at) }))];
  return rows.sort((a, b) => a.at.localeCompare(b.at)).slice(-10);
}

// What was typed and not sent yet, so that closing the window by mistake loses nothing.

const DRAFT_KEY = "mynotes.feedback.v1";
const draftSchema = z.object({ kind: z.enum(KINDS), text: z.string().max(TEXT_MAX), email: z.string().max(EMAIL_MAX) });

export function loadDraft(storage: Pick<Storage, "getItem"> | null): Draft {
  try {
    return draftSchema.parse(JSON.parse(storage?.getItem(DRAFT_KEY) ?? ""));
  } catch {
    return EMPTY_DRAFT;
  }
}

export function saveDraft(storage: Pick<Storage, "setItem"> | null, draft: Draft): void {
  try {
    storage?.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Storage full or blocked: the draft lasts as long as its window.
  }
}
