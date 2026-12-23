# MyNotes per Mac

MyNotes è un’app open source per lo studio su Mac Apple Silicon. Registra le lezioni con Capture, trascrive l’audio sul Mac e trasforma registrazioni, slide e appunti personali in dispense Word con formule modificabili.

Italiano | [English](README.md)

## Scarica MyNotes

**[Scarica MyNotes 0.4 per Apple Silicon](https://github.com/gabrizanni/mynotes/releases/download/v0.4.0/MyNotes-0.4.0-macOS-arm64.dmg)** · [Versione preliminare e checksum](https://github.com/gabrizanni/mynotes/releases/tag/v0.4.0) · [Tutte le versioni](https://github.com/gabrizanni/mynotes/releases)

MyNotes 0.4 è una versione preliminare pubblica per **Mac Apple Silicon (M1 o successivo) con macOS 14 o successivo**. Per il setup iniziale serve una connessione Internet. La generazione delle dispense con l’AI richiede accesso alla CLI di Codex, Antigravity (Agy) o Claude Code. Registrazione e trascrizione avvengono sul Mac.

1. Apri il file `.dmg` scaricato.
2. Trascina **MyNotes** in **Applicazioni**.
3. Apri **MyNotes**, segui il setup e seleziona **Apri chat esterna** nella barra laterale.

MyNotes apre l’agente scelto nel Terminale di macOS. [Novità della 0.4](docs/UPDATES.md#040--shared-chat-startup)

Il setup prepara Python, trascrizione locale e strumenti Word. Non devi installare prima Python, Homebrew o Xcode. Scegli Codex, Agy o Claude Code: se manca, MyNotes apre la guida ufficiale per installarlo e ti invita a ricontrollare. Accesso ed eventuale abbonamento dipendono dal provider.

Per Claude Code serve un piano abilitato oppure accesso API con crediti: l’account Claude Free non include la CLI, anche usando Haiku. [Piani Claude](https://claude.com/pricing).

### Se macOS blocca l’apertura

Questo candidato non è notarizzato da Apple e usa una firma ad-hoc. Dopo aver provato ad aprire MyNotes, vai in **Impostazioni di Sistema → Privacy e sicurezza**, scorri fino all’avviso sull’app bloccata, scegli **Apri comunque** e conferma **Apri**. Le etichette possono cambiare tra versioni macOS o sui Mac gestiti. [Guida Apple](https://support.apple.com/it-it/102445).

![Guida illustrata ad Apri comunque; schema, non screenshot](docs/images/open-anyway.it.svg)

[Installazione e problemi comuni](docs/INSTALL.it.md) · [Primo utilizzo](docs/ONBOARDING.md)

## La prima conversazione

Prima di aprire la chat scegli la lingua e, se vuoi, il modello nell’app: la scelta vale per chat e appunti. MyNotes si presenta brevemente e chiede il tuo background. Poi pone insieme due domande sul contesto del corso e sullo stile degli appunti; rispondi con un unico messaggio libero. Le preferenze del corso vengono salvate e riutilizzate nelle lezioni successive. Infine collega audio e materiali. Puoi trascinare i file nel Terminale. MyNotes propone `~/Documents/MyNotes` per registrazioni, materiali e dispense. Configurazione privata e database restano in Application Support. Puoi collegare cartelle esistenti senza spostarne i contenuti.

Parti con qualità **standard** e stile integrato. Le preferenze si cambiano quando servono; nomi dei modelli e livelli di ragionamento sono facoltativi.

Nella scheda MyNotes, **Aggiorna modelli** legge il catalogo della CLI dell’agente
scelto. Nuovi modelli ed effort compaiono senza una nuova versione di MyNotes,
quando il provider li espone alla CLI. I preset restano scorciatoie separate.
**Salva scelta** conserva la coppia per le prossime chat e generazioni.
[Dettagli del catalogo dinamico](docs/MODEL-CATALOG.md).

Per registrare, scrivi **“Ecco il calendario, configura le registrazioni.”** L’agente mostra le lezioni, chiede conferma della pianificazione e guida al permesso microfono e a una breve prova con riascolto. Capture resta disattivato finché non lo abiliti. Il test è completo quando il file audio è valido e confermi che si sente.

Capture registra anche a chat chiusa: il Mac deve essere acceso e sveglio, con il coperchio aperto. Salva gli audio senza generare automaticamente appunti. [Comandi e limiti di Capture](docs/CAPTURE.md).

Chiedi **“Prepara gli appunti della prima lezione usando questo audio e queste slide.”** L’agente prepara le fonti, genera e verifica gli appunti, poi aggiorna lo stesso Word definitivo con un backup di sicurezza. Puoi chiedere la modalità con anteprima oppure «annulla l’ultimo aggiornamento».

In seguito riapri MyNotes oppure usa:

```sh
mynotes          # agente scelto
mynotes codex
mynotes agy
mynotes claude
mynotes setup   # riapri il setup
mynotes doctor --json
```

## Dove vanno i tuoi dati

Registrazione e trascrizione avvengono sul Mac. La generazione può inviare testo della trascrizione, materiali selezionati e immagini rilevanti al provider AI attraverso la sua CLI. Si applicano account, permessi, politiche ed eventuali costi del provider. MyNotes non crea un proprio account e non salva le credenziali del provider nella configurazione dei corsi. [Privacy](docs/PRIVACY.md).

## Per sviluppatori

Una seconda app per macOS e Linux è in [`desktop/`](desktop/README.md), sullo stesso motore. Non ha ancora un installer pubblicato. [Note per Linux](docs/LINUX.md).

La versione per Windows 11 x64 è in collaudo. La [matrice di accettazione Windows](windows/PARITY.md) elenca le verifiche su app, installer e funzioni da completare prima della pubblicazione per PC Intel e AMD a 64 bit.

```sh
git clone https://github.com/gabrizanni/mynotes.git
cd mynotes
uv sync --locked
uv run pytest
uv run python scripts/check_public_tree.py
uv run python scripts/build_dmg.py
```

Gli strumenti di compilazione servono solo sul computer che crea il pacchetto. Il builder compila setup nativo, Capture ed eseguibile di trascrizione e include i file di runtime con versioni bloccate. L’utente installa il risultato compilato.

Il flusso abituale è `prepare → generate → update`; `build` e `publish` restano disponibili separatamente per la modalità con anteprima. Il sistema conserva provenienza delle fonti, usa contratti JSON per i candidati, crea formule Word modificabili e protegge la pubblicazione da modifiche concorrenti e lezioni duplicate. [Script](scripts/README.md) · [Verifiche effettuate e mancanti](docs/VALIDATION.md) · [Aggiornamenti e rollback](docs/UPDATES.md).

[Licenza MIT](LICENSE) · [Licenze di terze parti](THIRD_PARTY_NOTICES.md) · [Gabriele Zanni](https://github.com/gabrizanni)

## Flusso di sviluppo

[Contributing](CONTRIBUTING.md) · [Git and GitHub](docs/GIT_WORKFLOW.md)
