/** "a Codex", "ad Antigravity": Italian adds a d before a name that starts with a. */
export const to = (name: string): string => `${/^[aàáâä]/i.test(name) ? "ad" : "a"} ${name}`;
