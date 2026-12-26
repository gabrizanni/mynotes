import { plural } from "../plural";

const lessonWord = (lessons: string) => (/[,–-]/.test(lessons) ? `lessons ${lessons}` : `lesson ${lessons}`);

export const assistant = {
  title: "AI assistant",
  close: "Close assistant",
  newConversation: "New conversation",
  context: (page: string) => `Context: ${page}`,
  suggestions: "Try asking",
  /** By page: `study` only reads, `act` also changes something. */
  prompts: {
    lesson: {
      study: ["Quiz me on this lesson", "Explain this lesson in five lines", "What do I need from the earlier lessons to follow it?"],
      act: ["Make the notes of this lesson more concise", "Undo the last update"],
    },
    course: {
      study: ["Quiz me on this course", "Go over the last lessons with me"],
      act: ["Prepare the notes of the last lesson", "From now on show every calculation step", "Undo the last update"],
    },
    other: {
      study: ["What is left for me to do?", "Go over the last lessons with me"],
      act: ["Prepare the notes of the last lesson", "How do I connect my calendar?"],
    },
  },
  composerLabel: "Message",
  composerPlaceholder: "Ask about your courses…",
  send: "Send",
  stop: "Stop",
  stopFailed: "The reply couldn't be stopped: it goes on. Try again.",
  conversationLabel: "Conversation",
  you: "You",
  working: "Working…",
  stopped: "Stopped. What was written so far is kept.",
  restoring: "Opening your last conversation…",
  codeLabel: "Code",
  linkFailed: "The page didn't open in the browser.",
  /** A button under a reply that goes to a screen of the app. */
  openScreen: (name: string) => `Open ${name}`,
  /** A change to what a calendar records, that a reply proposes: the button says all of what it does. */
  proposal: {
    record: (n: number, text: string, course: string) => plural("en", n, { one: `Record 1 event with “${text}” in ${course}`, other: `Record ${n} events with “${text}” in ${course}` }),
    skip: (n: number, title: string) => plural("en", n, { one: `Don't record “${title}” (1 event)`, other: `Don't record “${title}” (${n} events)` }),
    /** `course`: the one they are in now. */
    name: (title: string, n: number, course: string | null) => `${title} (${n}${course ? `, now in ${course}` : ""})`,
    names: (names: readonly string[], more: number) => `${names.join(", ")}${more > 0 ? ` ${plural("en", more, { one: "and 1 more name", other: `and ${more} more names` })}` : ""}. The next ones too.`,
    skipMeans: "All those with this name, the next ones too.",
    calendar: (label: string) => `Calendar: ${label}.`,
    noneWith: (text: string) => `No upcoming event has “${text}” in its title.`,
    noneCalled: (title: string) => `No upcoming event is called “${title}”.`,
    kept: "They have a course of their own, or you said they aren't lessons: they stay as they are.",
    settled: "It's so already: there is nothing to do.",
    changeMind: "To change it: Settings, Calendars.",
  },
  tool: {
    show: "Show command",
    hide: "Hide command",
    status: { running: "Running", completed: "Done", failed: "Failed", denied: "Not allowed in the panel" },
    notes: (running: boolean, course: string, lessons: string | null) =>
      `${running ? "Preparing" : "Prepared"} notes for ${course}${lessons ? ` ${lessonWord(lessons)}` : ""}`,
    transcribe: (running: boolean, course: string, lesson: string) => `${running ? "Transcribing" : "Transcribed"} ${course} lesson ${lesson}`,
    instructions: (running: boolean): string => (running ? "Loading MyNotes instructions" : "Loaded MyNotes instructions"),
    check: (running: boolean): string => (running ? "Checking MyNotes" : "Checked MyNotes"),
    undo: (running: boolean, course: string) => `${running ? "Undoing" : "Undid"} the last update of ${course}`,
    calendar: (running: boolean): string => (running ? "Syncing calendars" : "Synced calendars"),
    materials: (running: boolean): string => (running ? "Searching the course materials" : "Searched the course materials"),
    search: (running: boolean): string => (running ? "Searching the files" : "Searched the files"),
    command: (running: boolean): string => (running ? "Running a command" : "Ran a command"),
    read: (running: boolean, file: string) => `${running ? "Reading" : "Read"} ${file}`,
  },
  duration: {
    seconds: (count: number) => `${count} s`,
    minutes: (count: number) => `${count} min`,
  },
  errors: {
    quota: (name: string) => `${name}'s usage limit is reached. Try again when it resets.`,
    auth: (name: string) => `You're signed out of ${name}.`,
    network: "The connection dropped before the reply finished.",
    timeout: "The reply took too long and was stopped.",
    unavailable: (name: string) => `${name} isn't installed on this computer.`,
    interrupted: "MyNotes closed during this reply.",
    busy: "Another reply is still running. Wait for it or stop it.",
    other: "The assistant couldn't finish this reply.",
  },
  fixes: { retry: "Try again", signIn: "Sign in", settings: "Open Settings" },
  /** The agent runs no command here (`answersOnly: true`). */
  answersOnly: (name: string) => `Here ${name} can only read and answer: it runs no commands and changes nothing.`,
  /** The agent's CLI does not keep it to MyNotes commands (`restrictedToMyNotes: false`). */
  unrestricted: (name: string) => `${name} works in your MyNotes folder. It can also run other commands there, such as changing or deleting files, without asking you first.`,
  faintWarning: (name: string) => `${name} can read your files and delete those of MyNotes without asking.`,
  gotIt: "Got it",
  /** Opens the same words again, once they have been read. */
  whatItCanDo: "What it can do",
  footer: (assistantName: string, company: string) => `Messages go to ${assistantName} (${company}).`,
  /** Messages other screens prefill (the student reads them, then presses Send). `lessons`: "Lesson 3", "Lessons 3 and 4". */
  handoff: {
    /** Generate notes, PERSONAL_CONTENT_CONFLICT (UX-SPEC §3). */
    personalContentConflict: (course: string, lessons: string) =>
      `My edits in the ${course} course Word overlap the new notes for ${lessons}, so those were left out. Help me bring them in without losing my edits.`,
    /** Generate notes, NEEDS_REVIEW and STOPPED. */
    needsReview: (course: string, lessons: string) => `MyNotes says the notes for ${lessons} of ${course} need a closer look. Help me finish them.`,
  },
};
