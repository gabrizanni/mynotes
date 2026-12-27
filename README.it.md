# MyNotes

MyNotes trasforma le tue lezioni in appunti Word su cui studiare. Registra la lezione,
oppure aggiungi audio, trascrizione, slide e appunti a mano che hai già: MyNotes trascrive sul
tuo computer, fa scrivere gli appunti all'assistente AI che paghi già e li aggiunge al Word
del corso, uno solo per corso, con le formule modificabili e le tue modifiche conservate.

[English](README.md) | Italiano

## Installarlo su un Mac

Servono un Mac con Apple Silicon (M1 o successivo), macOS 14 o successivo, circa 5 GB liberi e
uno di questi assistenti con il suo abbonamento: **Codex**, **Antigravity** o **Claude Code**
(l'account Claude gratuito non lo comprende).

1. Scarica il `.dmg` dell'ultima versione da [Releases](https://github.com/gabrizanni/mynotes/releases).
2. Aprilo e trascina **MyNotes** in **Applicazioni**.
3. Apri l'app. La prima volta macOS la blocca, perché non è notarizzata da Apple: vai in
   **Impostazioni di Sistema → Privacy e sicurezza → Apri comunque**.
4. Rispondi a poche domande mentre MyNotes scarica e prepara da solo tutto il resto.

Hai già una versione precedente? Fai gli stessi tre passi, poi premi **Aggiorna ora**: corsi, registrazioni e
Word restano dove sono. [Installazione, aggiornamento e problemi](docs/INSTALL.it.md)

## Usarlo

1. Aggiungi un corso e, se ce l'hai, la cartella con le slide.
2. Registra la lezione, oppure aggiungi un audio o una trascrizione (TXT, MD, DOCX, PDF, SRT, VTT).
3. Premi **Crea gli appunti**. Prima di partire vedi le fonti e quante richieste userà.
4. Apri il Word. Puoi modificarlo: MyNotes conserva le tue modifiche e ogni aggiornamento si può annullare.

Una lezione dovrebbe richiedere circa dieci minuti e si ferma a venti. Più lezioni chieste
insieme sono scritte una alla volta, e ognuna conosce gli appunti di quelle prima. Se qualcosa si
ferma a metà, ciò che è già pagato resta, e MyNotes dice quanto costa continuare.

La guida completa, in italiano e inglese, è [docs/Guida.html](docs/Guida.html): è anche nel DMG
e funziona senza rete. Gli appunti possono sbagliare: confrontali con le slide.

## I tuoi dati

L'audio non esce mai dal computer. Per scrivere gli appunti, la trascrizione, le slide scelte e
le immagini pertinenti vanno all'assistente che hai scelto, alle sue condizioni. MyNotes non ha
account e non vede mai la tua password. Con **Segnala** puoi scrivere a chi lo sviluppa: la
segnalazione parte solo quando premi Invia, dopo che l'hai vista tutta. [Privacy](docs/PRIVACY.md) (in inglese)

## Altri sistemi

La stessa app, ancora in prova su computer veri. In [Releases](https://github.com/gabrizanni/mynotes/releases) scarica il file che finisce con:

- **Windows 11** (Intel o AMD): `.exe`. [Come si installa](docs/INSTALL.it.md#windows) · [Elenco delle prove](windows/PARITY.md)
- **Linux** (Intel o AMD): `.deb` per Ubuntu e Debian, `.AppImage` per gli altri. [Come si installa](docs/INSTALL.it.md#linux) · [Dettagli](docs/LINUX.md)

## Per chi sviluppa

Un solo motore in Python (`src/mynotes`) fa il lavoro; l'app in `desktop/` (Tauri 2, React) gli
parla con `mynotes serve`. Parti da [CONTRIBUTING.md](CONTRIBUTING.md), che elenca gli altri
documenti.

## Si usa a proprio rischio

MyNotes è un progetto personale, gratuito e open source (licenza MIT), ancora in pre-release e fornito
così com'è: può sbagliare e perdere dati, tieni una copia di ciò che conta. Chi la usa è responsabile
di avere il diritto di registrare e del rispetto del diritto d'autore su lezioni e materiali. Restano
ferme le responsabilità che la legge non consente di escludere. MyNotes non è affiliata a OpenAI,
Google, Anthropic, Apple o Microsoft né approvata da loro; i nomi dei prodotti sono marchi dei
rispettivi titolari.

[Licenza MIT](LICENSE) · [Licenze di terzi](THIRD_PARTY_NOTICES.md) · [Novità](docs/UPDATES.md)
