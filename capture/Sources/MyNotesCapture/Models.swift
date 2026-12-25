import Foundation
import Darwin

struct CalendarSource: Codable { var sourceID: String }

struct CaptureConfiguration: Codable {
    var schemaVersion = 1
    var revision: Int
    var enabled: Bool
    var paused: Bool
    var refreshHours: Double
    var recordBeforeSeconds: Int
    var recordAfterSeconds: Int
    var outputDirectory: String
    var stageDirectory: String
    var pythonExecutable: String
    var courseCodes: [String]
    var sources: [CalendarSource] = []
}

struct Lecture: Codable, Identifiable, Equatable {
    var id: String
    var sourceID: String
    var courseCode: String?
    var lessonNumber: Int?
    var startsAt: Date
    var endsAt: Date
    var recordAt: Date
    var stopAt: Date
    var timezone: String
    var title: String
    var eligibility: String
    var reason: String
    var recordingID: String? = nil
    var transcriptionLanguage: String? = nil
    /// Set by the engine when several recordings would share the short title's name.
    var uniqueName: Bool? = nil
    var lectureID: String {
        if let recordingID { return recordingID }
        return String(format: "%@-L%02d", courseCode ?? "", lessonNumber ?? 0)
    }
    var filename: String {
        if uniqueName == true && recordingID != nil { return legacyFilename }
        // Calendar titles retain the user's short course label,
        // while courseCode may be a longer internal identifier. File naming must
        // not depend on whether this recording already has a catalogue UUID.
        let pattern = "^([A-Z][A-Z0-9]{1,15})[ _-]+(?:L[ _-]*)?([0-9]{1,3})$"
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        if let match = try? NSRegularExpression(pattern: pattern).firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
           let codeRange = Range(match.range(at: 1), in: trimmed),
           let numberRange = Range(match.range(at: 2), in: trimmed),
           let number = Int(trimmed[numberRange]), (1...999).contains(number),
           lessonNumber == nil || lessonNumber == number {
            return String(format: "%@_L%02d.m4a", String(trimmed[codeRange]), number)
        }
        if let code = courseCode, let number = lessonNumber {
            return String(format: "%@_L%02d.m4a", code, number)
        }
        return legacyFilename
    }
    var legacyFilename: String {
        if let recordingID {
            let slug = String(title.unicodeScalars.map { $0.isASCII && CharacterSet.alphanumerics.contains($0) ? String($0) : "-" }.joined().prefix(64))
            return "\(Int(startsAt.timeIntervalSince1970))-\(slug)-\(recordingID).m4a"
        }
        return String(format: "%@_L%02d.m4a", courseCode ?? "", lessonNumber ?? 0)
    }
    func validTarget(_ courses: [String]) -> Bool {
        if let recordingID {
            return recordingID.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil
                && (courseCode == nil || courses.contains(courseCode!))
                && (lessonNumber == nil || (1...999).contains(lessonNumber!)) && !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && title.count <= 8192
        }
        guard let code = courseCode, let number = lessonNumber else { return false }
        return courses.contains(code) && (1...999).contains(number)
    }
    /// A lesson that moves by less is the same lesson.
    func sameStart(as start: Date) -> Bool { abs(startsAt.timeIntervalSince(start)) <= 15 * 60 }
    // Post-roll extends an existing recording; it must not start a new one.
    func isCurrent(_ now: Date) -> Bool { recordAt <= now && now < endsAt && eligibility == "SCHEDULED" }

    func validWindow(_ courses: [String]) -> Bool {
        validTarget(courses) && startsAt < endsAt && recordAt <= startsAt
            && endsAt.timeIntervalSince(startsAt) <= 12 * 3600
            && stopAt >= endsAt && stopAt.timeIntervalSince(recordAt) <= 14 * 3600
            && TimeZone(identifier: timezone) != nil
    }
    func canResume(with updated: Lecture) -> Bool {
        id == updated.id && lectureID == updated.lectureID
            && courseCode == updated.courseCode && lessonNumber == updated.lessonNumber
            && recordAt == updated.recordAt && startsAt == updated.startsAt
            && endsAt == updated.endsAt && stopAt == updated.stopAt && filename == updated.filename
    }
}

struct Schedule: Codable {
    var schemaVersion: Int
    var revision: Int
    var events: [Lecture]

    func recordingEvents(_ courses: [String]) -> (events: [Lecture], issues: [String]) {
        let scheduled = events.filter { $0.eligibility == "SCHEDULED" && $0.validWindow(courses) }
        let duplicateIDs = Set(Dictionary(grouping: events.filter { $0.eligibility == "SCHEDULED" }, by: \.id).filter { $0.value.count > 1 }.keys)
        let duplicateFiles = Set(Dictionary(grouping: scheduled, by: \.filename).filter { $0.value.count > 1 }.keys)
        var overlappingIDs = Set<String>()
        for (index, first) in scheduled.enumerated() {
            for second in scheduled.dropFirst(index + 1) where first.startsAt < second.endsAt && second.startsAt < first.endsAt {
                overlappingIDs.formUnion([first.id, second.id])
            }
        }
        var issues: [String] = []
        let checked = events.map { event -> Lecture in
            // Cancelled/review entries are informational and cannot stop unrelated lessons.
            guard event.eligibility == "SCHEDULED" else { return event }
            let problem: String?
            if !event.validWindow(courses) { problem = "Dati della lezione non validi: correggi corso o orari." }
            else if duplicateIDs.contains(event.id) { problem = "Identità della lezione duplicata nel calendario." }
            else if duplicateFiles.contains(event.filename) { problem = "Due lezioni usano lo stesso nome audio: correggi titolo o numero." }
            else if overlappingIDs.contains(event.id) { problem = "Gli orari di due lezioni si sovrappongono: scegli quale registrare." }
            else { problem = nil }
            guard let problem else { return event }
            var blocked = event
            blocked.eligibility = "NEEDS_REVIEW"
            blocked.reason = problem
            issues.append("\(event.title): \(problem)")
            return blocked
        }
        return (checked.sorted { $0.recordAt < $1.recordAt }, issues)
    }
}

struct Session: Codable {
    var schemaVersion = 1
    var id: String
    var event: Lecture
    var directory: String
    var actualStart: Date
    var actualStop: Date?
    var status: String
    var partial: Bool
    var reason: String
    var segments: [String]
    var outputPath: String?
    var destinationDirectory: String?
    var durationSeconds: Double?
    var requestID: String?
    var isTest: Bool
    /// By the student: only the student starts it again.
    var stopped: Bool?
    var isSaved: Bool { ["COMPLETED", "PARTIAL"].contains(status) }

    /// An attempt counts for the time it was made for: a lesson moved to another time is still to be recorded.
    /// One that moves by a few minutes, or whose new time this recording already overlaps, is the same lesson.
    func isAttempt(of lecture: Lecture) -> Bool {
        guard event.id == lecture.id else { return false }
        if event.sameStart(as: lecture.startsAt) { return true }
        return max(event.startsAt, actualStart) < lecture.endsAt && lecture.startsAt < min(event.endsAt, actualStop ?? event.endsAt)
    }

    func finalReason(_ stopReason: String) -> String {
        // A scheduled end must not erase the gap/recovery explanation.
        if partial && stopReason == "Scheduled end" && !reason.isEmpty && reason != stopReason {
            return "\(reason); \(stopReason)"
        }
        return stopReason
    }
}

struct ControlPayload: Codable { var event: Lecture?; var sessionID: String? }
struct ControlRequest: Codable {
    var schemaVersion: Int
    var id: String
    var action: String
    var createdAt: Date
    var expiresAt: Date
    var payload: ControlPayload
}
struct ControlResponse: Codable {
    var status: String
    var requestID: String
    var message: String
    var sessionID: String?
    var outputPath: String?
}
struct RuntimeStatus: Codable {
    var schemaVersion = 1
    var pid: Int32
    var updatedAt: Date
    var recording: Bool
    var exporting: Bool
    var microphonePermission: String
    var title: String
    var detail: String
    var currentSession: Session?
    var sessions: [Session]
    var capabilities: [String]? = ["standalone-recordings-v1", "calendar-recordings-v1"]
    var scheduleIssues: [String]? = nil
    var blockedEvents: [String: String]? = nil
    /// The attempt that has lost its microphone and is tried again by itself; the student can stop it.
    var waitingSession: Session? = nil
}

enum CaptureFailure: LocalizedError {
    case message(String)
    case microphonePermission
    var errorDescription: String? {
        switch self {
        case let .message(value): return value
        case .microphonePermission: return "Allow microphone access from the Capture menu"
        }
    }
}

enum CaptureJSON {
    static var encoder: JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return encoder
    }
    static var decoder: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { input in
            let string = try input.singleValueContainer().decode(String.self)
            let formatter = ISO8601DateFormatter()
            if let date = formatter.date(from: string) { return date }
            formatter.formatOptions.insert(.withFractionalSeconds)
            if let date = formatter.date(from: string) { return date }
            throw CaptureFailure.message("Invalid date in capture state")
        }
        return decoder
    }
    static func load<T: Decodable>(_ type: T.Type, from url: URL) throws -> T {
        try decoder.decode(type, from: Data(contentsOf: url))
    }
    static func save<T: Encodable>(_ value: T, to url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try encoder.encode(value).write(to: url, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
}

/// The app, including recovery, is the sole writer of runtime and session state.
final class InstanceLock {
    private let descriptor: Int32
    init(url: URL) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        descriptor = open(url.path, O_CREAT | O_RDWR, 0o600)
        guard descriptor >= 0 else { throw CaptureFailure.message("Cannot create instance lock") }
        if flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
            close(descriptor)
            throw CaptureFailure.message("Capture is already running")
        }
    }
    deinit { flock(descriptor, LOCK_UN); close(descriptor) }
}

enum RecoveryPolicy {
    static func candidates(_ sessions: [Session], now: Date) -> [Session] {
        sessions.filter { !["RECORDING", "COMPLETED", "EXISTING"].contains($0.status) && !$0.isTest &&
            !$0.segments.isEmpty && ($0.actualStop ?? now) <= now.addingTimeInterval(-15) }
    }
    static func unambiguous(_ sessions: [Session]) -> [Session] {
        let groups = Dictionary(grouping: sessions, by: { $0.event.lectureID })
        return groups.values.filter { $0.count == 1 }.compactMap { $0.first }
    }
}
