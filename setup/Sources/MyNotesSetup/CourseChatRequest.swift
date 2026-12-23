import Foundation

/// What the app asks the chat to do: the app itself never writes a course.
enum CourseChatRequest {
    /// The revision is read before the profile, so a change made in between is refused rather than lost.
    /// Course preferences live in the same record: saving them changes the course revision too.
    static func edit(_ code: String) -> String {
        [
            "Vorrei modificare il profilo del corso \(code).",
            "Leggi prima la revisione del corso, cioè il valore di \(code) in courseRevisions di mynotes config show --json, poi il profilo attuale con mynotes transcription-queue course-profile --course \(code), e chiedimi cosa desidero cambiare.",
            "Applica solo le modifiche che richiedo per questo codice.",
            "Salva prima i campi del corso con mynotes course edit \(code) --file FILE --expected-revision REVISIONE: nel file metti i soli campi richiesti e come revisione quella letta prima del profilo. Conserva la descrizione originale e le altre impostazioni.",
            "Se la risposta contiene COURSE_CONFLICT, il corso è cambiato nel frattempo e non è stato salvato nulla. Non riprovare subito e non togliere la revisione: rileggi revisione e profilo, mostrami la differenza tra ciò che avevi letto, ciò che c’è ora e ciò che ho chiesto, e salva con la nuova revisione solo dopo la mia conferma.",
            "Per le preferenze usa dopo memory show/update con la revisione corrente e ambito corso. Anche queste cambiano la revisione del corso: rileggila prima di un altro course edit.",
            "Dopo il salvataggio riassumi cosa è cambiato. Non avviare trascrizioni, generazione o pubblicazione di appunti."
        ].joined(separator: " ")
    }
}
