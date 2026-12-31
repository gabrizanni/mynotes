# Installare, aggiornare, riparare

[English](INSTALL.md)

## Che cosa serve

- Uno di questi computer:
  - un Mac con Apple Silicon (M1 o successivo) e macOS 14 o successivo;
  - un PC con Windows 11 e processore Intel o AMD (non ARM);
  - un PC con Linux a 64 bit, Intel o AMD: Ubuntu 24.04 è il più provato.
- Circa 5 GB liberi la prima volta, 1 GB per un aggiornamento. Il primo download è di circa 1 GB sul
  Mac e di circa 2 GB su Windows e Linux. Su Windows l'installer è di circa 110 MB; il resto arriva al
  [primo avvio](#il-primo-avvio).
- Un assistente AI con il suo abbonamento: Codex, Antigravity o Claude Code. L'account Claude gratuito
  non comprende Claude Code. Se il programma dell'assistente manca, MyNotes ti guida a
  [installarlo](#installare-lassistente).

Non servono Python, Homebrew o Xcode. Su Windows e Linux MyNotes è ancora in prova: funziona, ma è
stato usato poco su computer veri.

## Scaricare il file giusto

Apri [Releases](https://github.com/gabrizanni/mynotes/releases) e prendi la versione più in alto, anche
se porta scritto *Pre-release*. In fondo alle sue novità, sotto **Assets**, scarica un solo file:

| Il tuo computer | Il nome del file finisce con |
| --- | --- |
| Mac | `.dmg` |
| Windows | `.exe` |
| Ubuntu, Debian, Linux Mint | `.deb` |
| Un altro Linux | `.AppImage` |

I file `.sha256` e **Source code** non ti servono.

## Prima installazione

### Mac

1. Apri il `.dmg` e trascina **MyNotes** in **Applicazioni**.
2. Apri MyNotes da **Applicazioni**. La prima volta macOS la blocca: chiudi l'avviso.
3. Apri **Impostazioni di Sistema → Privacy e sicurezza**, scendi fino all'avviso su MyNotes e
   scegli **Apri comunque**.

Succede perché l'app non è notarizzata da Apple. È un'eccezione solo per questa app: non spegnere le
protezioni di macOS. Un Mac gestito da una scuola o da un'azienda può non permetterlo.
[Guida di Apple](https://support.apple.com/it-it/102445)

![Apri comunque: un disegno, non una schermata](images/open-anyway.it.svg)

Se macOS dice che l'app è **danneggiata**, scarica di nuovo il DMG.

#### Oppure dal Terminale, senza avvisi

Apri il Terminale, incolla questa riga e premi Invio:

```sh
curl -fsSL https://mynotes-student.vercel.app/mac.sh | sh
```

Scarica l'ultima versione, controlla che il file sia quello pubblicato e mette MyNotes in Applicazioni. macOS non
chiede nulla perché per questa strada non controlla nulla: Apple non ha verificato MyNotes, ti fidi di chi la fa.
Prima puoi [leggere il comando](../site/mac.sh).

### Windows

1. Se il browser dice che il file non viene scaricato spesso, scegli di **mantenerlo**.
2. Apri il file `.exe` dalla cartella **Download**.
3. Se compare «PC protetto da Windows», premi **Ulteriori informazioni**, poi **Esegui comunque**.
4. Segui l'installazione. Alla fine MyNotes si apre; poi lo trovi nel menu Start.

L'avviso compare perché l'installazione non è firmata: scaricala solo dalla pagina qui sopra. Un PC
gestito da una scuola o da un'azienda può non permetterlo.

### Linux

- **File `.deb`:** apri la cartella dei download, premi con il tasto destro in un punto vuoto e scegli
  **Apri nel terminale**. Scrivi `sudo apt install ./` e, attaccato, il nome del file; poi premi Invio.
  La password che scrivi non si vede: è normale.
- **File `.AppImage`:** premi il file con il tasto destro, apri **Proprietà**, permetti di eseguirlo
  come programma, poi aprilo con un doppio clic.

### Il primo avvio

Scegli la lingua e l'assistente. **Continua** avvia il download; intanto rispondi alle altre domande.
MyNotes prepara da solo tutto quello che serve per registrare, trascrivere e creare il Word.

Se cade la rete o chiudi l'app, premi **Riprova**: riparte da dove era.

**Su Windows** in questo momento si scaricano il modello che trascrive (1,6 GB) e, se sul PC non c'è un
LibreOffice che funziona, LibreOffice (0,4 GB). Intanto puoi finire la configurazione e registrare. Senza il
modello le registrazioni aspettano di essere trascritte. Senza LibreOffice gli appunti si fanno lo stesso, ma
nessuno controlla l'impaginazione del Word e le slide fatte solo di immagini non si leggono. Se un download
non finisce, il pulsante per riprenderlo è in **Oggi**, in **Completa la configurazione**.

## Installare l'assistente

MyNotes scrive gli appunti con un **programma a parte** dell'assistente, che si installa con un comando:
la sua app e il suo sito non bastano. Quando non lo trova, mostra questi passaggi con il pulsante **Copia**.

1. Apri la finestra in cui si scrivono i comandi. Mac: premi ⌘ e la barra spaziatrice, scrivi
   Terminale, premi Invio. Windows: premi il tasto Start, scrivi PowerShell, premi Invio. Linux:
   premi Ctrl+Alt+T.
2. Incolla la riga del tuo assistente, premi Invio e aspetta che abbia finito.
3. Codex e Antigravity: chiudi quella finestra, aprine una nuova, scrivi la parola di **Accesso** e
   premi Invio. Claude Code: torna in MyNotes, che lo trova da solo, e premi **Accedi**. Nel Terminale la
   parola `claude` può non funzionare, perché il suo installer non cambia le impostazioni del Terminale.

| Assistente | Mac e Linux | Windows (PowerShell) | Accesso |
| --- | --- | --- | --- |
| [Codex](https://learn.chatgpt.com/docs/codex/cli) | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 \| iex"` | `codex`, poi Sign in with ChatGPT |
| [Antigravity](https://antigravity.google/docs/cli/) | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `irm https://antigravity.google/cli/install.ps1 \| iex` | `agy`, poi Google nel browser |
| [Claude Code](https://code.claude.com/docs/en/setup) | `curl -fsSL https://claude.ai/install.sh \| bash` | `irm https://claude.ai/install.ps1 \| iex` | **Accedi** in MyNotes, poi il tuo account nel browser |

Se MyNotes ti chiede di **aggiornare** l'assistente, ti dà un'altra riga da incollare: quella qui sopra
aggiorna Codex, ma non Antigravity.

MyNotes ricontrolla da solo. Se ancora non trova il programma, chiudi del tutto MyNotes (su Mac: ⌘Q;
su Windows: clic destro sulla sua icona vicino all'orologio, poi **Esci da MyNotes**) e riaprilo.

### Collegare l'assistente

Codex e Claude Code si collegano dal browser, con il pulsante **Accedi**. Antigravity si collega
solo dal Terminale: MyNotes mostra il comando da scrivere. Quell'accesso non può controllarlo da
solo: lo conferma la prima risposta. L'assistente si può cambiare nelle **Impostazioni**.

## Aggiornare

Dalla versione 0.5.7 MyNotes ti avvisa in alto nella finestra quando esce una versione nuova, e con una notifica
di sistema. **Aggiorna** la scarica e apre l'installer. Su Linux apre la pagina della versione: scarica lì il `.deb` o
l'AppImage. **Più tardi** te lo
ricorda dopo un giorno, poi dopo tre, poi ogni settimana; **Salta questa versione** ferma i promemoria per quella.
Puoi anche cercare tu: **Impostazioni → Generale → Cerca aggiornamenti**.

La versione nuova si installa sopra quella che hai: non disinstallare niente. Corsi, lezioni,
registrazioni, Word e assistente scelto restano come sono.

1. Finisci le registrazioni in corso e chiudi del tutto MyNotes: chiudere la finestra non basta. Mac:
   premi ⌘Q. Linux: clic destro sulla sua icona vicino all'orologio, poi **Esci da MyNotes**. Windows: ti
   propone di chiuderlo l'installer.
2. [Scarica il file](#scaricare-il-file-giusto) della versione nuova e installalo come la prima volta.
   Sul Mac trascinala nella cartella dove sta quella vecchia, altrimenti ne avrai due, e scegli
   **Sostituisci**: il tuo lavoro non è dentro l'app.
3. Apri MyNotes. Se ti dice quale versione ha trovato e quale le serve, premi **Aggiorna ora** e
   lascia aperta la finestra.

Un aggiornamento non ferma mai una registrazione: se ce n'è una in corso chiede di riprovare dopo. Su
Mac e Linux, se si interrompe, resta in uso la versione che avevi finché la nuova non ha superato i
controlli.

**Se sul Mac avevi la 0.4** e la vecchia app è in un'altra cartella, resta lì: MyNotes la nomina e la
mostra nel Finder. Spostala nel Cestino, altrimenti puoi aprirla per sbaglio: ti proporrebbe di
rimettere la sua versione.

## Disinstallare

La registrazione automatica aggiunge un'attività che parte quando accedi al computer.

- **Windows:** **Impostazioni → App → App installate → MyNotes → Disinstalla**. Se MyNotes è aperto, ti
  propone di chiuderlo. Disinstallando si tolgono anche quell'attività e, se li aveva scaricati MyNotes, il
  modello che trascrive e LibreOffice.
- **Mac e Linux:** prima spegni **Impostazioni → Registrazione → Registra in automatico le lezioni in programma**,
  che toglie l'attività: cancellare l'app non basta. Poi chiudi MyNotes e spostalo nel Cestino (Mac), oppure
  `sudo apt remove my-notes` (pacchetto `.deb`) o cancella il file `.AppImage`.

Corsi, registrazioni e Word restano sul computer: se non ti servono più, cancellali a mano.

## Se qualcosa non funziona

| Che cosa vedi | Che cosa fare |
| --- | --- |
| Configurazione in pausa | Leggi il motivo (rete, spazio, permessi, una registrazione in corso), sistemalo e premi **Riprova**. |
| L'assistente non è pronto | **Impostazioni → Assistente AI**: accedi o aggiornalo, poi **Controlla di nuovo**. |
| Il microfono è spento | Mac: **Impostazioni di Sistema → Privacy e sicurezza → Microfono**, attiva **MyNotes Capture**. Windows: **Impostazioni → Privacy e sicurezza → Microfono**, attiva anche **Consenti alle app desktop di accedere al microfono**. Poi ripeti la prova e ascoltala. |
| Altro | **Impostazioni → Diagnostica** controlla ogni parte e dice che cosa manca. **Copia il resoconto** toglie le cartelle personali e i link dei calendari. |

## Dal Terminale

La configurazione aggiunge anche il comando `mynotes`. Apri una nuova finestra del Terminale, poi:

```sh
mynotes doctor --json    # che cosa è installato e che cosa manca
mynotes chat             # parla con l'assistente dei tuoi corsi
mynotes --help
```

[Elenco dei comandi](GENERATION.md) · [Linux](LINUX.md) · [Novità e ritorno alla versione precedente](UPDATES.md) (in inglese)
