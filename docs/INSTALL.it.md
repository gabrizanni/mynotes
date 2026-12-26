# Installare, aggiornare, riparare

[English](INSTALL.md)

## Che cosa serve

- Un Mac con Apple Silicon (M1 o successivo) e macOS 14 o successivo.
- Circa 5 GB liberi la prima volta, 1 GB per un aggiornamento. Il primo download è di circa 1 GB.
- Un assistente AI, installato come **programma da Terminale** e collegato al tuo account. La sua
  app o il sito non bastano. L'account Claude gratuito non comprende Claude Code.

Non servono Python, Homebrew o Xcode.

## Installare l'assistente

MyNotes mostra questi passaggi, con il pulsante **Copia**, quando non trova il programma.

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

MyNotes ricontrolla da solo. Se ancora non trova il programma, chiudi del tutto MyNotes (su
Windows: clic destro sulla sua icona vicino all'orologio, poi **Esci da MyNotes**) e riaprilo.

Su Windows 11 e Linux MyNotes è ancora in prova su computer veri: se una [release](https://github.com/gabrizanni/mynotes/releases) contiene un pacchetto da
provare, la sua pagina dice come installarlo. [Windows](https://github.com/gabrizanni/mynotes/blob/main/windows/PARITY.md) · [Linux](LINUX.md) (in inglese)

## Prima installazione

1. Scarica il `.dmg` da [Releases](https://github.com/gabrizanni/mynotes/releases).
2. Aprilo e trascina **MyNotes** in **Applicazioni**.
3. Aprilo da lì. Se macOS lo blocca, leggi sotto.
4. Scegli la lingua e l'assistente. **Continua** avvia il download; intanto rispondi alle altre
   domande. MyNotes installa il suo Python privato, il registratore, il modello vocale e
   LibreOffice, poi prova una trascrizione e un Word.

Se cade la rete o chiudi l'app, premi **Riprova**: riparte da dove era.

### Se macOS blocca l'app

L'app non è notarizzata da Apple. Prova ad aprirla una volta, poi vai in **Impostazioni di
Sistema → Privacy e sicurezza**, trova l'avviso su MyNotes e scegli **Apri comunque**. È
un'eccezione solo per questa app: non spegnere le protezioni di macOS. Un Mac gestito da una
scuola o da un'azienda può non permetterlo. [Guida di Apple](https://support.apple.com/it-it/102445)

![Apri comunque: un disegno, non una schermata](images/open-anyway.it.svg)

Se macOS dice che l'app è **danneggiata**, scarica di nuovo il DMG.

### Collegare l'assistente

Codex e Claude Code si collegano dal browser, con il pulsante **Accedi**. Antigravity si collega
solo dal Terminale: MyNotes mostra il comando da scrivere. Quell'accesso non può controllarlo da
solo: lo conferma la prima risposta. L'assistente si può cambiare nelle **Impostazioni**.

## Aggiornare dalla 0.4

1. Finisci le registrazioni in corso ed esci dalla vecchia MyNotes con ⌘Q: chiudere la finestra non basta.
2. Trascina la nuova **MyNotes** in **Applicazioni**. Se il Mac lo chiede, scegli **Sostituisci**:
   il tuo lavoro non è dentro l'app. Poi aprila.
3. Ti dice quale versione ha trovato e quale le serve. Premi **Aggiorna ora** e lascia aperta la
   finestra.

Corsi, lezioni, registrazioni, Word e assistente scelto restano come sono. Un aggiornamento non
ferma mai una registrazione: se ce n'è una in corso chiede di riprovare dopo. Se si interrompe,
resta in uso la versione che avevi finché la nuova non ha superato i controlli.

Una vecchia app in un'altra cartella resta lì: MyNotes la nomina e la mostra nel Finder. Spostala
nel Cestino, altrimenti puoi aprirla per sbaglio: ti proporrebbe di rimettere la sua versione.

## Se qualcosa non funziona

| Che cosa vedi | Che cosa fare |
| --- | --- |
| Configurazione in pausa | Leggi il motivo (rete, spazio, permessi, una registrazione in corso), sistemalo e premi **Riprova**. |
| L'assistente non è pronto | **Impostazioni → Assistente AI**: accedi o aggiornalo, poi **Verifica di nuovo**. |
| Il microfono è spento | **Impostazioni di Sistema → Privacy e sicurezza → Microfono**: attiva **MyNotes Capture**, poi ripeti la prova e ascoltala. |
| Altro | **Impostazioni → Diagnostica** controlla ogni parte e dice che cosa manca. **Copia il resoconto** toglie le cartelle personali e i link dei calendari. |

## Dal Terminale

La configurazione aggiunge anche il comando `mynotes`. Apri una nuova finestra del Terminale, poi:

```sh
mynotes doctor --json    # che cosa è installato e che cosa manca
mynotes chat             # parla con l'assistente dei tuoi corsi
mynotes --help
```

[Elenco dei comandi](GENERATION.md) · [Linux](LINUX.md) · [Novità e ritorno alla versione precedente](UPDATES.md) (in inglese)
