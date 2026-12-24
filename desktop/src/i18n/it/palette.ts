import type { Messages } from "../en";
import { to } from "./to";

export const palette: Messages["palette"] = {
  title: "Riquadro dei comandi",
  open: "Apri il riquadro dei comandi",
  search: "Scrivi un comando o un corso",
  placeholder: "Cerca un comando…",
  results: "Comandi",
  empty: "Nessun comando corrisponde.",
  hint: "↑ ↓ per spostarti · Invio per eseguire · Esc per chiudere",
  groups: {
    actions: "Azioni",
    navigate: "Vai a",
    courses: "Word dei corsi",
    undo: "Annulla l'ultimo aggiornamento",
  },
  goTo: (place: string) => `Vai ${to(place)}`,
  settingsSection: (section: string) => `Impostazioni · ${section}`,
  recordNow: "Registra ora",
  stopRecording: "Ferma la registrazione",
  importAudio: "Importa audio o testi",
  scheduleLesson: "Programma una lezione",
  openCourseNotes: (course: string) => `Apri il Word del corso · ${course}`,
  undoLastUpdate: "Annulla l'ultimo aggiornamento…",
  undoFor: (course: string) => `Annulla l'ultimo aggiornamento · ${course}`,
  themeDark: "Passa al tema scuro",
  themeLight: "Passa al tema chiaro",
  back: "Tutti i comandi",
};
