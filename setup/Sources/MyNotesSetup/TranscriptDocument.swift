import Foundation

/// A transcript as saved on disk, split into lines that can be searched and,
/// when the file carries timings, played from their start.
struct TranscriptDocument: Equatable, Sendable {
    struct Line: Equatable, Identifiable, Sendable {
        var id: Int
        var seconds: Double?
        var speaker: String?
        /// The engine marks passages it is not sure about.
        var uncertain = false
        var text: String
        /// Automatic labels say only that voices differ, never who is speaking.
        var voice: String? {
            guard let speaker, let match = speaker.wholeMatch(of: #/SPEAKER_(\d+)/#), let number = Int(match.1) else { return speaker }
            return "Voce \(number + 1)"
        }
        var stamp: String? { seconds.map { Duration.seconds($0).formatted(.time(pattern: $0 >= 3600 ? .hourMinuteSecond : .minuteSecond)) } }
    }
    static let shortestQuery = 2
    private static let limit = 8 * 1024 * 1024
    var lines: [Line]
    var truncated = false
    var hasTimings: Bool { lines.contains { $0.seconds != nil } }

    init(_ text: String, truncated: Bool = false) {
        var rows: [Line] = []
        for raw in text.split(whereSeparator: \.isNewline) {
            let line = Self.read(raw.trimmingCharacters(in: .whitespaces))
            // A file without line breaks is still readable and searchable by passage.
            for (index, passage) in Self.passages(line.text).enumerated() where !passage.isEmpty {
                rows.append(Line(id: rows.count, seconds: index == 0 ? line.seconds : nil, speaker: index == 0 ? line.speaker : nil,
                                 uncertain: index == 0 && line.uncertain, text: passage))
            }
        }
        lines = rows; self.truncated = truncated
    }

    static func load(_ path: String) throws -> TranscriptDocument {
        let handle = try FileHandle(forReadingFrom: URL(fileURLWithPath: path))
        defer { try? handle.close() }
        let data = try handle.read(upToCount: limit + 1) ?? Data(), truncated = data.count > limit
        let bytes = truncated ? Data(data.prefix(limit)) : data
        // A cut can fall inside a character: only complete files may fall back to another encoding.
        let text = truncated ? String(decoding: bytes, as: UTF8.self) : String(data: bytes, encoding: .utf8) ?? String(data: bytes, encoding: .isoLatin1) ?? ""
        return TranscriptDocument(text.hasPrefix("\u{FEFF}") ? String(text.dropFirst()) : text, truncated: truncated)
    }

    /// Lines containing the words, ignoring case and accents.
    func matches(_ query: String) -> [Int] {
        let words = query.trimmingCharacters(in: .whitespaces)
        guard words.count >= Self.shortestQuery else { return [] }
        return lines.filter { $0.text.range(of: words, options: Self.comparison) != nil }.map(\.id)
    }

    static func ranges(of query: String, in text: String) -> [Range<String.Index>] {
        let words = query.trimmingCharacters(in: .whitespaces)
        guard words.count >= shortestQuery else { return [] }
        var found: [Range<String.Index>] = [], start = text.startIndex
        while let range = text.range(of: words, options: comparison, range: start..<text.endIndex), !range.isEmpty { found.append(range); start = range.upperBound }
        return found
    }
    private static let comparison: String.CompareOptions = [.caseInsensitive, .diacriticInsensitive]

    /// `[00:01:02–00:01:09] SPEAKER_00 [passaggio incerto]: text`, as the engine writes it; anything else stays as it is.
    private static func read(_ line: String) -> Line {
        var rest = Substring(line), seconds: Double?
        if let match = rest.prefixMatch(of: #/\[(?:(\d{1,3}):)?(\d{1,2}):(\d{2})(?:[.,]\d+)?(?:\s*[–-]\s*[\d:.,]+)?\]\s*/#) {
            seconds = Double(match.1 ?? "0")! * 3600 + Double(match.2)! * 60 + Double(match.3)!
            rest = rest[match.range.upperBound...]
        }
        if let match = rest.prefixMatch(of: #/([A-Za-z][\w .'’-]{0,40}?)( \[passaggio incerto\])?: /#), seconds != nil || match.1.hasPrefix("SPEAKER_") || match.1 == "UNKNOWN" {
            return Line(id: 0, seconds: seconds, speaker: match.1 == "UNKNOWN" ? nil : String(match.1), uncertain: match.2 != nil, text: String(rest[match.range.upperBound...]))
        }
        return Line(id: 0, seconds: seconds, text: String(rest))
    }

    private static func passages(_ text: String, longest: Int = 1200, wanted: Int = 600) -> [String] {
        guard text.count > longest else { return [text] }
        var result: [String] = [], current = ""
        text.enumerateSubstrings(in: text.startIndex..., options: [.bySentences, .substringNotRequired]) { _, _, range, _ in
            current += text[range]
            if current.count >= wanted { result.append(current.trimmingCharacters(in: .whitespaces)); current = "" }
        }
        if !current.isEmpty { result.append(current.trimmingCharacters(in: .whitespaces)) }
        return result.isEmpty ? [text] : result
    }
}
