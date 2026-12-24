import Foundation
import Combine

/// A copy of the course Word that the engine kept before changing it.
struct NotesVersion: Decodable, Equatable, Identifiable, Sendable {
    var id: String; var path: String; var created: Date?; var reason: String; var lectures: [String]
    private struct Contents: Decodable { struct Lesson: Decodable { var lecture_id: String? }; var lessons: [Lesson]? }
    enum CodingKeys: String, CodingKey { case path, reason; case id = "backup_id", created = "created_at", contents = "publication_state" }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        id = try values.decode(String.self, forKey: .id); path = try values.decode(String.self, forKey: .path)
        reason = (try? values.decode(String.self, forKey: .reason)) ?? ""
        created = (try? values.decode(String.self, forKey: .created)).flatMap(Self.date)
        lectures = ((try? values.decode(Contents.self, forKey: .contents))?.lessons ?? []).compactMap(\.lecture_id).sorted()
    }
    /// The engine writes compact UTC times: 20261223T220108514867Z.
    static func date(_ value: String) -> Date? {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.timeZone = TimeZone(identifier: "UTC"); formatter.dateFormat = "yyyyMMdd'T'HHmmss"
        return formatter.date(from: String(value.prefix(15)))
    }
    var title: String {
        if reason.hasPrefix("before undo") { return "Prima di un annullamento" }
        if reason.hasPrefix("before restore") { return "Prima di un ripristino" }
        let changed = reason.split(whereSeparator: { $0 == " " || $0 == "," }).map(String.init).filter { NotesLecture.number($0) != nil && $0.contains("-L") }
        return changed.isEmpty ? "Versione salvata" : "Prima dell’aggiornamento: " + NotesLecture.label(changed).lowercased()
    }
    var contents: String { lectures.isEmpty ? "" : "Contiene: " + NotesLecture.label(lectures).lowercased() }
    func label(_ zone: TimeZone) -> String { created.map { CaptureDates.format($0, zone: zone, pattern: "d MMMM yyyy, HH:mm") } ?? "Data non disponibile" }
}

private struct NotesHistoryChange: Decodable, Sendable {
    struct Backup: Decodable, Sendable { var backup_id: String? }
    var status: String; var output: String?; var output_exists: Bool?
    /// The copy of the Word as it was; absent when there was no Word in its place.
    var pre_restore_backup: Backup?
}

/// Saved versions of one course Word. The engine keeps a copy before every change, these included.
@MainActor final class NotesHistoryModel: ObservableObject {
    @Published private(set) var course: String?
    /// Nil until the first answer: an unread history is not an empty one.
    @Published private(set) var versions: [NotesVersion]?
    @Published private(set) var busy = false
    /// The course Word after the last change made here.
    @Published private(set) var word: String?
    @Published var error: String?
    @Published var notice: String?

    private var engine: NotesEngine { NotesEngine() }

    func load(_ course: String) async {
        if self.course != course { self.course = course; versions = nil; word = nil; notice = nil; error = nil }
        do {
            let reply: NotesCommandReply<[NotesVersion]> = try await engine.call("notes.history", ["course": course])
            guard self.course == course else { return }
            versions = (reply.data ?? []).reversed().sorted { ($0.created ?? .distantPast) > ($1.created ?? .distantPast) }
        } catch is CancellationError {
        } catch { if self.course == course { self.error = "Non riesco a leggere le versioni salvate. " + NotesModel.text(error) } }
    }

    /// Goes back to the Word as it was before the last update.
    @discardableResult func undo() -> Task<Void, Never>? {
        guard let course else { return nil }
        return change("notes.undo", ["course": course], done: "Ultimo aggiornamento annullato.",
                      failed: "Non è stato possibile annullare: il Word del corso resta com’è. Se l’hai modificato dopo l’aggiornamento, puoi ripristinare una versione dall’elenco.")
    }

    @discardableResult func restore(_ version: NotesVersion) -> Task<Void, Never>? {
        guard versions?.contains(version) == true else { return nil }
        return change("notes.restore", ["backupId": version.id], done: "Versione ripristinata.",
                      failed: "Non è stato possibile ripristinare: il Word del corso resta com’è.")
    }

    /// One change at a time; a second click while it runs does nothing.
    private func change(_ method: String, _ parameters: [String: Any], done: String, failed: String) -> Task<Void, Never>? {
        guard !busy, let course else { return nil }
        busy = true; error = nil; notice = nil
        return Task {
            defer { busy = false }
            do {
                let reply: NotesCommandReply<NotesHistoryChange> = try await engine.call(method, parameters, timeout: 600)
                let exists = reply.data?.output_exists ?? true
                word = exists ? reply.data?.output : nil
                notice = done + (exists ? (reply.data?.pre_restore_backup == nil ? " Il Word del corso è di nuovo al suo posto." : " La versione precedente è salvata qui sotto.") : " Era il primo: il Word del corso non esiste più, ma la sua copia è salvata qui sotto.")
            } catch { self.error = failed + "\n" + NotesModel.text(error) }
            await load(course)
        }
    }
}

/// Read-only copies for looking: editing a preview or an archived version would make it unusable for the engine.
enum NotesPreview {
    static func copy(_ path: String, named name: String, in folder: URL = FileManager.default.temporaryDirectory) throws -> URL {
        let directory = folder.appendingPathComponent("MyNotes-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let safe = name.map { "/:\\".contains($0) ? "-" : String($0) }.joined()
        let copy = directory.appendingPathComponent(safe + ".docx")
        try FileManager.default.copyItem(at: URL(fileURLWithPath: path), to: copy)
        try FileManager.default.setAttributes([.posixPermissions: 0o400], ofItemAtPath: copy.path)
        return copy
    }
}
