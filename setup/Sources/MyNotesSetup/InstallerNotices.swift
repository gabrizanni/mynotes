import Foundation

/// What a successful installation still has to tell the user.
///
/// The installer scripts mark these lines with `MyNotes notice [code]:`; the rest of their output is
/// technical. An unknown code is shown as written, so a new notice is never lost.
enum InstallerNotices {
    static func texts(in output: String) -> [String] {
        var shown: [String] = []
        for line in output.split(whereSeparator: \.isNewline) {
            guard let match = line.firstMatch(of: #/MyNotes notice \[([a-z-]+)\]: (.+)/#) else { continue }
            let text = italian[String(match.1)] ?? String(match.2)
            if !shown.contains(text) { shown.append(text) }
        }
        return shown
    }

    private static let italian = [
        "recorder-unreadable": "Non ho potuto controllare il registratore già installato, quindi non l’ho aggiornato. Apri MyNotes Capture e controlla il suo stato.",
        "recorder-elsewhere": "Il registratore di questo Mac è collegato a un’altra cartella di lavoro. L’ho lasciato com’era, senza aggiornarlo.",
        "recorder-stopped": "Il registratore potrebbe essere rimasto spento. Apri MyNotes Capture e controlla che sia attivo prima della prossima lezione.",
        "recorder-moved": "La cartella di lavoro del registratore è stata spostata o eliminata. Riattiva MyNotes Capture da quella attuale.",
        "old-entries": "Una vecchia icona di MyNotes potrebbe comparire ancora in Applicazioni. Non è un problema per i tuoi appunti."
    ]
}
