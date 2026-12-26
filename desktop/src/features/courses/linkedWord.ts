/** Which Word a course uses with the folder being linked (`course_word` of `course.link`). */
import type { Lang, Messages } from "../../i18n";
import type { CourseLink } from "../../rpc";

export interface LinkedWord {
  status: string;
  name: string;
  /** The student wrote in it after MyNotes did. */
  edited: boolean;
  /** Copies in the chosen folder that MyNotes does not use. */
  copies: number;
  /** Word or LibreOffice has it open now. */
  open: boolean;
  /** In Italian. */
  words: string | null;
}

export function linkedWord(result: Pick<CourseLink, "course_word">): LinkedWord | null {
  const word = result.course_word;
  if (!word) return null;
  return { status: word.status, name: word.path?.split(/[\\/]/).filter(Boolean).at(-1) ?? "", edited: word.edited_since === true, copies: word.also_here?.length ?? 0, open: word.open === true, words: word.message?.trim() || null };
}

/** The engine's own words in Italian, ours otherwise. */
export function linkedWordWords(t: Messages, lang: Lang, word: LinkedWord): string {
  const w = t.courses.files.courseWord;
  if (lang === "it" && word.words) return word.words;
  if (word.status === "CONTINUES") return w.CONTINUES(word.name);
  if (word.status === "RELINKED") return w.RELINKED(word.name, word.edited);
  if (word.status === "MISSING" || word.status === "NEEDS_SELECTION") return w[word.status];
  return word.status === "NOT_YET" ? w.NOT_YET(word.name) : w.IN_USE(word.name, word.copies);
}

/** What to say of the audio files that MyNotes does not read: a folder of those is not an empty one. */
export function unreadWords(t: Messages, unsupported: Readonly<Record<string, number>> | undefined): string | null {
  const counts = Object.values(unsupported ?? {});
  return counts.length > 0 ? t.courses.files.unread(counts.reduce((sum, count) => sum + count, 0), Object.keys(unsupported ?? {}).join(", ")) : null;
}
