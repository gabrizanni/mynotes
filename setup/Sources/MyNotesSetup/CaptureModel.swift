import Foundation
import AppKit
import SwiftUI
import Combine

@MainActor
func recycleLibraryFile(at path: String) async throws {
    let source = URL(fileURLWithPath: path)
    // Use macOS's Finder-style recycle operation, including for File Provider
    // folders such as OneDrive. Require confirmation for this specific file.
    let moved = try await NSWorkspace.shared.recycle([source])
    guard moved[source] != nil else {
        throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: path])
    }
}

@MainActor final class CaptureModel: ObservableObject {
    @Published var snapshot: CaptureSnapshot?
    @Published var busy = false
    @Published var stopping = false
    @Published var error: String?
    @Published var notice: String?
    @Published var refreshWarning: String?
    @Published var lastEventID: String?
    @Published var recordings: [CaptureRecording] = []
    @Published var transcripts: [CaptureTranscript] = []
    @Published private(set) var lessons: [WorkspaceLesson] = []
    @Published var libraryLessons: [LibraryLesson] = []
    private var lessonsByID: [String: WorkspaceLesson] = [:]
    private var lessonProjectionDirty = true
    private(set) var lessonProjectionRevision = 0
    func lesson(withID id: String) -> WorkspaceLesson? { lessonsByID[id] }
    private func rebuildLessons(snapshot: CaptureSnapshot?) {
        let next = WorkspaceLesson.build(snapshot: snapshot, audio: recordings, transcripts: transcripts, registry: libraryLessons)
        lessonsByID = Dictionary(uniqueKeysWithValues: next.map { ($0.id, $0) })
        lessons = next
        lessonProjectionDirty = false
        lessonProjectionRevision += 1
    }
    @Published var queue: CaptureQueue?
    @Published var queueBusy = false
    @Published var recordingFolder: String?
    @Published var folderConfigured = false
    @Published var createdCourse: String?
    @Published var importedRecordingID: String?
    let context = CaptureContext()
    let preview = ProcessInfo.processInfo.environment["MYNOTES_CAPTURE_PREVIEW"].map { URL(fileURLWithPath: $0) }
    var isPreview: Bool { preview != nil }
    private var pendingRequest: String?
    private var readTask: Task<Void, Never>?
    private var readIncludesLibrary = false
    private var revision: UInt64 = 0
    private var libraryDirty = false
    private var lastPoll = Date.distantPast
    private var recoveryAttempted = false
    @Published private(set) var recorderRecoveryBlocked = false
    private let examIsRunning: () -> Bool

    init(examIsRunning: @escaping () -> Bool = {
        NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == "com.digiexam.student" }
    }) {
        self.examIsRunning = examIsRunning
    }

    // Restore only from the foreground UI. Never compete with an exam app or
    // repeatedly bootstrap a broken service; a deliberate retry remains available.
    @discardableResult func restoreRecorderIfNeeded(retry: Bool = false) async -> Bool {
        guard !isPreview, !busy, !queueBusy, !stopping, refreshWarning == nil, let snapshot else { return false }
        let blocked = examIsRunning()
        if recorderRecoveryBlocked != blocked { recorderRecoveryBlocked = blocked }
        guard !blocked else { return false }
        if snapshot.running == true { recoveryAttempted = false; return true }
        guard snapshot.enabled, snapshot.running == false, retry || !recoveryAttempted else { return false }
        recoveryAttempted = true
        return await perform("enable")
    }

    var pollingInterval: TimeInterval {
        if pendingRequest != nil || snapshot?.isRecording == true || snapshot?.isExporting == true
            || queue?.jobs.contains(where: { ["QUEUED", "RUNNING", "CANCELLING"].contains($0.status) }) == true { return 5 }
        return 15
    }
    // The polling clock is bookkeeping, not view state: advancing it must not
    // invalidate the parent View or make SwiftUI recalculate List geometry.
    func claimPoll(at date: Date = Date(), force: Bool = false) -> Bool {
        guard force || date.timeIntervalSince(lastPoll) >= pollingInterval else { return false }
        lastPoll = date
        return true
    }
    private func invalidateReads() { revision &+= 1 }
    private static func equal<Value: Encodable>(_ left: Value, _ right: Value) -> Bool {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        guard let a = try? encoder.encode(left), let b = try? encoder.encode(right) else { return false }
        return a == b
    }
    private func publish(_ next: CaptureSnapshot, recordings nextRecordings: [CaptureRecording]?, queue nextQueue: CaptureQueue?) {
        let changedEvents = !Self.equal(snapshot?.events, Optional(next.events))
        if let nextRecordings, !Self.equal(recordings, nextRecordings) {
            recordings = nextRecordings; lessonProjectionDirty = true
        }
        if changedEvents || lessonProjectionDirty { rebuildLessons(snapshot: next) }
        if !Self.equal(queue, nextQueue) { queue = nextQueue }
        if !Self.equal(snapshot, Optional(next)) { snapshot = next }
    }

    nonisolated static func invoke(_ executable: URL, _ workspace: String, _ action: String, _ arguments: [String], _ payload: Data?, group: String = "capture") throws -> Data {
        var args = [group, action, "--workspace", workspace] + arguments
        var directory: URL?
        defer { if let directory { try? FileManager.default.removeItem(at: directory) } }
        if let payload {
            let root = FileManager.default.temporaryDirectory.appendingPathComponent("mynotes-capture-ui-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            directory = root
            let file = root.appendingPathComponent("input.json")
            try payload.write(to: file, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            args += ["--file", file.path]
        }
        let process = Process(), stdout = Pipe(), stderr = Pipe()
        process.executableURL = executable; process.arguments = args
        process.standardOutput = stdout; process.standardError = stderr
        // Drain both pipes concurrently; a long diagnostic must not deadlock the UI.
        let errors = DispatchGroup(); errors.enter()
        let errorBox = CaptureErrorBytes()
        DispatchQueue.global().async { errorBox.data = stderr.fileHandleForReading.readDataToEndOfFile(); errors.leave() }
        do { try process.run() }
        catch { stdout.fileHandleForWriting.closeFile(); stderr.fileHandleForWriting.closeFile(); errors.wait(); throw error }
        stdout.fileHandleForWriting.closeFile(); stderr.fileHandleForWriting.closeFile()
        let output = stdout.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit(); errors.wait()
        if process.terminationStatus != 0 {
            // JSON failure responses (e.g. quota-free sync failures) still have useful structure.
            if (try? JSONSerialization.jsonObject(with: output)) != nil { return output }
            let diagnostic = String(data: errorBox.data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let fallback = diagnostic?.isEmpty == false ? diagnostic : String(data: output, encoding: .utf8)
            // Queue CLI errors may be printed on stdout. Calendar diagnostics can
            // contain private URLs, so only structured responses are shown there.
            let message = group == "transcription-queue" ? Self.queueMessage(fallback) : nil
            throw NSError(domain: "Capture", code: Int(process.terminationStatus), userInfo: [NSLocalizedDescriptionKey: message ?? "Comando non riuscito. Controlla lo stato e riprova."])
        }
        return output
    }

    nonisolated private static func queueMessage(_ value: String?) -> String? {
        guard let text = value.map(EngineMessage.plain)?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        if text.contains("Lecture id must use COURSE-LNN") {
            return "Associazione della lezione non valida. Premi Aggiorna e riprova: l’audio è conservato."
        }
        let sensitive = #"(?i)https?://|webcal://|group\.calendar\.google\.com|token\s*[=:]|authorization\s*[=:]|password\s*[=:]|secret\s*[=:]|Traceback"#
        guard text.range(of: sensitive, options: .regularExpression) == nil else { return nil }
        return String(text.prefix(600))
    }
    nonisolated static func importNotice(_ files: [[String: Any]]) -> String {
        let known = files.filter { $0["duplicate"] as? Bool == true }.count, added = files.count - known
        return [added == 0 ? nil : added == 1 ? "Audio importato nella raccolta." : "\(added) audio importati nella raccolta.",
                known == 0 ? nil : known == 1 ? "Un audio era già nella raccolta: non è stato copiato di nuovo." : "\(known) audio erano già nella raccolta: non sono stati copiati di nuovo."]
            .compactMap { $0 }.joined(separator: " ")
    }
    private func fetch() async throws -> CaptureSnapshot {
        if let preview { return try await Task.detached { try CaptureSnapshot.decode(Data(contentsOf: preview)) }.value }
        let executable = context.launcher, workspace = context.workspace
        return try await Task.detached { try CaptureSnapshot.decode(Self.invoke(executable, workspace, "dashboard", [], nil)) }.value
    }
    // A timer read never becomes an operation: controls and the current view stay usable.
    // A foreground request can share an existing read; a library request waits for a
    // lighter calendar read, then loads the archive before proposing a lesson number.
    func refresh(silent: Bool = false, includeLibrary: Bool = false) async {
        if let current = readTask {
            let includesLibrary = readIncludesLibrary
            await current.value
            if includeLibrary && !includesLibrary { await refresh(silent: silent, includeLibrary: true) }
            return
        }
        guard !busy, !queueBusy, !stopping else { return }
        if !silent { busy = true }
        let version = revision
        readIncludesLibrary = includeLibrary
        let task = Task { @MainActor in
            defer { self.readTask = nil; self.readIncludesLibrary = false; if !silent { self.busy = false } }
            do {
                try await self.readAndPublish(version: version, includeLibrary: includeLibrary)
                guard version == self.revision else { return }
                if self.refreshWarning != nil { self.refreshWarning = nil }
            } catch {
                guard version == self.revision else { return }
                let message = self.snapshot == nil
                    ? "Impossibile leggere lo stato di Capture. Premi Aggiorna per riprovare."
                    : "Aggiornamento dello stato non riuscito. I dati visualizzati restano disponibili; premi Aggiorna per riprovare."
                if error.localizedDescription.contains("Cartella") {
                    self.recordings = []; self.transcripts = []; self.rebuildLessons(snapshot: self.snapshot)
                    self.refreshWarning = error.localizedDescription
                    return
                }
                if self.refreshWarning != message { self.refreshWarning = message }
            }
        }
        readTask = task
        await task.value
    }
    /// Something else changed the lessons: read them again, after any read that started before the change.
    func reloadLibrary() async {
        libraryDirty = true
        if let current = readTask { await current.value }
        await refresh(silent: true, includeLibrary: true)
    }
    func prepareLesson() async -> Bool {
        if isPreview { return true }
        await refresh(includeLibrary: true)
        return snapshot != nil && refreshWarning == nil && !busy && !queueBusy && !stopping
    }
    private func readAndPublish(version: UInt64, includeLibrary: Bool) async throws {
        var next = try await fetch()
        guard version == revision else { return }
        if isPreview {
            if let values = next.transcripts, !Self.equal(transcripts, values) { transcripts = values; lessonProjectionDirty = true }
            publish(next, recordings: next.recordings ?? [], queue: next.queue)
            resolvePending(); return
        }
        let executable = context.launcher, workspace = context.workspace
        let nextQueue = try await Task.detached {
            try JSONDecoder().decode(CaptureQueue.self, from: Self.invoke(executable, workspace, "status", [], nil, group: "transcription-queue"))
        }.value
        guard version == revision else { return }
        let priorFinished = Set((snapshot?.runtime.sessions ?? []).filter { ["COMPLETED", "PARTIAL"].contains($0.status) }.map(\.id))
        let newFinished = Set((next.runtime.sessions ?? []).filter { ["COMPLETED", "PARTIAL"].contains($0.status) }.map(\.id))
        let justSaved = snapshot?.isExporting == true && !next.isExporting
            || snapshot?.isRecording == true && !next.isRecording && !next.isExporting
            || !newFinished.subtracting(priorFinished).isEmpty
        let nextRecordings: [CaptureRecording]?
        if includeLibrary || justSaved || libraryDirty { nextRecordings = try await fetchLibrary(version: version) }
        else { nextRecordings = nil }
        guard version == revision else { return }
        next.recordings = nextRecordings ?? recordings
        next.queue = nextQueue
        publish(next, recordings: nextRecordings, queue: nextQueue)
        if nextRecordings != nil { libraryDirty = false }
        resolvePending()
    }
    private func refreshAfterCommand() {
        Task {
            if let current = self.readTask { await current.value }
            await self.refresh(silent: true)
        }
    }
    private func reconcile(version: UInt64, includeLibrary: Bool = false) async throws {
        if let current = readTask { await current.value }
        guard version == revision else { return }
        try await readAndPublish(version: version, includeLibrary: includeLibrary)
    }
    func calendarSource(_ id: String) async -> CaptureSubscription? {
        guard !busy, !isPreview else { return nil }
        invalidateReads()
        busy = true; error = nil; defer { busy = false }
        do {
            let executable = context.launcher, workspace = context.workspace
            let data = try await Task.detached { try Self.invoke(executable, workspace, "source", ["--source", id], nil) }.value
            return try JSONDecoder().decode(CaptureSourceResponse.self, from: data).source
        } catch {
            self.error = "Impossibile caricare il collegamento del calendario. Riprova."
            return nil
        }
    }
    @discardableResult func perform(_ action: String, arguments: [String] = [], payload: [String: Any]? = nil) async -> Bool {
        guard !busy, !queueBusy, !stopping, !isPreview else { return false }
        if ["enable", "start"].contains(action) && examIsRunning() {
            recorderRecoveryBlocked = true
            error = "Chiudi Digiexam prima di riattivare Capture. Il calendario e gli audio restano conservati."
            return false
        }
        if action == "start", snapshot?.running == false {
            guard await restoreRecorderIfNeeded(retry: true) else {
                if error == nil { error = "Impossibile riavviare Capture. Usa Riavvia Capture nelle opzioni e riprova." }
                return false
            }
        }
        invalidateReads(); let version = revision
        busy = true; error = nil; notice = nil
        defer { busy = false; if version != revision { refreshAfterCommand() } }
        if action == "connect" {
            let parts = (payload?["url"] as? String).flatMap { URLComponents(string: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
            notice = parts?.host == "calendar.google.com" && parts?.path == "/calendar/embed"
                ? "Riconosciuto un link Google Calendar. Verifico il calendario iCal corrispondente…"
                : "Verifico il calendario e le lezioni nel periodo selezionato…"
        }
        do {
            let executable = context.launcher, workspace = context.workspace
            let input = try payload.map { try JSONSerialization.data(withJSONObject: $0) }
            if action == "enable" && snapshot?.configured == false {
                _ = try await Task.detached { try Self.invoke(executable, workspace, "configure", [], nil) }.value
            }
            let data = try await Task.detached { try Self.invoke(executable, workspace, action, arguments, input) }.value
            let response = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
            let status = response["status"] as? String ?? ""
            guard !status.isEmpty else { throw NSError(domain: "Capture", code: 1, userInfo: [NSLocalizedDescriptionKey: "Risposta Capture non valida. Aggiorna MyNotes e riprova."]) }
            guard version == revision else { return !["FAILED", "REJECTED", "SYNC_FAILED", "INTERRUPTED", "DEFERRED"].contains(status) }
            lastEventID = response["eventID"] as? String
            if ["FAILED", "REJECTED", "SYNC_FAILED", "INTERRUPTED", "DEFERRED"].contains(status) {
                notice = nil
                error = response["message"] as? String ?? "Operazione non completata. Controlla gli errori del calendario e lo stato di Capture."
                try await reconcile(version: version); return false
            }
            notice = response["message"] as? String ?? (status == "PENDING" ? "Richiesta inviata, non ancora confermata dal registratore." : status == "RECORDING" ? "Il registratore ha confermato l’acquisizione del microfono." : "Operazione completata.")
            pendingRequest = status == "PENDING" ? response["requestID"] as? String : nil
            try await reconcile(version: version); return true
        } catch {
            if version == revision { self.notice = nil; self.error = error.localizedDescription }
            return false
        }
    }
    func stopNow() async {
        guard !stopping, !isPreview else { return }
        invalidateReads(); let version = revision
        stopping = true; libraryDirty = true
        defer { stopping = false; refreshAfterCommand() }
        do {
            let executable = context.launcher, workspace = context.workspace
            let data = try await Task.detached { try Self.invoke(executable, workspace, "stop", ["--wait-seconds", "10"], nil) }.value
            let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
            let status = result["status"] as? String ?? ""
            if ["FAILED", "REJECTED"].contains(status) { error = result["message"] as? String ?? "Salvataggio non riuscito." }
            else if status == "PENDING" {
                pendingRequest = result["requestID"] as? String
                notice = "Stop richiesto, in attesa della conferma del registratore."
            } else if ["COMPLETED", "PARTIAL"].contains(status) { notice = status == "PARTIAL" ? "Audio salvato come registrazione parziale." : "Audio salvato." }
            else { throw NSError(domain: "Capture", code: 1, userInfo: [NSLocalizedDescriptionKey: "Conferma di salvataggio non valida."]) }
            // Status does not acquire the calendar sync lock; stop remains usable
            // while a slow calendar download is in progress.
            let stateData = try await Task.detached { try Self.invoke(executable, workspace, "status", [], nil) }.value
            let state = try JSONDecoder().decode(CaptureStatus.self, from: stateData)
            guard version == revision else { return }
            if var next = snapshot {
                next.running = state.running; next.runtime = state.runtime
                next.enabled = state.enabled; next.paused = state.paused
                publish(next, recordings: nil, queue: queue)
            }
        } catch { if version == revision { self.error = error.localizedDescription } }
    }
    private func resolvePending() {
        guard let id = pendingRequest, let response = snapshot?.responses?.first(where: { $0.requestID == id }) else { return }
        pendingRequest = nil
        if ["FAILED", "REJECTED", "INTERRUPTED"].contains(response.status) {
            error = response.message ?? "Richiesta non completata."
            notice = nil
        } else { notice = "Il registratore ha confermato la richiesta." }
    }

    private func fetchLibrary(version: UInt64) async throws -> [CaptureRecording] {
        let executable = context.launcher, workspace = context.workspace
        let value = try await Task.detached {
            try JSONDecoder().decode(CaptureLibrary.self, from: Self.invoke(executable, workspace, "library", [], nil, group: "transcription-queue"))
        }.value
        if version == revision {
            let nextLessons = value.lessons ?? []
            if !Self.equal(libraryLessons, nextLessons) { libraryLessons = nextLessons; lessonProjectionDirty = true }
            let nextTranscripts = value.transcripts ?? []
            if !Self.equal(transcripts, nextTranscripts) { transcripts = nextTranscripts; lessonProjectionDirty = true }
            if recordingFolder != value.folder { recordingFolder = value.folder }
            if folderConfigured != (value.folderConfigured ?? false) { folderConfigured = value.folderConfigured ?? false }
        }
        return value.recordings
    }

    func queueAction(_ action: String, arguments: [String] = [], payload: [String: Any]? = nil) async {
        guard !queueBusy, !busy, !isPreview else { return }
        invalidateReads(); let version = revision
        queueBusy = true; error = nil; notice = nil
        defer { queueBusy = false; if version != revision { refreshAfterCommand() } }
        do {
            let executable = context.launcher, workspace = context.workspace
            let input = try payload.map { try JSONSerialization.data(withJSONObject: $0) }
            let data = try await Task.detached { try Self.invoke(executable, workspace, action, arguments, input, group: "transcription-queue") }.value
            let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
            let status = result["status"] as? String ?? ""
            guard !status.isEmpty else { throw NSError(domain: "Capture", code: 1, userInfo: [NSLocalizedDescriptionKey: "Risposta della coda non valida. Aggiorna MyNotes e riprova."]) }
            guard version == revision else { return }
            if ["FAILED", "REJECTED", "NEEDS_REVIEW", "BUSY", "INTERRUPTED", "DEFERRED"].contains(status) {
                error = Self.queueMessage(result["message"] as? String) ?? "Operazione non completata. Controlla la registrazione e riprova."
            } else if status == "QUEUED", let added = result["added"] as? Int {
                let skipped = result["skipped"] as? [[String: Any]] ?? []
                var reasons: [String] = []
                for item in skipped {
                    let blockers = item["blocking_reasons"] as? [[String: Any]] ?? []
                    for blocker in blockers {
                        if let message = Self.queueMessage(blocker["message"] as? String), !reasons.contains(message) { reasons.append(message) }
                    }
                    if blockers.isEmpty && item["reason"] as? String == "EXISTING_TRANSCRIPT_NEEDS_REVIEW" {
                        let message = "La trascrizione esistente richiede una verifica prima di riprovare."
                        if !reasons.contains(message) { reasons.append(message) }
                    }
                }
                let details = reasons.prefix(3).joined(separator: " ")
                if added == 0 {
                    if !details.isEmpty { error = "Nessuna nuova trascrizione aggiunta. " + details }
                    else if (result["completed_reused"] as? Int ?? 0) > 0 { notice = "Trascrizione esistente riutilizzata. Copia TXT e archiviazione aggiornate." }
                    else { notice = "Nessuna nuova trascrizione aggiunta alla coda." }
                } else {
                    notice = (added == 1 ? "1 registrazione aggiunta alla coda." : "\(added) registrazioni aggiunte alla coda.") + (details.isEmpty ? "" : " Registrazioni escluse: " + details)
                }
            } else if ["OK", "ASSIGNED", "PAUSED", "RESUMED", "CANCELLED", "STOPPED", "RUNNING", "COMPLETED"].contains(status) {
                notice = (action == "import-audio" ? (result["imported"] as? [[String: Any]]).map(Self.importNotice) : nil)
                    ?? Self.queueMessage(result["message"] as? String) ?? "Operazione completata."
            } else {
                error = "Risposta della coda non riconosciuta. Aggiorna MyNotes e riprova."
            }
            if let notes = result["notices"] as? [[String: Any]], error == nil {
                let messages = Set(notes.compactMap { Self.queueMessage($0["message"] as? String) })
                if !messages.isEmpty { notice = (notice ?? "") + " " + messages.sorted().joined(separator: " ") }
            }
            try await reconcile(version: version, includeLibrary: true)
            if let imported = result["imported"] as? [[String: Any]], let id = imported.first?["recording_id"] as? String { importedRecordingID = id }
        } catch { if version == revision { self.notice = nil; self.error = error.localizedDescription } }
    }

    func recordingAction(_ action: String, item: CaptureRecording) async {
        guard let arguments = item.arguments(for: action, parallel: queue?.parallel ?? 1) else {
            notice = nil
            error = "Il comando non è disponibile per questa registrazione. Premi Aggiorna per ricaricare lo stato."
            return
        }
        await queueAction(action, arguments: arguments)
        if error == nil, let message = notice { notice = "\(item.title): \(message)" }
    }

    func enqueueSelection(_ items: [CaptureRecording], selectedCount: Int) async {
        guard !queueBusy, !busy, !isPreview else { return }
        let ready = items.filter { CaptureRecordingFilter.ready.includes($0) }
        guard !ready.isEmpty else { error = "Nessun audio selezionato è pronto da trascrivere."; return }
        invalidateReads(); let version = revision
        queueBusy = true; notice = nil; error = nil
        defer { queueBusy = false }
        var added = 0
        var problems: [String] = []
        var information: Set<String> = []
        let parallel = queue?.parallel ?? 1
        for item in ready {
            do {
                let executable = context.launcher, workspace = context.workspace
                let data = try await Task.detached { try Self.invoke(executable, workspace, "enqueue", ["--recording", item.id, "--parallel", String(parallel)], nil, group: "transcription-queue") }.value
                let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
                guard result["status"] as? String == "QUEUED" else {
                    throw NSError(domain: "Capture", code: 1, userInfo: [NSLocalizedDescriptionKey: Self.queueMessage(result["message"] as? String) ?? "Inserimento non riuscito."])
                }
                added += result["added"] as? Int ?? 0
                if let notes = result["notices"] as? [[String: Any]] {
                    for note in notes {
                        if let message = Self.queueMessage(note["message"] as? String) { information.insert(message) }
                    }
                }
                if let skipped = result["skipped"] as? [[String: Any]], !skipped.isEmpty { problems.append("\(item.title): audio non più pronto.") }
            } catch { problems.append("\(item.title): \(error.localizedDescription)") }
        }
        let excluded = max(0, selectedCount-ready.count)
        notice = (added == 1 ? "1 registrazione aggiunta alla coda." : "\(added) registrazioni aggiunte alla coda.") + (excluded > 0 ? " \(excluded) escluse perché non pronte." : "")
        if !information.isEmpty { notice = (notice ?? "") + " " + information.sorted().joined(separator: " ") }
        if !problems.isEmpty { error = problems.prefix(3).joined(separator: " ") }
        do { try await reconcile(version: version, includeLibrary: true) }
        catch { refreshWarning = "Impossibile aggiornare la vista. Premi Aggiorna per verificare i lavori aggiunti." }
    }

    func openAudio(_ path: String) {
        notice = nil; error = nil
        guard FileManager.default.fileExists(atPath: path) else {
            error = "Audio non disponibile in questa posizione. Premi Aggiorna oppure ricollega il file."
            return
        }
        guard let player = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.QuickTimePlayerX") else {
            error = "QuickTime Player non è disponibile. Usa Mostra nel Finder per aprire l’audio con un altro lettore."
            return
        }
        NSWorkspace.shared.open([URL(fileURLWithPath: path)], withApplicationAt: player, configuration: NSWorkspace.OpenConfiguration()) { [weak self] _, failure in
            if let failure {
                let message = failure.localizedDescription
                Task { @MainActor [weak self] in self?.error = "Impossibile aprire l’audio in QuickTime: \(message)" }
            }
        }
    }
    func openFile(_ path: String) {
        notice = nil; error = nil
        guard FileManager.default.fileExists(atPath: path), NSWorkspace.shared.open(URL(fileURLWithPath: path)) else {
            error = "Impossibile aprire il file. Potrebbe essere stato spostato o non essere disponibile sul Mac. Premi Aggiorna per controllare il collegamento."
            return
        }
    }
    func revealFile(_ path: String) {
        notice = nil; error = nil
        guard FileManager.default.fileExists(atPath: path) else {
            error = "Il file non è più in questa posizione. Premi Aggiorna oppure ricollega l’audio."
            return
        }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    func addCourse(_ name: String) async -> Bool {
        guard !busy, !queueBusy, !isPreview else { return false }
        invalidateReads(); let version = revision
        busy = true
        defer { busy = false; if version != revision { refreshAfterCommand() } }
        do {
            let executable = context.launcher, workspace = context.workspace
            let data = try await Task.detached { try Self.invoke(executable, workspace, "add", ["--name", name, "--defer-context", "--json"], nil, group: "course") }.value
            let object = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            guard version == revision else { return false }
            createdCourse = (object?["course"] as? [String: Any])?["code"] as? String
            try await reconcile(version: version)
            notice = object?["status"] as? String == "EXISTS" ? "Il corso esiste già ed è stato selezionato." : "Corso aggiunto. Puoi già registrare; completerai il contesto nella prossima chat."
            return createdCourse != nil
        } catch { if version == revision { self.error = error.localizedDescription }; return false }
    }
}

struct CaptureWindowLease: NSViewRepresentable {
    func makeNSView(context: Context) -> LeaseView { LeaseView() }
    func updateNSView(_ nsView: LeaseView, context: Context) {}
    final class LeaseView: NSView {
        private var timer: Timer?
        private var observers: [NSObjectProtocol] = []
        private var session = UUID().uuidString.lowercased()
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard ProcessInfo.processInfo.environment["MYNOTES_CAPTURE_PREVIEW"] == nil else { return }
            if let window, timer == nil {
                session = UUID().uuidString.lowercased()
                send("heartbeat")
                timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.send("heartbeat") }
                for name in [NSWindow.willCloseNotification, NSApplication.willTerminateNotification] {
                    observers.append(NotificationCenter.default.addObserver(forName: name, object: name == NSWindow.willCloseNotification ? window : nil, queue: .main) { [weak self] _ in self?.closeLease() })
                }
            } else if window == nil {
                closeLease()
                for observer in observers { NotificationCenter.default.removeObserver(observer) }; observers = []
            }
        }
        private func closeLease() {
            timer?.invalidate(); timer = nil
            // Close synchronously: the application may terminate before a CLI
            // task starts. The tombstone rejects late in-flight heartbeats.
            let path = URL(fileURLWithPath: CaptureContext().workspace).appendingPathComponent("state/transcription-queue/ui.json")
            let closed = path.deletingLastPathComponent().appendingPathComponent("closed")
            try? FileManager.default.createDirectory(at: closed, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try? Data().write(to: closed.appendingPathComponent(session), options: .atomic)
            if let data = try? Data(contentsOf: path), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any], object["session"] as? String == session,
               let output = try? JSONSerialization.data(withJSONObject: ["session": session, "expires_at": 0, "closed": true]) { try? output.write(to: path, options: .atomic) }
            send("close")
        }
        private func send(_ action: String) {
            let ctx = CaptureContext(), id = session
            Task.detached { _ = try? CaptureModel.invoke(ctx.launcher, ctx.workspace, action, ["--session", id], nil, group: "transcription-queue") }
        }
        deinit { timer?.invalidate(); for observer in observers { NotificationCenter.default.removeObserver(observer) } }
    }
}
private final class CaptureErrorBytes: @unchecked Sendable { var data = Data() }
private struct CaptureStatus: Decodable { var running: Bool?; var runtime: CaptureRuntime; var enabled: Bool; var paused: Bool }

struct CaptureAudioInspection: Decodable, Identifiable {
    var duplicate: Bool?
    var nameCollision: Bool?
    var recordedAt: String?
    enum CodingKeys: String, CodingKey { case path, name, size, duration, duplicate; case nameCollision = "name_collision"; case recordedAt = "recorded_at" }
    var path: String
    var name: String
    var duration: Double?
    var size: Int64
    var id: String { path }
}

extension CaptureModel {
    func inspectAudio(_ urls: [URL]) async throws -> [CaptureAudioInspection] {
        let executable = context.launcher, workspace = context.workspace
        let payload = try JSONSerialization.data(withJSONObject: ["paths": urls.map(\.path)])
        let data = try await Task.detached { try Self.invoke(executable, workspace, "inspect-audio", [], payload, group: "transcription-queue") }.value
        struct Inspection: Decodable { var files: [CaptureAudioInspection] }
        return try JSONDecoder().decode(Inspection.self, from: data).files
    }
    func trashAudio(_ audio: CaptureRecording) async {
        guard !busy, !queueBusy, !isPreview else { return }
        invalidateReads(); let version = revision
        queueBusy = true; error = nil; notice = nil
        defer { queueBusy = false }
        let executable = context.launcher, workspace = context.workspace
        var restore = false
        do {
            let data = try await Task.detached { try Self.invoke(executable, workspace, "prepare-trash", ["--recording", audio.id], nil, group: "transcription-queue") }.value
            let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
            guard result["status"] as? String == "OK", let path = result["path"] as? String else {
                throw NSError(domain: "Capture", code: 1, userInfo: [NSLocalizedDescriptionKey: "Impossibile preparare lo spostamento nel Cestino."])
            }
            restore = result["was_excluded"] as? Bool != true
            try await recycleLibraryFile(at: path)
            notice = "Audio spostato nel Cestino. Trascrizioni e altri audio sono conservati."
        } catch {
            var message = error.localizedDescription
            if restore {
                do {
                    _ = try await Task.detached { try Self.invoke(executable, workspace, "restore-audio", ["--recording", audio.id], nil, group: "transcription-queue") }.value
                } catch {
                    message += " Impossibile ripristinare lo stato della sorgente. Usa «Ripristina audio» per riattivarla."
                }
            }
            self.error = message
        }
        do {
            try await reconcile(version: version, includeLibrary: true)
        } catch {
            refreshWarning = "Impossibile aggiornare la Raccolta. Premi Aggiorna per riprovare."
        }
    }
}
