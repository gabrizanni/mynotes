import type { Messages } from "../en";
import { plural } from "../plural";
import { to } from "./to";

const lessonWord = (lessons: string) => (/[,–-]/.test(lessons) ? `lezioni ${lessons}` : `lezione ${lessons}`);

export const assistant: Messages["assistant"] = {
  title: "Assistente AI",
  close: "Chiudi l'assistente",
  newConversation: "Nuova conversazione",
  context: (page: string) => `Contesto: ${page}`,
  suggestions: "Prova a chiedere",
  /** By page: `study` only reads, `act` also changes something. */
  prompts: {
    lesson: {
      study: ["Interrogami su questa lezione", "Spiegami questa lezione in cinque righe", "Cosa devo sapere delle lezioni di prima per capirla?"],
      act: ["Rendi più concisi gli appunti di questa lezione", "Annulla l'ultimo aggiornamento"],
    },
    course: {
      study: ["Interrogami su questo corso", "Fammi un ripasso delle ultime lezioni"],
      act: ["Prepara gli appunti dell'ultima lezione", "D'ora in poi mostra ogni passaggio dei calcoli", "Annulla l'ultimo aggiornamento"],
    },
    other: {
      study: ["Cosa mi resta da fare?", "Fammi un ripasso delle ultime lezioni"],
      act: ["Prepara gli appunti dell'ultima lezione", "Come collego il mio calendario?"],
    },
  },
  composerLabel: "Messaggio",
  composerPlaceholder: "Chiedi qualcosa sui tuoi corsi…",
  send: "Invia",
  stop: "Ferma",
  stopFailed: "La risposta non si è fermata: continua. Riprova.",
  conversationLabel: "Conversazione",
  you: "Tu",
  working: "Al lavoro…",
  stopped: "Fermato. Quello che era già scritto resta.",
  restoring: "Apro l'ultima conversazione…",
  codeLabel: "Codice",
  linkFailed: "La pagina non si è aperta nel browser.",
  openScreen: (name: string) => `Apri ${name}`,
  proposal: {
    record: (n: number, text: string, course: string) => plural("it", n, { one: `Registra 1 evento con «${text}» in ${course}`, other: `Registra ${n} eventi con «${text}» in ${course}` }),
    skip: (n: number, title: string) => plural("it", n, { one: `Non registrare «${title}» (1 evento)`, other: `Non registrare «${title}» (${n} eventi)` }),
    name: (title: string, n: number, course: string | null) => `${title} (${n}${course ? `, ora in ${course}` : ""})`,
    names: (names: readonly string[], more: number) => `${names.join(", ")}${more > 0 ? ` ${plural("it", more, { one: "e un altro nome", other: `e altri ${more} nomi` })}` : ""}. Anche i prossimi.`,
    skipMeans: "Tutti quelli con questo nome, anche i prossimi.",
    calendar: (label: string) => `Calendario: ${label}.`,
    noneWith: (text: string) => `Nessun evento in programma ha «${text}» nel titolo.`,
    noneCalled: (title: string) => `Nessun evento in programma si chiama «${title}».`,
    kept: "Hanno già il loro corso, oppure hai detto che non sono lezioni: restano come sono.",
    settled: "È già così: non c'è niente da fare.",
    changeMind: "Per cambiare: Impostazioni, Calendari.",
  },
  tool: {
    show: "Mostra il comando",
    hide: "Nascondi il comando",
    status: { running: "In corso", completed: "Fatto", failed: "Non riuscito", denied: "Non consentito nel pannello" },
    notes: (running: boolean, course: string, lessons: string | null) =>
      `${running ? "Preparo gli appunti" : "Appunti preparati"} per ${course}${lessons ? `, ${lessonWord(lessons)}` : ""}`,
    transcribe: (running: boolean, course: string, lesson: string) => `${running ? "Trascrivo" : "Trascritta"} ${course}, lezione ${lesson}`,
    instructions: (running: boolean) => (running ? "Carico le istruzioni di MyNotes" : "Istruzioni di MyNotes caricate"),
    check: (running: boolean) => (running ? "Controllo MyNotes" : "MyNotes controllato"),
    undo: (running: boolean, course: string) => `${running ? "Annullo" : "Annullato"} l'ultimo aggiornamento di ${course}`,
    calendar: (running: boolean) => (running ? "Sincronizzo i calendari" : "Calendari sincronizzati"),
    materials: (running: boolean) => (running ? "Cerco nei materiali del corso" : "Ho cercato nei materiali del corso"),
    search: (running: boolean) => (running ? "Cerco tra i file" : "Ho cercato tra i file"),
    command: (running: boolean) => (running ? "Eseguo un comando" : "Ho eseguito un comando"),
    read: (running: boolean, file: string) => `${running ? "Leggo" : "Letto"} ${file}`,
  },
  duration: {
    seconds: (count: number) => `${count} s`,
    minutes: (count: number) => `${count} min`,
  },
  errors: {
    quota: (name: string) => `Hai raggiunto il limite di utilizzo di ${name}. Riprova quando si azzera.`,
    auth: (name: string) => `Non sei più connesso ${to(name)}.`,
    network: "La connessione si è interrotta prima della fine della risposta.",
    timeout: "La risposta ci metteva troppo ed è stata fermata.",
    unavailable: (name: string) => `${name} non è installato su questo computer.`,
    interrupted: "MyNotes si è chiuso durante questa risposta.",
    busy: "Un'altra risposta è ancora in corso. Aspetta o fermala.",
    other: "L'assistente non è riuscito a finire questa risposta.",
  },
  fixes: { retry: "Riprova", signIn: "Accedi", settings: "Apri le Impostazioni" },
  answersOnly: (name: string) => `Qui ${name} può solo leggere e rispondere: non esegue comandi e non modifica nulla.`,
  unrestricted: (name: string) => `${name} lavora nella tua cartella di MyNotes. Può eseguire anche altri comandi, per esempio modificare o eliminare file, senza chiederti conferma.`,
  faintWarning: (name: string) => `${name} può leggere i tuoi file ed eliminare quelli di MyNotes senza chiedere.`,
  gotIt: "Ho capito",
  whatItCanDo: "Cosa può fare",
  footer: (assistantName: string, company: string) => `I messaggi vanno ${to(assistantName)} (${company}).`,
  handoff: {
    personalContentConflict: (course: string, lessons: string) =>
      `Le mie modifiche agli appunti del corso ${course} si sovrappongono ai nuovi appunti (${lessons}), che per questo non sono stati inseriti. Aiutami a inserirli senza perdere le mie modifiche.`,
    needsReview: (course: string, lessons: string) => `MyNotes dice che gli appunti (${lessons}) di ${course} vanno controllati. Aiutami a finirli.`,
  },
};
