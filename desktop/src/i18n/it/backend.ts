import type { Messages } from "../en";

export const backend: Messages["backend"] = {
  workspace: {
    codes: {
      SETTINGS_DAMAGED: {
        title: "Le impostazioni di MyNotes vanno riparate",
        body: "MyNotes non riesce a usare le sue impostazioni, ma ne ha tenuto una copia. Rimettila e ritrovi corsi e scelte. Lezioni, trascrizioni e Word non sono stati toccati.",
      },
      SETTINGS_LOST: {
        title: "Le impostazioni di MyNotes non ci sono più",
        body: "MyNotes non riesce a usare le sue impostazioni e non ne ha una copia. Riparti con impostazioni nuove e aggiungi i corsi con lo stesso nome: ritrovi le loro lezioni. Trascrizioni e Word non sono stati toccati.",
      },
      SETTINGS_NEWER: {
        title: "Aggiorna MyNotes per continuare",
        body: "Queste impostazioni sono state salvate da una versione più nuova di MyNotes. Aggiorna MyNotes su questo computer e riaprilo. Non è cambiato nulla.",
      },
      SETTINGS_UNREADABLE: {
        title: "MyNotes non può leggere le sue impostazioni",
        body: "Il computer non lascia leggere a MyNotes le sue impostazioni. Controlla i permessi della sua cartella e riprova. Non è cambiato nulla.",
      },
      WORKSPACE_GONE: {
        title: "La cartella di lavoro di MyNotes non c'è",
        body: "La cartella con impostazioni e lezioni non è più al suo posto. Se l'hai spostata o è nel Cestino, rimettila lì e riprova: ritrovi tutto com'era. MyNotes non ha cancellato nulla.",
      },
      WORKSPACE_UNREACHABLE: {
        title: "La cartella di lavoro di MyNotes non è collegata",
        body: "Impostazioni e lezioni sono su un disco o in un cloud che ora non è collegato. Collegalo e riprova. Non è andato perso nulla.",
      },
    },
    unknown: { title: "MyNotes non può ancora lavorare", body: "MyNotes non riesce a usare le sue impostazioni o la sua cartella di lavoro. Riprova; non è cambiato nulla." },
    still: "Ho riprovato: per ora non è cambiato niente.",
    failed: "Non ha funzionato. Non è cambiato nulla: riprova.",
    works: "MyNotes funziona di nuovo.",
    restore: "Ripristina le impostazioni",
    startSettings: "Riparti con impostazioni nuove",
    restored: {
      RESTORED: "Le tue impostazioni sono tornate, come nell'ultima copia.",
      RESET: "Le impostazioni nuove sono pronte: scegli l'assistente e aggiungi i corsi con lo stesso nome di prima.",
      ALREADY_FINE: "Le impostazioni sono a posto: non è cambiato nulla.",
    },
    createAsk: "Ricomincia con una cartella nuova…",
    createTitle: "Ricominciare con una cartella nuova?",
    createBody:
      "MyNotes crea una cartella di lavoro vuota nello stesso posto: scegli di nuovo l'assistente e aggiungi i corsi. I tuoi Word non vengono toccati. Se puoi ancora ritrovare la cartella di prima, annulla e rimettila al suo posto.",
    create: "Crea la cartella nuova",
    created: "La cartella nuova è pronta. Scegli l'assistente e aggiungi i corsi.",
  },
  update: {
    title: "Aggiorna MyNotes",
    missingTitle: "Reinstalla MyNotes",
    missingBody: "Su questo computer mancano i componenti con cui MyNotes trascrive e scrive gli appunti. Bastano pochi minuti, senza rifare le domande iniziali.",
    missingKept: "Corsi, lezioni, registrazioni e Word restano dove sono.",
    missingStart: "Reinstalla",
    missingRunning: "Installazione in corso. Lascia aperta questa finestra: MyNotes si apre da solo appena ha finito.",
    body: (installed: string, needed: string) => `Su questo computer c'è MyNotes ${installed}, ma questa app ha bisogno di MyNotes ${needed}.`,
    kept: "Corsi, lezioni, registrazioni e Word restano dove sono. Anche l'assistente che hai scelto resta lo stesso.",
    start: "Aggiorna ora",
    running: "Aggiornamento in corso. Lascia aperta questa finestra: MyNotes si apre da solo appena ha finito.",
  },
  oldApps: {
    body: (names: string) =>
      `Su questo Mac c'è ancora un'app di prima: ${names}. Non serve più: spostala nel Cestino, così non la apri al posto di questa. Corsi, registrazioni e Word non sono lì dentro.`,
    show: "Mostra nel Finder",
  },
  failure: {
    title: "MyNotes si è fermato",
    crashLoop: (count: number) =>
      `La parte di MyNotes che fa il lavoro si è fermata ${count} volte di seguito. Riprova; se continua a fermarsi, copia i dettagli per chi ti aiuta.`,
    mismatch: "Questa app e il MyNotes installato non corrispondono. Aggiorna MyNotes, poi riprova.",
    other: "MyNotes non è riuscito ad avviare la parte che fa il lavoro. Riprova; se non funziona, copia i dettagli per chi ti aiuta.",
    detailsLabel: "Ultimi messaggi di MyNotes",
    noDetails: "MyNotes non ha scritto nessun messaggio prima di fermarsi.",
    retry: "Riprova",
    copied: "Dettagli copiati",
    copyFailed: "La copia è stata bloccata: seleziona i dettagli e copiali a mano.",
  },
  crash: {
    title: "Questa finestra ha avuto un problema",
    body: "Registrazioni e appunti non sono toccati. Ricarica la finestra; se succede di nuovo, copia i dettagli.",
    reload: "Ricarica la finestra",
  },
};
