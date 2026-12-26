export const install = {
  title: (name: string) => `Installa ${name}`,
  updateTitle: (name: string) => `Aggiorna ${name}`,
  notTheApp: (name: string) => `L'app e il sito di ${name} non bastano: MyNotes usa un programma a parte, che si installa con un comando.`,
  open: {
    mac: "Apri il Terminale: premi ⌘ e la barra spaziatrice, scrivi Terminale e premi Invio.",
    windows: "Apri PowerShell: premi il tasto Start, scrivi PowerShell e premi Invio.",
    linux: "Apri il Terminale: premi Ctrl+Alt+T, oppure cerca Terminale tra le applicazioni.",
  },
  copyLine: "Copia questa riga:",
  copy: "Copia",
  copied: "Copiata",
  copyFailed: "Non è stato possibile copiarla: selezionala e copiala a mano.",
  paste: {
    mac: "Incollala in quella finestra con ⌘V e premi Invio. Aspetta che abbia finito.",
    windows: "Incollala in quella finestra con Ctrl+V e premi Invio. Aspetta che abbia finito.",
    linux: "Incollala in quella finestra con Ctrl+Maiusc+V e premi Invio. Aspetta che abbia finito. Se risponde che «curl» non esiste, su Ubuntu o Debian scrivi prima sudo apt install curl; altrove installa curl con il gestore del tuo sistema.",
  },
  newWindow: {
    mac: (command: string) => `Chiudi quella finestra, aprine una nuova allo stesso modo, scrivi ${command} e premi Invio.`,
    windows: (command: string) => `Chiudi quella finestra, aprine una nuova allo stesso modo, scrivi ${command} e premi Invio.`,
    linux: (command: string) => `Chiudi quella finestra, aprine una nuova allo stesso modo, scrivi ${command} e premi Invio.`,
  },
  write: {
    mac: (command: string) => `In quella finestra scrivi ${command} e premi Invio.`,
    windows: (command: string) => `In quella finestra scrivi ${command} e premi Invio.`,
    linux: (command: string) => `In quella finestra scrivi ${command} e premi Invio.`,
  },
  choose: {
    agy: "Scegli di accedere con Google, poi completa nel browser.",
    codex: "Scegli «Sign in with ChatGPT», poi completa nel browser.",
    claude: "Torna in MyNotes: quando trova Claude Code compare il pulsante «Accedi». Premilo e completa nel browser.",
  },
  inBrowser: {
    agy: "Nel browser entra con il tuo account Google.",
    codex: "Nel browser entra con il tuo account ChatGPT.",
    claude: "Nel browser entra con l'account Claude che ha il tuo abbonamento.",
  },
  looking: "MyNotes ricontrolla da solo ogni pochi secondi.",
  stillMissing: {
    mac: "Hai finito e ancora non lo trova? Chiudi del tutto MyNotes (⌘Q) e riaprilo.",
    windows: "Hai finito e ancora non lo trova? Chiudi del tutto MyNotes (clic destro sulla sua icona vicino all'orologio, poi «Esci da MyNotes») e riaprilo.",
    linux: "Hai finito e ancora non lo trova? Chiudi del tutto MyNotes («Esci da MyNotes», dalla sua icona) e riaprilo.",
  },
  page: "Non funziona? Apri la pagina ufficiale",
  signInUnchecked: "L'accesso si fa una volta sola, con un comando. MyNotes non può controllarlo: se manca, te lo dice al primo messaggio.",
  howToSignIn: "Come accedere",
};
