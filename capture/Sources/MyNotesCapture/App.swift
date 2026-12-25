import AppKit
import AVFoundation
import Foundation
import UserNotifications
import Darwin

#if !CAPTURE_TESTS
@main
struct CaptureMain {
    @MainActor private static var delegate: CaptureApp?
    @MainActor static func main() {
        setbuf(stdout, nil)
        let arguments = CommandLine.arguments
        guard let position = arguments.firstIndex(of: "--workspace"), arguments.indices.contains(position + 1) else {
            fputs("MyNotes Capture requires --workspace PATH\n", stderr); exit(2)
        }
        do {
            let engine = try CaptureEngine(workspace: URL(fileURLWithPath: arguments[position + 1]))
            let app = NSApplication.shared
            let controller = CaptureApp(engine: engine)
            delegate = controller
            app.delegate = controller
            app.run()
        } catch {
            fputs("MyNotes Capture: \(error.localizedDescription)\n", stderr); exit(2)
        }
    }
}

#endif

@MainActor
final class CaptureEngine: NSObject {
    let workspace: URL
    let directory: URL
    private let configurationURL: URL
    private let scheduleURL: URL
    private let instanceLock: InstanceLock
    private var timer: DispatchSourceTimer?
    private var watchers: [DispatchSourceFileSystemObject] = []
    private var config: CaptureConfiguration
    private(set) var lectures: [Lecture] = []
    private(set) var sessions: [Session] = []
    private var recorder: SegmentedRecorder?
    private var current: Session?
    private var updateLease: InstanceLock?
    private let updateLockURL: URL
    private var powerActivity: NSObjectProtocol?
    private var sleeping = false
    private var exporting = Set<String>()
    /// The start each lesson had when it was recorded.
    private var attempted: [String: Date] = [:]
    // A microphone lost or busy for a moment must not cost the rest of the lesson.
    private var retryAt: [String: Date] = [:]
    private var unstable = Set<String>()
    // Started by hand, so in no calendar, and waiting for its microphone.
    private var waiting: Lecture?
    private var permissionBlocked = Set<String>()
    private var automaticRecoveryAttempted = Set<String>()
    private var scheduleIssues: [String] = []
    private var blockedEvents: [String: String] = [:]
    private var warned = Set<String>()
    private var processing = Set<String>()
    private var syncProcess: Process?
    private var configurationProcess: Process?
    private var reloadError: String?
    private var nextSyncCheck = Date.distantPast
    private var title = "Starting"
    private var detail = ""
    private let authorization: () -> Bool
    private let makeRecorder: @MainActor (URL, [URL]) -> SegmentedRecorder
    private let freeSpace: (URL) -> Int64?
    private static let diskFull = "The disk is full: free some space. The recording is safe, and is saved by itself when there is room"
    var onChange: ((String, String, Bool) -> Void)?
    var onNotice: ((String, String) -> Void)?
    var isRecording: Bool { recorder?.isRecording == true }
    var staysAwake: Bool { powerActivity != nil }
    /// The attempt that has lost its microphone and would be tried again.
    var waitingSession: Session? {
        sessions.filter { ["INTERRUPTED", "FAILED"].contains($0.status) && !$0.isTest && $0.stopped != true
            && $0.event.isCurrent(Date()) && retryAt[$0.event.id] != nil }
            .max { ($0.actualStop ?? .distantPast) < ($1.actualStop ?? .distantPast) }
    }
    var outputDirectory: URL { URL(fileURLWithPath: config.outputDirectory) }
    var paused: Bool { config.paused }
    /// What "Start" in the menu records: the lesson that is on now, also one stopped by mistake, or one about to begin.
    func startable(now: Date) -> Lecture? {
        lectures.first { $0.eligibility == "SCHEDULED" && $0.startsAt.addingTimeInterval(-30 * 60) <= now && now < $0.endsAt
            && (stoppedByStudent($0) || !isRecorded($0)) }
    }
    var nextLecture: Lecture? { lectures.first { $0.eligibility == "SCHEDULED" && $0.endsAt > Date() && !outputExists($0) } }

    init(workspace: URL, authorization: @escaping () -> Bool = { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized },
         makeRecorder: @escaping @MainActor (URL, [URL]) -> SegmentedRecorder = { SegmentedRecorder(directory: $0, initialSegments: $1) },
         freeSpace: @escaping (URL) -> Int64? = { SegmentAssembler.freeSpace(at: $0) }) throws {
        self.workspace = workspace.standardizedFileURL
        directory = workspace.appendingPathComponent("state/capture")
        configurationURL = workspace.appendingPathComponent("config/capture.json")
        scheduleURL = directory.appendingPathComponent("schedule.json")
        config = try CaptureJSON.load(CaptureConfiguration.self, from: configurationURL)
        guard config.schemaVersion == 1 else { throw CaptureFailure.message("Unsupported Capture configuration") }
        // A global process lock complements the workspace lock and prevents
        // recordings in two workspaces from competing for the same microphone.
        let home = ProcessInfo.processInfo.environment["MYNOTES_CAPTURE_HOME"].map { URL(fileURLWithPath: $0) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/MyNotes/Capture")
        instanceLock = try InstanceLock(url: home.appendingPathComponent("app.lock"))
        updateLockURL = home.appendingPathComponent("update.lock")
        self.authorization = authorization
        self.makeRecorder = makeRecorder
        self.freeSpace = freeSpace
        super.init()
        for name in ["requests", "responses", "sessions"] {
            try FileManager.default.createDirectory(at: directory.appendingPathComponent(name), withIntermediateDirectories: true)
        }
        try reload()
        loadSessions()
        for index in sessions.indices where ["RECORDING", "EXPORTING"].contains(sessions[index].status) {
            sessions[index].status = "INTERRUPTED"
            sessions[index].partial = true
            sessions[index].reason = "App restarted during recording; preserved segments"
            if sessions[index].actualStop == nil { sessions[index].actualStop = Date() }
            sessions[index].segments = SegmentedRecorder.staged(in: sessions[index].directory, listed: sessions[index].segments)
            try saveSession(sessions[index])
        }
    }

    func start() {
        for name in [Notification.Name.NSSystemClockDidChange, .NSSystemTimeZoneDidChange, .NSCalendarDayChanged] {
            NotificationCenter.default.addObserver(self, selector: #selector(clockChanged), name: name, object: nil)
        }
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(willSleep), name: NSWorkspace.willSleepNotification, object: nil)
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(didWake), name: NSWorkspace.didWakeNotification, object: nil)
        for url in [configurationURL.deletingLastPathComponent(), directory.appendingPathComponent("requests")] {
            watch(url)
        }
        evaluate(now: Date())
        recoverAutomatic()
    }

    private func watch(_ url: URL) {
        let descriptor = open(url.path, O_EVTONLY)
        guard descriptor >= 0 else { return }
        let source = DispatchSource.makeFileSystemObjectSource(fileDescriptor: descriptor, eventMask: [.write, .rename], queue: .main)
        source.setEventHandler { [weak self] in
            Task { @MainActor [weak self] in self?.evaluate(now: Date()) }
        }
        source.setCancelHandler { close(descriptor) }
        source.resume()
        watchers.append(source)
    }

    private func reload() throws {
        let next = try CaptureJSON.load(CaptureConfiguration.self, from: configurationURL)
        let schedule = try CaptureJSON.load(Schedule.self, from: scheduleURL)
        guard next.schemaVersion == 1, schedule.schemaVersion == 1 else { throw CaptureFailure.message("Unsupported Capture schema") }
        let checked = schedule.recordingEvents(next.courseCodes)
        config = next
        scheduleIssues = checked.issues
        blockedEvents = [:]
        let scheduledIDs = Set(schedule.events.filter { $0.eligibility == "SCHEDULED" }.map(\.id))
        for event in checked.events where event.eligibility == "NEEDS_REVIEW" && scheduledIDs.contains(event.id) {
            blockedEvents[event.id] = event.reason
        }
        // The current session keeps its own copy of the event: see followTimetable.
        lectures = checked.events
    }

    func evaluate(now: Date) {
        guard !sleeping else { return }
        do { try reload(); reloadError = nil }
        catch { reloadError = error.localizedDescription; announce("Configuration error", error.localizedDescription, notice: true) }
        if !permissionBlocked.isEmpty && authorization() {
            for id in permissionBlocked { attempted[id] = nil }
            permissionBlocked.removeAll()
        }
        handleRequests(now: now)
        followTimetable()
        if let session = current {
            if !isRecording { failRecording(CaptureFailure.message("Microphone recorder stopped")) }
            else if now >= session.event.stopAt { finish(interrupted: false, reason: "Scheduled end") }
        }
        reconcilePast(now: now)
        if let event = waiting, !event.isCurrent(now) || isRecorded(event) { waiting = nil }
        if current == nil && config.enabled && reloadError == nil {
            if let event = due(now).first(where: { (retryAt[$0.id] ?? .distantPast) <= now }) {
                do { try begin(event, now: now) }
                catch {
                    let firstFailure = retryAt[event.id] == nil
                    if !error.localizedDescription.contains("Capture is already running") {
                        if let failure = error as? CaptureFailure, case .microphonePermission = failure {
                            attempted[event.id] = event.startsAt
                            permissionBlocked.insert(event.id)
                        } else { retryAt[event.id] = now.addingTimeInterval(30) }
                        if !sessions.contains(where: { $0.isAttempt(of: event) && $0.status == "FAILED" }) {
                            let failure = Session(id: UUID().uuidString, event: event, directory: "", actualStart: now, actualStop: now,
                                                  status: "FAILED", partial: true, reason: error.localizedDescription, segments: [], isTest: false)
                            try? saveSession(failure)
                        }
                    }
                    if current == nil && exporting.isEmpty { updateLease = nil }
                    announce("Could not start \(event.lectureID)", error.localizedDescription, notice: firstFailure)
                }
            }
        }
        if current == nil {
            if let reloadError { announce("Configuration error", reloadError) }
            else if !exporting.isEmpty { announce("Saving audio", "Keep Capture open until export finishes") }
            else if !config.enabled { announce("Capture disabled", "Enable through your MyNotes agent") }
            else if config.paused && waiting == nil { announce("Capture paused", "Current recordings are not affected by pause") }
            else if let latest = sessions.max(by: { $0.actualStart < $1.actualStart }), latest.status == "FAILED" {
                announce("Recording failed", "\(latest.event.lectureID): \(latest.reason)")
            }
            else if !scheduleIssues.isEmpty { announce("Calendar needs attention", scheduleIssues.joined(separator: "\n")) }
            else if let next = nextLecture {
                if next.startsAt.timeIntervalSince(now) <= 300 && warned.insert(next.id).inserted {
                    onNotice?("Next: \(next.lectureID)", display(next.startsAt, timezone: next.timezone))
                }
                announce("Next: \(next.lectureID)", display(next.startsAt, timezone: next.timezone))
            } else { announce("No pending lecture", "Configure the timetable through your MyNotes agent") }
        }
        recoverAutomatic(now: now)
        if now >= nextSyncCheck { syncCalendar() }
        // Also while it waits to try a lost microphone again.
        keepAwake(current != nil || config.enabled && !due(now).isEmpty)
        persistRuntime()
        // Calendar deadlines use wall time and are reconciled on every wake.
        var delay: TimeInterval = 30
        if let active = current { delay = min(delay, max(0.1, active.event.stopAt.timeIntervalSince(now))) }
        if config.enabled && !config.paused, let next = lectures.first(where: { $0.recordAt > now && $0.eligibility == "SCHEDULED" }) {
            delay = min(delay, max(0.1, next.recordAt.timeIntervalSince(now)))
        }
        if let retry = retryAt.values.filter({ $0 > now }).min() { delay = min(delay, max(0.1, retry.timeIntervalSince(now))) }
        timer?.cancel()
        let nextTimer = DispatchSource.makeTimerSource(queue: .main)
        nextTimer.schedule(wallDeadline: .now() + delay, leeway: .milliseconds(100))
        nextTimer.setEventHandler { [weak self] in Task { @MainActor in self?.evaluate(now: Date()) } }
        nextTimer.resume(); timer = nextTimer
    }

    /// A lesson that now ends later in the calendar is recorded to its new end. An earlier end cuts nothing short.
    private func followTimetable() {
        guard var session = current, !session.isTest,
              let event = lectures.first(where: { session.isAttempt(of: $0) }), event.eligibility == "SCHEDULED",
              event.stopAt > session.event.stopAt else { return }
        session.event.endsAt = max(event.endsAt, session.event.endsAt)
        session.event.stopAt = event.stopAt
        current = session
        do { try saveSession(session) }
        catch { announce("State write failed", error.localizedDescription, notice: true) }
        announce("Recording \(event.lectureID)", "Stops at \(display(event.stopAt, timezone: event.timezone))")
    }

    /// The lessons to record now, also one that waits before its next attempt.
    private func due(_ now: Date) -> [Lecture] {
        // A recording started by hand goes on before the calendar, and also while automatic recording is paused.
        let candidates: [Lecture] = waiting.map { [$0] } ?? (config.paused ? [] : begun(now) + lectures)
        return candidates.filter { $0.isCurrent(now) && !isRecorded($0) && !wasAttempted($0) && !stoppedByStudent($0) && !isExporting($0) }
    }

    /// Lessons interrupted while they were recorded, over which the timetable has put another one since:
    /// the one already begun goes on, to the end it had.
    private func begun(_ now: Date) -> [Lecture] {
        sessions.filter { session in
            ["INTERRUPTED", "FAILED"].contains(session.status) && !session.isTest && !session.segments.isEmpty && session.event.isCurrent(now)
                && lectures.contains { ($0.eligibility == "CONFLICT" || blockedEvents[$0.id] != nil) && session.isAttempt(of: $0) }
        }.map(\.event)
    }

    /// A Mac left alone in class would fall asleep, and lose the lesson.
    private func keepAwake(_ wanted: Bool) {
        if wanted && powerActivity == nil {
            powerActivity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleSystemSleepDisabled, .suddenTerminationDisabled], reason: "Recording a lesson")
        } else if !wanted, let activity = powerActivity {
            ProcessInfo.processInfo.endActivity(activity)
            powerActivity = nil
        }
    }

    func startSelected(now: Date = Date()) {
        guard let event = startable(now: now) else {
            announce("No lecture to start", "Only a lecture that is on now, or that starts within 30 minutes, can start from here", notice: true)
            return
        }
        do { try begin(event, now: now, allowEarly: true) }
        catch { announce("Recording could not start", error.localizedDescription, notice: true) }
    }

    private func begin(_ event: Lecture, now: Date, allowEarly: Bool = false, isTest: Bool = false, requestID: String? = nil) throws {
        guard recorder == nil else { throw CaptureFailure.message("A recording is already active") }
        guard isTest || (event.validTarget(config.courseCodes) && event.eligibility == "SCHEDULED") else {
            throw CaptureFailure.message("Event is not eligible for recording")
        }
        guard event.endsAt > now && (allowEarly || event.recordAt <= now) else {
            throw CaptureFailure.message("Recording window is unavailable")
        }
        guard authorization() else { throw CaptureFailure.microphonePermission }
        // What the student stopped only the student starts again: the rest of the lesson is another file.
        if !isTest && !stoppedByStudent(event) {
            guard !isRecorded(event) else { throw CaptureFailure.message("Existing recording retained") }
            guard !isExporting(event) else { throw CaptureFailure.message("This lecture is being exported") }
        }
        if updateLease == nil { updateLease = try InstanceLock(url: updateLockURL) }
        let earlier = isTest ? [] : sessions.filter { $0.isAttempt(of: event) && ["INTERRUPTED", "FAILED"].contains($0.status) && !$0.isTest && !exporting.contains($0.id) }
        var session: Session
        if let previous = earlier.filter({ !$0.segments.isEmpty && !$0.directory.isEmpty }).max(by: { $0.actualStart < $1.actualStart }) {
            session = previous
            // Also when the timetable has changed since: one file for the lesson, to the end it has now.
            session.event.endsAt = event.endsAt
            session.event.stopAt = event.stopAt
            session.actualStop = nil
            session.partial = true
            session.reason = "Resumed after interruption; audio contains a gap"
            session.status = "RECORDING"
            session.stopped = nil
        } else {
            // A failed attempt without audio keeps its identity: retries must not pile up.
            let id = earlier.first { $0.segments.isEmpty }?.id ?? UUID().uuidString
            let stage = URL(fileURLWithPath: config.stageDirectory).appendingPathComponent(isTest ? "tests/\(id)" : id)
            session = Session(id: id, event: event, directory: stage.path, actualStart: now,
                              status: "RECORDING", partial: now > event.startsAt.addingTimeInterval(5),
                              reason: now > event.startsAt.addingTimeInterval(5) ? "Started late; beginning of the lesson was not recorded" : "", segments: [], isTest: isTest)
        }
        session.requestID = requestID
        if session.destinationDirectory == nil { session.destinationDirectory = config.outputDirectory }
        let next = makeRecorder(URL(fileURLWithPath: session.directory), session.segments.map { URL(fileURLWithPath: $0) })
        current = session
        next.onSegment = { [weak self] urls in
            guard let self, var current = self.current else { return }
            current.segments = urls.map(\.path)
            self.current = current
            do { try self.saveSession(current) }
            catch { self.failRecording(error) }
        }
        next.onError = { [weak self] error in self?.failRecording(error) }
        recorder = next
        do {
            try saveSession(session)
            try next.start()
            guard isRecording else { throw CaptureFailure.message("Recorder unavailable") }
        } catch {
            _ = next.stop(); recorder = nil
            if var failed = current {
                failed.status = "FAILED"; failed.actualStop = now; failed.partial = true; failed.reason = error.localizedDescription
                try? saveSession(failed)
            }
            current = nil
            if exporting.isEmpty { updateLease = nil }
            throw error
        }
        attempted[event.id] = event.startsAt
        if !isTest { waiting = nil }
        keepAwake(true)
        announce(isTest ? "Microphone test: REC" : "Recording \(event.lectureID)", "Stops at \(display(event.stopAt, timezone: event.timezone))", notice: !unstable.contains(event.id))
        persistRuntime()
    }

    private func failRecording(_ error: Error) {
        // Headphones unplugged, device changed: record the rest of the lesson into the same attempt.
        // A microphone that keeps failing is retried more slowly and announced once.
        var notice = true
        if let event = current?.event {
            let repeated = retryAt[event.id].map { Date().timeIntervalSince($0) < 60 } ?? false
            if repeated { notice = unstable.insert(event.id).inserted } else { unstable.remove(event.id) }
            attempted[event.id] = nil
            retryAt[event.id] = Date().addingTimeInterval(repeated ? 30 : 5)
            if event.sourceID == "manual" { waiting = event }
            Task { @MainActor [weak self] in self?.evaluate(now: Date()) }
        }
        finish(interrupted: true, reason: error.localizedDescription, failed: true)
        announce("Recording failed", error.localizedDescription, notice: notice)
    }

    func stopByStudent(requestID: String? = nil) {
        finish(interrupted: false, reason: "Stopped manually", requestID: requestID, byStudent: true)
    }

    private func finish(interrupted: Bool, reason: String, failed: Bool = false, requestID: String? = nil, byStudent: Bool = false) {
        guard var session = current ?? (byStudent ? waitingSession : nil) else {
            if let requestID { respond(requestID, status: "REJECTED", message: "No active recording") }
            return
        }
        session.segments = recorder?.stop().map(\.path) ?? session.segments
        recorder = nil; current = nil
        // After a lost microphone evaluate decides: the lesson may still be waiting for it.
        if !failed { keepAwake(false) }
        if byStudent {
            session.stopped = true
            if !session.isTest { waiting = nil }
        }
        session.actualStop = Date()
        session.partial = session.partial || interrupted || Date() < session.event.endsAt.addingTimeInterval(-5)
        session.reason = session.finalReason(reason)
        if let requestID { session.requestID = requestID }
        session.status = interrupted ? (failed ? "FAILED" : "INTERRUPTED") : "EXPORTING"
        do { try saveSession(session) }
        catch { announce("State write failed", error.localizedDescription, notice: true) }
        if interrupted {
            if exporting.isEmpty { updateLease = nil }
            if let requestID { respond(requestID, status: "FAILED", message: reason, session: session) }
            persistRuntime()
            return
        }
        export(session, requestID: requestID)
    }

    @discardableResult private func export(_ staged: Session, requestID: String? = nil, completion: ((Bool) -> Void)? = nil) -> Bool {
        guard !exporting.contains(staged.id) else { completion?(false); return false }
        do { if updateLease == nil { updateLease = try InstanceLock(url: updateLockURL) } }
        catch { completion?(false); return false }
        let folder = URL(fileURLWithPath: staged.destinationDirectory ?? config.outputDirectory)
        let input = staged.isTest ? staged : withFreeName(staged, in: folder)
        exporting.insert(input.id)
        if current == nil { announce("Saving audio", "Keep Capture open until export finishes") }
        persistRuntime()
        Task { @MainActor [weak self] in
            guard let self else { return }
            var session = input
            let destination = session.isTest ? URL(fileURLWithPath: session.directory).appendingPathComponent("microphone-test.m4a")
                : folder.appendingPathComponent(session.event.filename)
            do {
                session.durationSeconds = try await SegmentAssembler.assemble(session.segments.map { URL(fileURLWithPath: $0) }, to: destination, keepGoing: session.partial)
                session.outputPath = destination.path
                session.status = session.partial ? "PARTIAL" : "COMPLETED"
                if session.isTest { try CaptureJSON.save(session, to: destination.appendingPathExtension("capture.json")) }
                try self.saveSession(session)
                if let requestID { self.respond(requestID, status: session.status, message: "Audio saved", session: session) }
                self.announce("Saved \(session.event.lectureID)", session.partial ? "Partial recording: \(destination.lastPathComponent)" : destination.lastPathComponent, notice: true)
                completion?(true)
            } catch {
                session.status = "FAILED"; session.partial = true
                let room = self.hasRoom(for: session)
                session.reason = room ? error.localizedDescription : Self.diskFull
                if !room { self.automaticRecoveryAttempted.remove(session.id) }
                try? self.saveSession(session)
                if let requestID { self.respond(requestID, status: "FAILED", message: session.reason, session: session) }
                self.announce("Audio export failed", "Segments preserved: \(session.reason)", notice: true)
                completion?(false)
            }
            self.exporting.remove(input.id)
            if self.current == nil && self.exporting.isEmpty { self.updateLease = nil }
            self.persistRuntime()
            self.evaluate(now: Date())
        }
        return true
    }

    func recoverAutomatic(now: Date = Date()) {
        let eligible = RecoveryPolicy.candidates(sessions, now: now).filter {
            // A file that was saved and is not there any more was moved or deleted by the student.
            !$0.isSaved &&
            // What the student stopped does not wait for the end of the lesson, if the app restarted before saving it.
            ($0.event.stopAt <= now || $0.stopped == true && $0.status == "INTERRUPTED") && !outputExists($0.event, of: $0) && !exporting.contains($0.id)
                && current?.event.id != $0.event.id
        }
        // Two attempts of a lesson are two files: each has its own name.
        for var session in eligible.sorted(by: { $0.actualStart < $1.actualStart }) where !automaticRecoveryAttempted.contains(session.id) {
            guard hasRoom(for: session) else {
                if session.reason != Self.diskFull {
                    session.status = "FAILED"; session.partial = true; session.reason = Self.diskFull
                    try? saveSession(session)
                    announce("Audio export failed", "Segments preserved: \(session.reason)", notice: true)
                }
                continue
            }
            session.partial = true
            session.reason = "Recovered after interruption; verify coverage"
            if export(session) { automaticRecoveryAttempted.insert(session.id) }
        }
    }

    /// Whether the file of this attempt fits on its disk. While it does not, it waits in staging and no attempt is spent.
    private func hasRoom(for session: Session) -> Bool {
        guard let free = freeSpace(URL(fileURLWithPath: session.destinationDirectory ?? config.outputDirectory)) else { return true }
        let staged = session.segments.compactMap { (try? FileManager.default.attributesOfItem(atPath: $0))?[.size] as? Int64 }.reduce(0, +)
        return free > staged + staged / 10 + 1_048_576
    }

    func recover(sessionID: String? = nil, requestID: String? = nil) {
        guard !isRecording else {
            if let requestID { respond(requestID, status: "REJECTED", message: "Recover after the current recording finishes") }
            return
        }
        var eligible = RecoveryPolicy.candidates(sessions, now: Date()).filter { !outputExists($0.event, of: $0) && !exporting.contains($0.id) }
        if let sessionID { eligible = eligible.filter { $0.id == sessionID } }
        else if RecoveryPolicy.unambiguous(eligible).count != eligible.count {
            if let requestID { respond(requestID, status: "REJECTED", message: "Multiple attempts exist; specify --session") }
            announce("Recovery needs selection", "Ask your agent to select a session ID", notice: true)
            return
        }
        guard !eligible.isEmpty else {
            if let requestID { respond(requestID, status: "REJECTED", message: "No eligible staged session") }
            return
        }
        var remaining = eligible.count
        var successes = 0
        for var session in eligible {
            session.partial = true
            session.reason = "Recovered staged recording; verify coverage"
            export(session) { [weak self] success in
                remaining -= 1
                if success { successes += 1 }
                if remaining == 0, let requestID {
                    self?.respond(requestID, status: successes == eligible.count ? "PARTIAL" : "FAILED", message: "Recovered \(successes)/\(eligible.count) attempts")
                }
            }
        }
    }

    func testMicrophone(requestID: String? = nil) {
        let now = Date()
        let event = Lecture(id: UUID().uuidString, sourceID: "test", courseCode: "TEST", lessonNumber: 1,
                            startsAt: now, endsAt: now.addingTimeInterval(60), recordAt: now, stopAt: now.addingTimeInterval(60),
                            timezone: TimeZone.current.identifier, title: "Microphone test", eligibility: "SCHEDULED", reason: "")
        do {
            try begin(event, now: now, isTest: true)
            if let requestID { respond(requestID, status: "RECORDING", message: "60-second test started", session: current) }
            evaluate(now: now)
        } catch {
            if let requestID { respond(requestID, status: "REJECTED", message: error.localizedDescription) }
            announce("Microphone test failed", error.localizedDescription, notice: true)
        }
    }

    private func handleRequests(now: Date) {
        let paths = (try? FileManager.default.contentsOfDirectory(at: directory.appendingPathComponent("requests"), includingPropertiesForKeys: nil)) ?? []
        for path in paths.sorted(by: { $0.lastPathComponent < $1.lastPathComponent }) where path.pathExtension == "json" {
            let id = path.deletingPathExtension().lastPathComponent
            let responseURL = directory.appendingPathComponent("responses/\(id).json")
            if FileManager.default.fileExists(atPath: responseURL.path) { try? FileManager.default.removeItem(at: path); continue }
            guard !processing.contains(id) else { continue }
            do {
                let request = try CaptureJSON.load(ControlRequest.self, from: path)
                guard request.id == id, request.schemaVersion == 1, request.expiresAt >= now,
                      request.createdAt <= now.addingTimeInterval(5), request.expiresAt.timeIntervalSince(request.createdAt) <= 60 else {
                    throw CaptureFailure.message("Expired or invalid request")
                }
                if let previous = sessions.first(where: { $0.requestID == id }) {
                    respond(id, status: previous.status, message: "Previously accepted action; not repeated", session: previous)
                    continue
                }
                processing.insert(id)
                switch request.action {
                case "start":
                    guard let event = request.payload.event, event.validTarget(config.courseCodes),
                          event.endsAt > event.startsAt, event.stopAt.timeIntervalSince(now) <= 12 * 3600 else {
                        throw CaptureFailure.message("Invalid manual recording")
                    }
                    try begin(event, now: now, requestID: id)
                    respond(id, status: "RECORDING", message: "Microphone recording started", session: current)
                case "stop": stopByStudent(requestID: id)
                case "test": testMicrophone(requestID: id)
                case "recover": recover(sessionID: request.payload.sessionID, requestID: id)
                default: throw CaptureFailure.message("Unknown capture action")
                }
            } catch { respond(id, status: "REJECTED", message: error.localizedDescription) }
        }
    }

    private func respond(_ id: String, status: String, message: String, session: Session? = nil) {
        guard UUID(uuidString: id) != nil || (id.count == 32 && id.allSatisfy(\.isHexDigit)) else { return }
        do {
            try CaptureJSON.save(ControlResponse(status: status, requestID: id, message: message, sessionID: session?.id, outputPath: session?.outputPath),
                                 to: directory.appendingPathComponent("responses/\(id).json"))
            try? FileManager.default.removeItem(at: directory.appendingPathComponent("requests/\(id).json"))
            processing.remove(id)
        } catch { announce("Control response failed", error.localizedDescription, notice: true) }
    }

    func syncCalendar(force: Bool = false) {
        nextSyncCheck = Date().addingTimeInterval(300)
        guard !config.sources.isEmpty else { return }
        guard syncProcess == nil else { return }
        nextSyncCheck = Date().addingTimeInterval(300)
        let process = Process()
        process.executableURL = URL(fileURLWithPath: config.pythonExecutable)
        process.arguments = ["-m", "mynotes", "capture", "sync", "--workspace", workspace.path] + (force ? [] : ["--if-due"])
        let output = Pipe(); process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] process in
            let data = output.fileHandleForReading.readDataToEndOfFile()
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.syncProcess = nil
                if process.terminationStatus != 0 {
                    let response = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
                    self.announce("Aggiornamento calendario non riuscito", response?["message"] as? String ?? "Controlla il collegamento del calendario in Capture.", notice: true)
                }
                else if force { self.announce("Calendar updated", String(data: data, encoding: .utf8) == nil ? "Check status through your agent" : "Latest timetable loaded", notice: true) }
                self.evaluate(now: Date())
            }
        }
        do { try process.run(); syncProcess = process }
        catch { announce("Calendar update unavailable", error.localizedDescription, notice: true) }
    }

    func togglePause() {
        guard configurationProcess == nil else { return }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: config.pythonExecutable)
        process.arguments = ["-m", "mynotes", "capture", config.paused ? "resume" : "pause", "--workspace", workspace.path]
        process.standardOutput = FileHandle.nullDevice; process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] process in Task { @MainActor in
            self?.configurationProcess = nil
            if process.terminationStatus != 0 { self?.announce("Pause change failed", "Use your agent to inspect configuration", notice: true) }
            self?.evaluate(now: Date())
        } }
        do { try process.run(); configurationProcess = process }
        catch { announce("Pause change failed", error.localizedDescription, notice: true) }
    }

    private func reconcilePast(now: Date) {
        for event in lectures where event.endsAt <= now && event.eligibility == "SCHEDULED" {
            guard !sessions.contains(where: { $0.event.id == event.id }) else { continue }
            let exists = outputExists(event)
            let session = Session(id: UUID().uuidString, event: event, directory: "", actualStart: now, actualStop: now,
                                  status: exists ? "EXISTING" : "MISSED", partial: !exists,
                                  reason: exists ? "Existing output retained" : "Recording window elapsed", segments: [], isTest: false)
            try? saveSession(session)
            if !exists { onNotice?("Missed: \(event.lectureID)", "No recording was captured within the scheduled window") }
        }
    }

    /// Whether the lesson is saved. With an attempt, whether that attempt is: another one of the same lesson does not hold its audio.
    func outputExists(_ event: Lecture, of attempt: Session? = nil) -> Bool {
        // A naming upgrade must not re-record or re-export an existing original.
        func own(_ session: Session) -> Bool { attempt.map { $0.id == session.id } ?? session.isAttempt(of: event) }
        let paths = [event.filename, event.legacyFilename].map { outputDirectory.appendingPathComponent($0).path }.filter { !writtenBefore($0, event) }
            + sessions.filter(own).compactMap(\.outputPath)
        // What was saved once is not saved again because the student moved it and another lesson has its name now.
        let others = attempt?.isSaved == true ? [] : Set(sessions.filter { $0.isSaved && !own($0) }.compactMap(\.outputPath))
        return paths.contains { !others.contains($0) && FileManager.default.fileExists(atPath: $0) }
    }
    /// A file older than the lesson is another one's: the numbers start again every semester, and last year's audio is still there.
    private func writtenBefore(_ path: String, _ event: Lecture) -> Bool {
        guard let written = (try? FileManager.default.attributesOfItem(atPath: path))?[.modificationDate] as? Date else { return false }
        return written < event.recordAt
    }
    /// Audio never waits because its name is taken: it gets the one of repeated titles, with date and identity.
    /// The identity is new if another recording has it, or the library would show only one of the two.
    private func withFreeName(_ session: Session, in folder: URL) -> Session {
        let event = session.event
        let saved = sessions.filter { $0.id != session.id && ($0.isSaved || exporting.contains($0.id)) }
        let taken = FileManager.default.fileExists(atPath: folder.appendingPathComponent(event.filename).path)
            || saved.contains { exporting.contains($0.id) && $0.event.filename == event.filename }
        let known = event.recordingID != nil && saved.contains { $0.event.recordingID == event.recordingID }
        guard taken || known else { return session }
        var named = session
        named.event.recordingID = UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        if taken { named.event.uniqueName = true }
        do { try saveSession(named) }
        catch { announce("State write failed", error.localizedDescription, notice: true) }
        return named
    }
    private func wasAttempted(_ event: Lecture) -> Bool { attempted[event.id].map(event.sameStart(as:)) ?? false }
    private func lastAttempt(_ event: Lecture) -> Session? {
        sessions.filter { $0.isAttempt(of: event) }.max { $0.actualStart < $1.actualStart }
    }
    private func stoppedByStudent(_ event: Lecture) -> Bool { lastAttempt(event)?.stopped == true }
    /// Saved, and not started again by the student after a stop: that attempt is protected like the first.
    private func isRecorded(_ event: Lecture) -> Bool {
        outputExists(event) && !["INTERRUPTED", "FAILED"].contains(lastAttempt(event)?.status)
    }
    private func isExporting(_ event: Lecture) -> Bool { sessions.contains { ($0.event.id == event.id || $0.event.lectureID == event.lectureID) && exporting.contains($0.id) } }
    private func loadSessions() {
        let urls = (try? FileManager.default.contentsOfDirectory(at: directory.appendingPathComponent("sessions"), includingPropertiesForKeys: nil)) ?? []
        sessions = urls.filter { $0.pathExtension == "json" }.compactMap { try? CaptureJSON.load(Session.self, from: $0) }
    }
    private func saveSession(_ session: Session) throws {
        // Memory first: with a full disk the engine still knows what it recorded.
        if let position = sessions.firstIndex(where: { $0.id == session.id }) { sessions[position] = session }
        else { sessions.append(session) }
        try CaptureJSON.save(session, to: directory.appendingPathComponent("sessions/\(session.id).json"))
    }
    private func microphonePermission() -> String {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return "AUTHORIZED"
        case .denied: return "DENIED"
        case .restricted: return "RESTRICTED"
        default: return "NOT_DETERMINED"
        }
    }
    private func persistRuntime() {
        do {
            try CaptureJSON.save(RuntimeStatus(pid: getpid(), updatedAt: Date(), recording: isRecording, exporting: !exporting.isEmpty,
                                              microphonePermission: microphonePermission(), title: title, detail: detail,
                                              currentSession: current, sessions: sessions.sorted { $0.actualStart > $1.actualStart },
                                              scheduleIssues: scheduleIssues.isEmpty ? nil : scheduleIssues,
                                              blockedEvents: blockedEvents.isEmpty ? nil : blockedEvents,
                                              waitingSession: isRecording ? nil : waitingSession),
                                 to: directory.appendingPathComponent("runtime.json"))
        } catch { fputs("Capture state write failed: \(error.localizedDescription)\n", stderr) }
    }
    private func announce(_ title: String, _ detail: String, notice: Bool = false) {
        if self.title != title || self.detail != detail {
            print("\(Date()) \(title): \(detail)")
            self.title = title; self.detail = detail
            onChange?(title, detail, isRecording)
            if notice { onNotice?(title, detail) }
        }
    }
    private func display(_ date: Date, timezone: String) -> String {
        let formatter = DateFormatter()
        formatter.timeZone = TimeZone(identifier: timezone) ?? .current
        formatter.dateFormat = "dd MMM HH:mm z"
        return formatter.string(from: date)
    }
    @objc nonisolated private func clockChanged() {
        Task { @MainActor [weak self] in
            guard let self, !self.sleeping else { return }
            self.nextSyncCheck = .distantPast
            self.evaluate(now: Date())
        }
    }
    @objc private func willSleep() { interrupt() }
    @objc func didWake() {
        sleeping = false
        for session in sessions where session.status == "INTERRUPTED" { attempted[session.event.id] = nil }
        nextSyncCheck = .distantPast
        evaluate(now: Date()); recoverAutomatic()
    }
    func interrupt() {
        sleeping = true
        timer?.cancel()
        finish(interrupted: true, reason: "macOS sleeping or app terminating")
        // The Mac may wake up at home: only a lesson of the calendar goes on by itself.
        waiting = nil
        retryAt.removeAll()
        keepAwake(false)
        persistRuntime()
    }
    func shutdown() {
        NotificationCenter.default.removeObserver(self)
        NSWorkspace.shared.notificationCenter.removeObserver(self)
        interrupt()
        syncProcess?.terminate(); configurationProcess?.terminate()
        for watcher in watchers { watcher.cancel() }
        NSWorkspace.shared.notificationCenter.removeObserver(self)
    }
}

@MainActor
final class CaptureApp: NSObject, NSApplicationDelegate {
    private let engine: CaptureEngine
    private var statusItem: NSStatusItem?
    private var terminationSignal: DispatchSourceSignal?
    private let statusLine = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    private var startItem: NSMenuItem!
    private var stopItem: NSMenuItem!
    private var pauseItem: NSMenuItem!
    init(engine: CaptureEngine) { self.engine = engine }
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        // launchctl and controlled shutdown send SIGTERM. Close the active
        // audio segment before exiting so the next launch can recover it.
        signal(SIGTERM, SIG_IGN)
        let termination = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        termination.setEventHandler { [weak self] in
            self?.engine.shutdown()
            NSApp.terminate(nil)
        }
        termination.resume()
        terminationSignal = termination
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        let menu = NSMenu()
        statusLine.isEnabled = false; menu.addItem(statusLine)
        menu.addItem(.separator())
        startItem = add("Start selected lecture", #selector(start), menu)
        stopItem = add("Stop and save", #selector(stop), menu)
        pauseItem = add("Pause automatic recording", #selector(pause), menu)
        _ = add("Record 60-second microphone test", #selector(test), menu)
        _ = add("Update calendar now", #selector(sync), menu)
        _ = add("Recover staged recordings", #selector(recover), menu)
        menu.addItem(.separator())
        _ = add("Microphone permission…", #selector(permission), menu)
        _ = add("Open recordings folder", #selector(folder), menu)
        _ = add("Quit MyNotes Capture", #selector(quit), menu)
        statusItem?.menu = menu
        engine.onChange = { [weak self] title, detail, recording in self?.update(title, detail, recording) }
        engine.onNotice = { title, detail in
            let content = UNMutableNotificationContent(); content.title = title; content.body = detail
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
        }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined { permission() }
        engine.start()

    }
    private func add(_ title: String, _ action: Selector, _ menu: NSMenu) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: ""); item.target = self; menu.addItem(item); return item
    }
    private func update(_ title: String, _ detail: String, _ recording: Bool) {
        statusItem?.button?.title = recording ? "● REC" : ""
        statusItem?.button?.image = recording ? nil : NSImage(systemSymbolName: "mic", accessibilityDescription: "MyNotes Capture")
        statusLine.title = "\(title)\n\(detail)"
        startItem?.isEnabled = !engine.isRecording && engine.startable(now: Date()) != nil
        stopItem?.isEnabled = engine.isRecording || engine.waitingSession != nil
        pauseItem?.title = engine.paused ? "Resume automatic recording" : "Pause automatic recording"
    }
    @objc private func start() { engine.startSelected(); engine.evaluate(now: Date()) }
    @objc private func stop() { engine.stopByStudent(); engine.evaluate(now: Date()) }
    @objc private func pause() { engine.togglePause() }
    @objc private func test() { engine.testMicrophone() }
    @objc private func sync() { engine.syncCalendar(force: true) }
    @objc private func recover() { engine.recover() }
    @objc private func folder() { NSWorkspace.shared.open(engine.outputDirectory) }
    @objc private func permission() {
        if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] _ in Task { @MainActor in self?.engine.evaluate(now: Date()) } }
        } else { NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")!) }
    }
    @objc private func quit() { engine.shutdown(); NSApp.terminate(nil) }
    func applicationWillTerminate(_ notification: Notification) { engine.shutdown() }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool { permission(); return true }
}
