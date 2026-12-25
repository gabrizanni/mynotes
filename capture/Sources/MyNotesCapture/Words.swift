import Foundation

/// What the menu and the notifications say. The titles and the reasons in `runtime.json` stay as they are: the engine and
/// the app look for them (`capture_outcome.py`), and say them in their own words.
enum Words {
    static let start = "Registra la lezione di adesso"
    static let stop = "Ferma e salva"
    static let pause = "Sospendi le registrazioni automatiche"
    static let resume = "Riprendi le registrazioni automatiche"
    static let test = "Prova il microfono (60 secondi)"
    static let sync = "Aggiorna il calendario"
    static let recover = "Recupera le registrazioni interrotte"
    static let permission = "Permesso del microfono…"
    static let folder = "Apri la cartella delle registrazioni"
    static let quit = "Esci dal registratore"
    static let starting = "Avvio…"

    private static let titles = [
        "Configuration error": "Impostazioni del registratore non leggibili",
        "Saving audio": "Salvo l’audio",
        "Capture disabled": "Registrazioni automatiche spente",
        "Capture paused": "Registrazioni automatiche sospese",
        "Recording failed": "La registrazione si è fermata",
        "Calendar needs attention": "Il calendario va controllato",
        "No pending lecture": "Nessuna lezione in arrivo",
        "State write failed": "Non riesco a salvare lo stato",
        "No lecture to start": "Nessuna lezione da registrare",
        "Recording could not start": "La registrazione non è partita",
        "Microphone test: REC": "Prova del microfono in corso",
        "Microphone test failed": "La prova del microfono non è riuscita",
        "Audio export failed": "L’audio non è stato salvato",
        "Recovery needs selection": "Una lezione ha più registrazioni interrotte",
        "Control response failed": "Non riesco a rispondere a MyNotes",
        "Calendar updated": "Calendario aggiornato",
        "Calendar update unavailable": "Il calendario non si è potuto aggiornare",
        "Pause change failed": "Non è cambiato nulla",
    ]
    private static let details = [
        "Keep Capture open until export finishes": "Lascia aperto il registratore finché non ha finito",
        "Enable through your MyNotes agent": "Accendile dalle Impostazioni di MyNotes",
        "Current recordings are not affected by pause": "Una registrazione già in corso continua",
        "Configure the timetable through your MyNotes agent": "Collega il calendario o aggiungi una lezione in MyNotes",
        "Only a lecture that is on now, or that starts within 30 minutes, can start from here":
            "Da qui parte solo una lezione in corso, o che comincia entro 30 minuti. Per le altre usa «Registra ora» in MyNotes",
        "Ask your agent to select a session ID": "Apri la lezione in MyNotes e recupera l’audio da lì",
        "No recording was captured within the scheduled window": "La lezione è finita e il registratore non era in funzione",
        "Latest timetable loaded": "Le lezioni sono quelle più recenti",
        "Check status through your agent": "Controlla il calendario in MyNotes",
        "Use your agent to inspect configuration": "Riprova, oppure cambialo dalle Impostazioni di MyNotes",
    ]
    /// Part of a reason, in the order in which they are looked for.
    private static let reasons = [
        ("Allow microphone access", "Dai a MyNotes il permesso di usare il microfono, da questo menu"),
        ("disk is full", "Lo spazio sul disco è finito: liberane un po’. L’audio è al sicuro e si salva da solo appena c’è posto"),
        ("No space left", "Lo spazio sul disco è finito: liberane un po’"),
        ("recorder stopped", "Il microfono si è staccato o ha smesso di funzionare: riprovo fino alla fine della lezione"),
        ("recorder did not start", "Il microfono non è partito: controlla che sia collegato"),
        ("Recorder unavailable", "Il microfono non è disponibile: controlla che sia collegato"),
        ("No recorded segments", "Dal microfono non è arrivato alcun suono"),
        ("recording is already active", "C’è già una registrazione in corso"),
        ("Existing recording retained", "Questa lezione ha già la sua registrazione"),
        ("being exported", "Sto ancora salvando l’audio di questa lezione"),
    ]
    private static let starts = [("Recording ", "Registro "), ("Next: ", "Prossima: "), ("Saved ", "Salvata "), ("Missed: ", "Non registrata: "), ("Could not start ", "Non è partita "),
                                 ("Stops at ", "Fino al "), ("Partial recording: ", "Solo una parte: "), ("Segments preserved: ", "L’audio registrato è al sicuro. ")]

    static func title(_ text: String) -> String { titles[text] ?? beginning(text) ?? text }

    static func detail(_ text: String) -> String {
        if let known = details[text] { return known }
        if let reason = reasons.first(where: { text.contains($0.0) })?.1 {
            // "Segments preserved: " and the lesson that failed come before the reason.
            let lesson = text.range(of: #"^[A-Z0-9]+-L\d+: "#, options: .regularExpression).map { String(text[$0]) } ?? ""
            return lesson + reason
        }
        return beginning(text) ?? text
    }

    private static func beginning(_ text: String) -> String? {
        starts.first { text.hasPrefix($0.0) }.map { $0.1 + text.dropFirst($0.0.count) }
    }
}
