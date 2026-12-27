import type { Messages } from "../en";
import { plural } from "../plural";

export const activity: Messages["activity"] = {
  title: "Attività",
  inProgress: "In corso",
  readyToTranscribe: "Pronte da trascrivere",
  toCheck: "Da controllare",
  history: "Cronologia",
  notesJobs: "Lavori sugli appunti",
  pauseAll: "Metti tutto in pausa",
  resumeAll: "Riprendi tutto",
  atTheSameTime: "Trascrizioni insieme",
  atTheSameTimeHint: "Più lavori insieme sono più rapidi ma impegnano di più il computer.",
  transcribeAll: (n: number) => plural("it", n, { one: "Trascrivila", other: `Trascrivile tutte (${n})` }),
  showAll: (n: number) => `Mostrale tutte (${n})`,
  askAll: {
    title: (n: number) => `Trascrivere ${n} registrazioni?`,
    body: "MyNotes le trascrive su questo computer, un po' alla volta. Per ogni lezione serve qualche minuto, quindi tante lezioni possono richiedere ore. Puoi metterle in pausa quando vuoi. Se te ne servono solo alcune, usa «Trascrivi» accanto a ciascuna.",
  },
  clearWaiting: "Svuota l'attesa",
  controls: "Coda di trascrizione",
  summary: ({ transcribing, writing, otherActive, waiting, toCheck }: { transcribing: number; writing: number; otherActive: number; waiting: number; toCheck: number }) => {
    const parts: string[] = [];
    if (transcribing > 0) parts.push(plural("it", transcribing, { one: "1 in trascrizione", other: `${transcribing} in trascrizione` }));
    if (writing > 0) parts.push(`${writing} in scrittura`);
    if (otherActive > 0) parts.push(`${otherActive} in corso`);
    if (waiting > 0) parts.push(`${waiting} in attesa`);
    if (toCheck > 0) parts.push(`${toCheck} da controllare`);
    return parts.length > 0 ? parts.join(" · ") : "Niente in attesa.";
  },
  paused: (waiting: number, finishing: number) => `In pausa · ${waiting} in attesa, ${finishing} in chiusura`,
  pausedBody: "I lavori già avviati finiscono. Gli altri ti aspettano.",
  count: (n: number) => String(n),
  live: {
    transcribing: "Il modello sta trascrivendo l'audio su questo computer",
    transcriptionHint: "Un'ora di lezione richiede in genere qualche minuto. Puoi continuare a usare MyNotes.",
    transcriptionHintProcessor: "Un'ora di lezione può richiedere da mezz'ora a due ore, secondo il computer. Puoi continuare a usare MyNotes.",
    checking: "Sto controllando le fonti della lezione",
    waitingOffice: "Aspetto LibreOffice, che serve a leggere le slide: si sta scaricando",
    writing: (assistant: string) => `${assistant} sta scrivendo gli appunti`,
    word: "Sto preparando il Word",
    elapsed: (time: string) => `da ${time}`,
    steps: { transcription: "Trascrizione", notes: "Appunti", word: "Word" },
  },
  position: (n: number) => (n === 1 ? "Prossima in coda" : `Numero ${n} in coda`),
  queued: "In attesa di un posto libero",
  stopping: "In arresto. L'audio resta salvato.",
  readyBody: "Non ancora trascritta.",
  noCourse: "Senza corso",
  reasons: {
    failed: "Trascrizione interrotta. L'audio è salvato.",
    interrupted: "Interrotta. Riprova riparte da dove si era fermata.",
    review: "Lunghe parti in silenzio. Controlla l'audio e riprova.",
    outdated: "L'audio è cambiato dopo la trascrizione.",
    waiting: "L'audio non è ancora pronto. Forse è in salvataggio.",
    archive: "Il salvataggio non è finito.",
  },
  /** Why a recording has no transcript, by the engine's code; Italian has its own words. */
  /** Why the whole queue waits: it goes on by itself. */
  holds: {
    MEMORY: "La coda aspetta che si liberi memoria: chiudi i programmi che non usi. Poi riparte da sola.",
    DISK_FULL: "Lo spazio sul disco non basta per la prossima registrazione: liberane un po' e la coda riparte da sola.",
    FOLDER_AWAY: "La cartella delle registrazioni non si apre: ricollega il disco, o rimettila dov'era. Poi la coda riparte da sola.",
    ENGINE_MISSING: "Il motore che trascrive non è completo su questo computer: controlla Trascrizione nelle Impostazioni. Poi la coda riparte da sola.",
  },
  causes: {
    AUDIO_EMPTY: "Il file audio è vuoto: copialo di nuovo dal registratore o dal telefono.",
    AUDIO_NOT_FINAL: "L'audio è ancora in salvataggio: aspetta che finisca.",
    AUDIO_DAMAGED: "Il file audio è incompleto o rovinato: copialo di nuovo dal registratore o dal telefono.",
    AUDIO_NOT_CONVERTED: "MyNotes non legge questo file. Riprova; se succede ancora, esportalo di nuovo in M4A o MP3.",
    AUDIO_CHANGED: "Il file audio è cambiato durante la trascrizione. Se lo stavi copiando, aspetta che finisca e riprova.",
    NO_SPEECH: "In questa registrazione non ci sono parole. Ascoltala: se la voce si sente, riprova.",
    INTERRUPTED: "La trascrizione si è interrotta prima della fine: riprova. L'audio è salvato.",
    ENGINE_TIMEOUT: "Il motore di trascrizione non ha risposto in tempo: riprova. L'audio è salvato.",
    ENGINE_FAILED: "Il motore di trascrizione si è fermato con un errore. Riprova; se succede ancora, controlla la Trascrizione nelle Impostazioni.",
    DISK_FULL: "Lo spazio sul disco è finito: liberane un po' e riprova. L'audio è salvato.",
    BUSY: "In attesa: altre trascrizioni occupano i posti liberi.",
    ENGINE_MISSING: "Il motore che trascrive non è completo su questo computer: controlla Trascrizione nelle Impostazioni, poi riprova. L'audio è al sicuro.",
    AUDIO_UNAVAILABLE: "Su questo computer non c'è un audio di questa lezione da trascrivere: aggiungilo, scaricalo dal cloud, oppure rimetti il file dov'era.",
    RECORDING_NOT_FOUND: "Questa registrazione non è più nella raccolta: aggiungila di nuovo.",
    SOURCE_SELECTION: "MyNotes non sta usando questo audio per la lezione: sceglilo, poi trascrivilo.",
    LESSON_STATE: "La lezione è rimossa, annullata o segnata come non registrata: rimettila dalla sua pagina, poi trascrivila.",
    COURSE_UNASSIGNED: "Questa registrazione non ha ancora un corso: sceglilo, poi trascrivila.",
    UNKNOWN_COURSE: "Il corso di questa registrazione non è più in MyNotes: scegline un altro.",
    DUPLICATE_LECTURE: "Un'altra registrazione ha il numero di questa lezione: scegli quale usare.",
    FILE_GONE: "Il file audio è stato spostato o eliminato mentre MyNotes lo leggeva. Rimettilo al suo posto e riprova.",
    NO_PERMISSION: "Il computer non lascia leggere o scrivere a MyNotes un file che gli serve. Controlla i permessi della cartella e riprova.",
    SAVING_ELSEWHERE: "Un'altra finestra di MyNotes sta salvando: riprova tra poco.",
    JOB_INTERRUPTED: "La trascrizione si è interrotta prima della fine: riprova. L'audio è salvato.",
    AMBIGUOUS_LEGACY_LECTURE: "Più file hanno il posto di questa lezione: aprila e scegli la registrazione da usare.",
    TRANSCRIPT_INVALID: "La trascrizione salvata è rovinata: trascrivi di nuovo la registrazione. L'audio è salvato.",
    TRANSCRIPT_UNREADABLE: "La trascrizione salvata non si legge: trascrivi di nuovo la registrazione. L'audio è salvato.",
    INVALID_TIMESTAMPS: "I tempi della trascrizione non corrispondono all'audio: riprova. L'audio è salvato.",
  },
  historyDone: (time: string) => `Trascritta in ${time}`,
  historyRemoved: "Tolta dalla coda. L'audio resta salvato.",
  actions: {
    remove: "Rimuovi",
    cancel: "Ferma",
    retry: "Riprova",
    restart: "Riprova da capo",
    recover: "Recupera",
    finish: "Completa il salvataggio",
    recreateText: "Ricrea la copia TXT",
    more: (lesson: string) => `Altre azioni per ${lesson}`,
    transcribe: "Trascrivi",
  },
  notes: {
    started: (time: string) => `Avviato ${time}`,
    finished: (time: string) => `Finito ${time}`,
    open: "Apri la lezione",
    stop: "Ferma",
    stopped: "Il lavoro si sta fermando. I progressi sono salvati.",
    empty: "Ancora nessun lavoro sugli appunti.",
  },
  done: {
    paused: "Trascrizione in pausa. I lavori avviati finiscono.",
    resumed: "Trascrizione ripresa.",
    parallel: (n: number) => plural("it", n, { one: "Una registrazione alla volta.", other: `${n} registrazioni in contemporanea.` }),
    enqueued: (n: number, skipped = 0) => {
      if (n === 0) return "Niente di nuovo da trascrivere: queste registrazioni sono già in coda o già trascritte.";
      const added = plural("it", n, { one: "1 registrazione aggiunta alla coda.", other: `${n} registrazioni aggiunte alla coda.` });
      return skipped > 0 ? `${added} ${plural("it", skipped, { one: "1 è rimasta fuori: non è pronta.", other: `${skipped} sono rimaste fuori: non sono pronte.` })}` : added;
    },
    cleared: "Registrazioni in attesa rimosse. L'audio resta salvato.",
    action: "Fatto.",
    saved: "Salvataggio completato.",
    textRecreated: "Copia TXT ricreata.",
  },
  failed: "Non è andata. Controlla che MyNotes sia attivo e riprova.",
  empty: "Niente da trascrivere.",
  emptyBody: "Le nuove registrazioni compaiono qui a fine lezione.",
  importAudio: "Importa una registrazione",
  loadError: "Impossibile leggere la coda di trascrizione. Riprova.",
};
