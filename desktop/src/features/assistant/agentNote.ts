/**
 * What the chosen agent can do here, told once: a box until the student presses "Got it", then one
 * click away. Kept by agent with the words that were read, so that new words are told again.
 */
import { useState } from "react";

import { catalogs, useT } from "../../i18n";
import type { AgentNote } from "../../components";

export type AgentNoteKind = "unrestricted" | "answersOnly";

const PREFIX = "mynotes.assistant-told.";

function read(agent: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + agent);
  } catch {
    return null;
  }
}

export function useAgentNote(agent: string, kind: AgentNoteKind | null): AgentNote | undefined {
  const t = useT();
  const [told, setTold] = useState<Readonly<Record<string, string>>>({});
  if (kind === null) return undefined;
  // In every language: a change of language is not news, a change of the words is.
  const words = Object.values(catalogs).map((messages) => messages.assistant[kind](agent)).join("\n");
  return {
    text: t.assistant[kind](agent),
    told: (told[agent] ?? read(agent)) === words,
    onTold: () => {
      setTold((before) => ({ ...before, [agent]: words }));
      try {
        window.localStorage.setItem(PREFIX + agent, words);
      } catch {
        // Storage blocked: told for this session only.
      }
    },
  };
}
