import Foundation

// The shapes the engine returns for notes. Optional parts stay optional: a field
// added or missing in another engine version must not hide the outcome.

private extension KeyedDecodingContainer {
    /// A value of an unexpected shape reads as absent instead of failing the whole answer.
    func lenient<Value: Decodable>(_ key: Key) -> Value? { (try? decodeIfPresent(Value.self, forKey: key)) ?? nil }
}

struct NotesCommandReply<Value: Decodable & Sendable>: Decodable, Sendable { var exitCode: Int; var data: Value? }

struct NotesModelChoice: Decodable, Equatable, Sendable {
    var provider: String?; var model: String?; var effort: String?
    var label: String { ModelRoleSelection(provider: provider ?? "", model: model ?? "", effort: effort ?? "").summary }
}

/// One warning or point to review, exactly as the engine words it.
struct NotesWarning: Decodable, Equatable, Sendable {
    var code: String?; var message: String?; var reason: String?; var lectureID: String?
    enum CodingKeys: String, CodingKey { case code, message, reason; case issueCode = "issue_code", lectureID = "lecture_id" }
    init(from decoder: Decoder) throws {
        if let text = try? decoder.singleValueContainer().decode(String.self) { message = text; return }
        let values = try decoder.container(keyedBy: CodingKeys.self)
        code = values.lenient(.code) ?? values.lenient(.issueCode)
        message = values.lenient(.message); reason = values.lenient(.reason); lectureID = values.lenient(.lectureID)
    }
    var text: String { [message, reason, code].compactMap { $0 }.first { !$0.isEmpty } ?? Self.unspecified }
    static let unspecified = "Punto da rivedere"
}

struct NotesPlan: Decodable, Sendable {
    struct Pending: Decodable, Sendable { var lectureID: String?; var reason: String?
        enum CodingKeys: String, CodingKey { case reason; case lectureID = "lecture_id" } }
    var status: String; var batchID: String?; var model: NotesModelChoice?
    var pending: [Pending]; var unresolved: [NotesWarning]
    enum CodingKeys: String, CodingKey { case status, unresolved; case batchID = "batch_id", model = "requested_model", pending = "lessons_needing_preparation" }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        status = try values.decode(String.self, forKey: .status)
        batchID = values.lenient(.batchID); model = values.lenient(.model)
        pending = values.lenient(.pending) ?? []; unresolved = values.lenient(.unresolved) ?? []
    }
}

struct NotesResult: Decodable, Sendable {
    struct File: Decodable, Sendable { var kind: String?; var path: String; var lectureID: String?
        enum CodingKeys: String, CodingKey { case kind, path; case lectureID = "lecture_id" } }
    struct Delivery: Decodable, Sendable { var files: [File]? }
    struct Conflict: Decodable, Sendable { var reason: String?; var current: String?
        enum CodingKeys: String, CodingKey { case reason; case current = "current_text" } }
    struct Publication: Decodable, Sendable {
        var status: String?; var output: String?; var candidate: String?; var lectures: [String]?; var conflicts: [String: [Conflict]]?
    }
    struct Problem: Decodable, Sendable { var kind: String?; var message: String? }

    var status: String; var batchID: String?; var lectures: [String]
    var warnings: [NotesWarning]; var unresolved: [NotesWarning]; var delivery: Delivery?; var publication: Publication?; var problem: Problem?
    var pending: [NotesPlan.Pending]; var updatedAt: Double?; var reused: Bool
    enum CodingKeys: String, CodingKey {
        case status, lectures, warnings, unresolved, delivery, publication, problem, reused
        case batchID = "batch_id", pending = "lessons_needing_preparation", updatedAt = "updated_at"
    }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        status = try values.decode(String.self, forKey: .status)
        batchID = values.lenient(.batchID); lectures = values.lenient(.lectures) ?? []
        warnings = values.lenient(.warnings) ?? []; unresolved = values.lenient(.unresolved) ?? []; delivery = values.lenient(.delivery); publication = values.lenient(.publication)
        problem = values.lenient(.problem); pending = values.lenient(.pending) ?? []; updatedAt = values.lenient(.updatedAt)
        reused = values.lenient(.reused) ?? false
    }
}

struct NotesBatchStatus: Decodable, Sendable {
    var batchID: String?; var status: String; var warnings: [NotesWarning]; var request: NotesResult?
    enum CodingKeys: String, CodingKey { case status, warnings; case batchID = "batch_id", request = "notes_request" }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        status = try values.decode(String.self, forKey: .status)
        batchID = values.lenient(.batchID); warnings = values.lenient(.warnings) ?? []; request = values.lenient(.request)
    }
}

struct NotesJob: Decodable, Identifiable, Sendable {
    struct Parameters: Decodable, Sendable { var course: String?; var lessons: String?; var resume: String?; var lectureId: String?; var candidate: String? }
    /// `publication` is the answer of a `notes.publish` job, which has no notes request around it.
    struct Outcome: Decodable, Sendable { var data: NotesResult?; var publication: NotesResult.Publication?
        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            data = values.lenient(.data); publication = values.lenient(.data)
        }
        enum CodingKeys: String, CodingKey { case data } }
    struct Failure: Decodable, Sendable { var message: String? }
    struct Progress: Decodable, Sendable { var stage: String? }
    struct Hint: Decodable, Sendable { struct Parameters: Decodable, Sendable { var resume: String? }; var params: Parameters? }
    var id: String; var method: String; var params: Parameters?; var state: String
    var startedAt: Double?; var result: Outcome?; var error: Failure?; var lastProgress: Progress?; var resumeHint: Hint?
    enum CodingKeys: String, CodingKey { case id, method, params, state, startedAt, result, error, lastProgress, resumeHint }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id); method = try values.decode(String.self, forKey: .method); state = try values.decode(String.self, forKey: .state)
        params = values.lenient(.params); startedAt = values.lenient(.startedAt); result = values.lenient(.result)
        error = values.lenient(.error); lastProgress = values.lenient(.lastProgress); resumeHint = values.lenient(.resumeHint)
    }
    var isRunning: Bool { state == "RUNNING" }
    var writesNotes: Bool { method == "notes.run" || method == "lesson.process" }
    var batchID: String? { result?.data?.batchID ?? resumeHint?.params?.resume ?? params?.resume }
    var course: String? { params?.course?.uppercased() ?? params?.lectureId?.components(separatedBy: "-L").first?.uppercased() }
    var lectures: [String] {
        if let known = result?.data?.lectures, !known.isEmpty { return known }
        if let lecture = params?.lectureId { return [lecture.uppercased()] }
        guard let course, let lessons = params?.lessons else { return [] }
        return lessons.split(separator: ",").compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }.map { NotesLecture.id(course, $0) }
    }
}
struct NotesStarted: Decodable, Sendable { var jobId: String; var job: NotesJob }
struct NotesJobList: Decodable, Sendable { var jobs: [NotesJob] }

enum NotesLecture {
    static let numbers = 1...99
    static func id(_ course: String, _ number: Int) -> String { String(format: "%@-L%02d", course.uppercased(), number) }
    static func number(_ lecture: String) -> Int? { lecture.components(separatedBy: "-L").last.flatMap { Int($0) } }
    static func label(_ lectures: [String]) -> String {
        let numbers = lectures.compactMap(number).sorted()
        guard let last = numbers.last else { return "Lezioni selezionate" }
        if numbers.count == 1 { return "Lezione \(last)" }
        return "Lezioni " + numbers.dropLast().map(String.init).joined(separator: ", ") + " e \(last)"
    }
}

/// What the engine is doing, in words that do not require knowing the engine.
enum NotesStage {
    static func label(_ stage: String?) -> String {
        switch stage {
        case nil, "CHECKING", "PREPARING": return "Preparo le fonti"
        case "TRANSCRIBING": return "Trascrivo l’audio"
        case "GENERATING": return "Scrivo gli appunti"
        case "RECOVERING_LOCALLY": return "Recupero il lavoro già salvato"
        case "REVIEWING_OBSERVED_DEFECTS": return "Correggo i punti segnalati"
        case "BUILDING_WORD": return "Preparo il documento Word"
        case "LOCAL_WORD_RETRY": return "Riprovo a preparare il Word"
        case "UPDATING_WORD": return "Aggiorno il Word del corso"
        default: return "Elaborazione in corso"
        }
    }
}

/// What one lesson brings to the notes, read from the source pack the engine prepared.
struct NotesLessonSources: Equatable, Sendable {
    struct Pack: Decodable, Sendable {
        struct Source: Decodable, Sendable { var path: String; var role: String? }
        var sources: [Source]
    }
    var transcript: [String] = []; var materials: [String] = []; var syllabus: [String] = []; var personalNotes: [String] = []; var web: [String] = []
    /// Engine message when the lesson cannot be prepared.
    var problem: String?

    init(problem: String? = nil) { self.problem = problem }
    init(pack: Pack, problem: String? = nil) {
        self.problem = problem
        for source in pack.sources {
            let name = URL(fileURLWithPath: source.path).lastPathComponent
            switch source.role {
            case "imported_transcript", "recording": transcript.append(name)
            case "syllabus": syllabus.append(name)
            case "personal_notes": personalNotes.append(name)
            case "web_snapshot": web.append(name)
            default: materials.append(name)
            }
        }
    }
}

struct NotesDocument: Equatable, Identifiable, Sendable { var path: String; var title: String; var id: String { path } }

/// The end of a run, or the saved state of an earlier one, ready to be shown.
struct NotesOutcome: Equatable, Sendable {
    enum Kind: Equatable, Sendable { case delivered, awaitingApproval, notInCourseWord, stopped, needsTranscript, runningElsewhere }
    var kind = Kind.stopped
    var title = ""
    var explanation = ""
    var documents: [NotesDocument] = []
    var points: [String] = []
    /// The engine's own words: on request, or at once when they are the only known reason.
    var detail: String?
    var detailIsReason = false
    var batchID: String?
    var lectures: [String] = []
    /// Preview waiting for approval; publishing it updates the course Word.
    var candidate: String?
    /// The lesson is written and waits only for the course Word to be back in its place.
    private(set) var waitsForCourseWord = false
    var canResume: Bool { batchID != nil && (kind == .stopped || kind == .awaitingApproval || waitsForCourseWord) }

    init(_ result: NotesResult) {
        let publication = result.publication
        let single = (result.delivery?.files ?? []).filter { $0.kind == "standalone" }
        func word(_ file: NotesResult.File) -> NotesDocument {
            NotesDocument(path: file.path, title: file.lectureID.map { "Word · " + NotesLecture.label([$0]) } ?? "Word della lezione")
        }
        let standalone = single.map(word)
        batchID = result.batchID; lectures = result.lectures
        var seen = Set<String>()
        func add(_ lecture: String?, _ text: String) {
            let line = (result.lectures.count > 1 ? lecture.map { NotesLecture.label([$0]) + ": " } ?? "" : "") + text
            if seen.insert(line).inserted { points.append(line) }
        }
        result.warnings.forEach { add($0.lectureID, $0.text) }

        switch result.status {
        case "COMPLETED", "COMPLETED_WITH_WARNINGS", "PARTIALLY_PUBLISHED", "DELIVERY_CHANGED":
            kind = .delivered
            if let output = publication?.output { documents = [NotesDocument(path: output, title: "Word del corso")] }
            let kept = (publication?.conflicts ?? [:]).keys.sorted()
            if !kept.isEmpty {
                kept.forEach { add($0, "nel Word del corso è rimasto il testo che c’era già, perché è cambiato dopo l’ultimo aggiornamento. I nuovi appunti sono nel Word della lezione.") }
                documents += single.filter { kept.contains($0.lectureID ?? "") }.map(word)
            }
            if documents.isEmpty { documents = standalone }
            title = points.isEmpty ? "Appunti pronti" : "Appunti pronti, con punti da rivedere"
            explanation = result.status != "DELIVERY_CHANGED" ? (points.isEmpty ? "Il Word del corso è aggiornato." : "Il Word è consegnato. Controlla i punti qui sotto quando vuoi.")
                : "Gli appunti sono stati consegnati. Da allora il Word è cambiato, per esempio perché l’hai modificato tu."
        case "AWAITING_APPROVAL":
            kind = .awaitingApproval; candidate = publication?.candidate
            documents = candidate.map { [NotesDocument(path: $0, title: "Anteprima del Word del corso")] } ?? standalone
            title = "Appunti pronti, in attesa della tua conferma"
            explanation = "Per questo corso confermi tu ogni aggiornamento. Il Word attuale non è stato toccato."
        case "PERSONAL_CONTENT_CONFLICT":
            kind = .notInCourseWord; documents = standalone
            title = "Appunti pronti, Word del corso non modificato"
            explanation = "Nel Word del corso il testo è cambiato dopo l’ultimo aggiornamento, per esempio perché l’hai modificato tu: è rimasto com’era. I nuovi appunti sono in un Word separato."
            for (lecture, rows) in (publication?.conflicts ?? [:]).sorted(by: { $0.key < $1.key }) {
                for row in rows { if let text = row.current, !text.isEmpty { add(lecture, "testo conservato: «\(text.prefix(140))\(text.count > 140 ? "…" : "")»") } }
            }
        case "COURSE_WORD_MISSING":
            kind = .notInCourseWord; documents = standalone; waitsForCourseWord = true
            title = "Appunti pronti, Word del corso non trovato"
            explanation = "Il Word del corso non è più dove l’avevo salvato, e non lo sostituisco con uno vuoto. I nuovi appunti sono in un Word separato: rimetti il file al suo posto e premi «Riprendi» per aggiungerli."
        case "NEEDS_TRANSCRIPT":
            kind = .needsTranscript
            let missing = result.pending.compactMap(\.lectureID)
            lectures = missing
            title = "Manca una trascrizione utilizzabile"
            explanation = "\(NotesLecture.label(missing)): collega o crea la trascrizione dalla pagina della lezione, poi riprova. Non è stata avviata nessuna generazione."
        case "GENERATING", "RUNNING", "RECOVERING_LOCALLY", "BUILDING_WORD", "LOCAL_WORD_RETRY", "UPDATING_WORD", "REVIEWING_OBSERVED_DEFECTS", "STATUS_UNAVAILABLE":
            kind = .runningElsewhere
            title = result.status == "STATUS_UNAVAILABLE" ? "Stato non verificabile" : "Generazione già in corso"
            explanation = result.status == "STATUS_UNAVAILABLE" ? "Non riesco a verificare se questo lavoro è ancora attivo. Riprova tra poco."
                : "Questi appunti sono già in lavorazione, per esempio dalla chat. Attendi che finisca prima di avviarne altri."
        default:
            documents = standalone
            (title, explanation, detailIsReason) = Self.stop(result.status)
            detail = result.problem?.message
            if ["NEEDS_SELECTION", "NEEDS_PREPARATION"].contains(result.status) {
                batchID = nil  // Refused before writing: there is no work to resume.
                detail = (result.unresolved.map(\.text) + result.pending.compactMap(\.reason)).joined(separator: "\n")
            }
        }
    }

    /// A job that ended without a readable result, for example because the Mac was switched off.
    init(job: NotesJob) {
        batchID = job.batchID; lectures = job.lectures; detail = job.error?.message
        (title, explanation, detailIsReason) = Self.stop(job.state)
    }

    /// The same notes once their preview has been written to the course Word; nil if it was not.
    init?(published publication: NotesResult.Publication, after waiting: NotesOutcome?) {
        guard ["PUBLISHED", "SKIPPED", "PARTIALLY_PUBLISHED"].contains(publication.status ?? ""), let output = publication.output else { return nil }
        kind = .delivered; points = waiting?.points ?? []; batchID = waiting?.batchID
        lectures = waiting?.lectures ?? publication.lectures ?? []
        documents = [NotesDocument(path: output, title: "Word del corso")]
        title = points.isEmpty ? "Appunti pronti" : "Appunti pronti, con punti da rivedere"
        explanation = "Il Word del corso è aggiornato."
    }

    /// Title, what is safe and what to do next, and whether the engine's message must be read to understand the stop.
    private static func stop(_ status: String) -> (String, String, Bool) {
        let saved = " Il lavoro già salvato resta sul Mac."
        switch status {
        case "PAUSED_QUOTA": return ("Quota dell’agente esaurita", "Riprendi quando la quota torna disponibile." + saved, false)
        case "PAUSED_AUTH": return ("Serve l’accesso all’agente", "Accedi all’agente dalle Impostazioni, poi riprendi." + saved, false)
        case "PAUSED_NETWORK": return ("Connessione interrotta", "Riprendi quando sei di nuovo online." + saved, false)
        case "PAUSED_SLEEP": return ("Il Mac è andato in stop", "Puoi riprendere adesso." + saved, false)
        case "TIMED_OUT": return ("L’agente non ha risposto in tempo", "Prova a riprendere. Se l’agente non aveva consegnato gli appunti, serve «Genera da capo»." + saved, false)
        case "INTERRUPTED", "CANCELLED": return ("Lavoro interrotto", "Prova a riprendere. Se l’agente non aveva ancora consegnato gli appunti, serve «Genera da capo»." + saved, false)
        case "NEEDS_REVIEW": return ("Serve una tua verifica", "Il lavoro si è fermato su un punto da controllare." + saved, true)
        case "NEEDS_SELECTION": return ("Serve una tua scelta sulle fonti", "Sistema i file indicati e riprova. Non è stata avviata nessuna generazione.", true)
        case "NEEDS_PREPARATION": return ("Fonti da preparare", "Alcune fonti sono cambiate o mancanti: rileggile e riprova. Non è stata avviata nessuna generazione.", true)
        default: return ("Il lavoro si è fermato", "Prova «Riprendi»: riparte da ciò che è già salvato. Se si ferma ancora, puoi scegliere «Genera da capo»." + saved, true)
        }
    }
}
