import Foundation
import AVFoundation

/// Writes a generated tone instead of opening the microphone.
@MainActor
final class ToneRecorder: SegmentedRecorder {
    static var made: [ToneRecorder] = []
    static var unavailable = false
    private let folder: URL
    private let tone: URL
    private var active = false
    override var isRecording: Bool { active }
    init(directory: URL, segments: [URL], tone: URL) {
        folder = directory; self.tone = tone
        super.init(directory: directory, initialSegments: segments)
        Self.made.append(self)
    }
    override func start() throws {
        if Self.unavailable { throw CaptureFailure.message("No input device") }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(String(format: "segment-%03d.m4a", segments.count + 1))
        try FileManager.default.copyItem(at: tone, to: url)
        active = true
        segments.append(url)
        onSegment?(segments)
    }
    override func stop() -> [URL] { active = false; return segments }
    func loseDevice() { active = false; onError?(CaptureFailure.message("The recorder stopped unexpectedly")) }
}

/// What the app or the assistant writes for the recorder to read.
@MainActor func ask(_ action: String, event: Lecture? = nil, in workspace: URL) throws {
    let id = UUID().uuidString
    try CaptureJSON.save(ControlRequest(schemaVersion: 1, id: id, action: action, createdAt: Date(), expiresAt: Date().addingTimeInterval(60),
                                        payload: ControlPayload(event: event)),
                         to: workspace.appendingPathComponent("state/capture/requests/\(id).json"))
}

/// A recorder in its own folder, that hears a tone. Each timetable published replaces the one before.
@MainActor
final class Lab {
    let root: URL
    private(set) var engine: CaptureEngine!
    private let tone: URL
    private var revision = 0
    /// The room on the disk, when it is not the real one.
    var free: Int64?
    var recordings: URL { root.appendingPathComponent("recordings") }
    /// With audio, in the order they were made.
    var attempts: [Session] { engine.sessions.filter { !$0.segments.isEmpty }.sorted { $0.actualStart < $1.actualStart } }

    init(_ name: String, in folder: URL, tone: URL, _ lectures: Lecture...) throws {
        root = folder.appendingPathComponent("lab \(name)"); self.tone = tone
        ToneRecorder.made = []; ToneRecorder.unavailable = false
        try CaptureJSON.save(CaptureConfiguration(revision: 1, enabled: true, paused: false, refreshHours: 6, recordBeforeSeconds: 0, recordAfterSeconds: 120,
                                                  outputDirectory: recordings.path, stageDirectory: root.appendingPathComponent("staging").path,
                                                  pythonExecutable: "/usr/bin/false", courseCodes: ["QNT9"]), to: root.appendingPathComponent("config/capture.json"))
        try publish(lectures)
        try open()
    }
    func open() throws {
        let tone = tone
        engine = try CaptureEngine(workspace: root, authorization: { true }, makeRecorder: { ToneRecorder(directory: $0, segments: $1, tone: tone) },
                                   freeSpace: { [unowned self] in free ?? SegmentAssembler.freeSpace(at: $0) })
    }
    /// Closed, as at a restart: the lock is free again.
    func close() { engine.shutdown(); engine = nil }
    func publish(_ lectures: [Lecture]) throws {
        revision += 1
        try CaptureJSON.save(Schedule(schemaVersion: 1, revision: revision, events: lectures), to: root.appendingPathComponent("state/capture/schedule.json"))
    }
    func settle() async throws {
        for _ in 0..<200 where engine.sessions.contains(where: { $0.status == "EXPORTING" }) { try await Task.sleep(nanoseconds: 50_000_000) }
    }
    func exists(_ session: Session) -> Bool { session.outputPath.map { FileManager.default.fileExists(atPath: $0) } ?? false }
}

extension Lecture {
    /// The same lesson at another time: `start` and `minutes` from the instant given.
    func at(_ instant: Date, minutes: Double = 60, after: TimeInterval = 120) -> Lecture {
        var moved = self
        moved.startsAt = instant; moved.recordAt = instant
        moved.endsAt = instant.addingTimeInterval(minutes * 60); moved.stopAt = moved.endsAt.addingTimeInterval(after)
        return moved
    }
}

/// Standalone regression checks for machines with Command Line Tools but no XCTest.
@main
struct Regression {
    @MainActor static func main() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("capture-regression-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        // No microphone or system-clock changes: synthesize instants and notifications.
        let firstHour = ISO8601DateFormatter().date(from: "2026-10-25T02:30:00+02:00")!
        let repeatedHour = ISO8601DateFormatter().date(from: "2026-10-25T02:30:00+01:00")!
        var folded = Lecture(id: "fold", sourceID: "static", courseCode: "QNT9", lessonNumber: 1,
                             startsAt: firstHour, endsAt: repeatedHour, recordAt: firstHour, stopAt: repeatedHour,
                             timezone: "Europe/Rome", title: "Repeated hour", eligibility: "SCHEDULED", reason: "")
        precondition(folded.isCurrent(firstHour) && folded.isCurrent(firstHour.addingTimeInterval(3599)))
        precondition(!folded.isCurrent(repeatedHour))
        folded.timezone = "Asia/Kolkata"
        precondition(folded.isCurrent(firstHour) && !folded.isCurrent(repeatedHour), "Display timezone cannot move deadlines")
        let clockRoot = root.appendingPathComponent("clock-workspace")
        let clockConfig = CaptureConfiguration(revision: 1, enabled: false, paused: true, refreshHours: 6,
                                               recordBeforeSeconds: 0, recordAfterSeconds: 120,
                                               outputDirectory: clockRoot.appendingPathComponent("recordings").path,
                                               stageDirectory: clockRoot.appendingPathComponent("staging").path,
                                               pythonExecutable: "/usr/bin/false", courseCodes: ["QNT9"])
        try CaptureJSON.save(clockConfig, to: clockRoot.appendingPathComponent("config/capture.json"))
        try CaptureJSON.save(Schedule(schemaVersion: 1, revision: 1, events: []), to: clockRoot.appendingPathComponent("state/capture/schedule.json"))
        do {
            let clockEngine = try CaptureEngine(workspace: clockRoot, authorization: { false })
            clockEngine.start()
            defer { clockEngine.shutdown() }
            for name in [Notification.Name.NSSystemClockDidChange, .NSSystemTimeZoneDidChange, .NSCalendarDayChanged] {
                clockEngine.evaluate(now: Date().addingTimeInterval(-3600))
                NotificationCenter.default.post(name: name, object: nil)
                try await Task.sleep(nanoseconds: 20_000_000)
                let status = try CaptureJSON.load(RuntimeStatus.self, from: clockRoot.appendingPathComponent("state/capture/runtime.json"))
                precondition(abs(status.updatedAt.timeIntervalSinceNow) < 5, "Clock changes must reconcile immediately")
                precondition(!status.recording && status.title == "Capture disabled" && clockEngine.paused, "Clock changes preserve pause and disablement")
            }
        }
        let now = Date()
        let standalone = Lecture(id: "free", sourceID: "manual", courseCode: nil, lessonNumber: nil,
                                 startsAt: now, endsAt: now.addingTimeInterval(60), recordAt: now, stopAt: now.addingTimeInterval(60),
                                 timezone: "UTC", title: "A conversation / with a title", eligibility: "SCHEDULED", reason: "",
                                 recordingID: String(repeating: "a", count: 32))
        precondition(standalone.validTarget([]), "Standalone capture must work without any courses")
        var classified = standalone
        classified.courseCode = "DEMO"
        precondition(classified.validTarget(["DEMO"]), "A classified recording does not require a lesson number")
        classified.lessonNumber = 17
        precondition(classified.validTarget(["DEMO"]) && classified.lectureID == standalone.lectureID, "Association must not change recording identity")
        classified.title = String(repeating: "Long calendar title ", count: 40)
        precondition(classified.validTarget(["DEMO"]), "Full calendar titles are preserved")
        precondition(!standalone.filename.contains("/") && standalone.filename.contains(standalone.recordingID!), "Filename must be safe and unique")
        precondition(classified.filename == "DEMO_L17.m4a", "A catalogue UUID must not replace course/lesson filenames")
        var scheduled = standalone
        scheduled.title = "QNT 14"; scheduled.courseCode = "QUANTITATIVE"; scheduled.lessonNumber = 14
        precondition(scheduled.filename == "QNT_L14.m4a", "Keep the user's short calendar course label")
        scheduled.title = "STAT 12"; scheduled.courseCode = nil; scheduled.lessonNumber = nil
        precondition(scheduled.filename == "STAT_L12.m4a" && scheduled.courseCode == nil, "Naming must not invent a course association")
        scheduled.title = "MATH_L03"; scheduled.courseCode = "MATHEMATICS"; scheduled.lessonNumber = 3
        precondition(scheduled.filename == "MATH_L03.m4a", "Canonical titles remain canonical")
        scheduled.lessonNumber = 4
        precondition(scheduled.filename == "MATHEMATICS_L04.m4a", "An explicit lesson number wins over an old title")
        let encodedStandalone = try CaptureJSON.encoder.encode(standalone)
        let decodedStandalone = try CaptureJSON.decoder.decode(Lecture.self, from: encodedStandalone)
        precondition(decodedStandalone.courseCode == nil && decodedStandalone.lessonNumber == nil && decodedStandalone.recordingID == standalone.recordingID)
        let event = Lecture(id: "one", sourceID: "static", courseCode: "QNT9", lessonNumber: 1,
                            startsAt: now.addingTimeInterval(-20), endsAt: now.addingTimeInterval(60),
                            recordAt: now.addingTimeInterval(-20), stopAt: now.addingTimeInterval(180),
                            timezone: "UTC", title: "Quantitative Methods", eligibility: "SCHEDULED", reason: "")
        precondition(event.isCurrent(event.recordAt) && !event.isCurrent(event.endsAt), "Fresh starts must end at lesson end, not post-roll")
        precondition(!event.isCurrent(event.recordAt.addingTimeInterval(-1)), "Recording must not start before its window")
        var updated = event; updated.title = "A descriptive title change"; updated.timezone = "Asia/Kolkata"
        updated.endsAt = event.endsAt.addingTimeInterval(60)
        let interrupted = Session(id: "x", event: event, directory: "x", actualStart: now, actualStop: now.addingTimeInterval(10), status: "INTERRUPTED", partial: true, reason: "", segments: ["x"], isTest: false)
        precondition(interrupted.isAttempt(of: updated), "Calendar changes must not strand an interrupted recording")
        updated.startsAt = event.endsAt.addingTimeInterval(3600); updated.endsAt = updated.startsAt.addingTimeInterval(3600)
        precondition(!interrupted.isAttempt(of: updated), "A lesson moved to another time is still to be recorded")
        var obsolete = event
        obsolete.id = "old-review"; obsolete.courseCode = "OLDCOURSE"; obsolete.eligibility = "NEEDS_REVIEW"
        var invalid = event
        invalid.id = "invalid-scheduled"; invalid.courseCode = "OLDCOURSE"; invalid.title = "Invalid future lesson"
        let checked = Schedule(schemaVersion: 1, revision: 1, events: [obsolete, invalid, event]).recordingEvents(["QNT9"])
        precondition(checked.issues.count == 1 && checked.events.first(where: { $0.id == event.id })?.eligibility == "SCHEDULED", "An obsolete blocked event and a quarantined invalid event must not stop valid lessons")
        var duplicate = event; duplicate.id = "two"
        let duplicates = Schedule(schemaVersion: 1, revision: 1, events: [event, duplicate]).recordingEvents(["QNT9"])
        precondition(duplicates.events.allSatisfy { $0.eligibility == "NEEDS_REVIEW" }, "Duplicate output names must be explicit conflicts")
        duplicate.title = "Distinct title"; duplicate.lessonNumber = 2; duplicate.id = event.id
        precondition(Schedule(schemaVersion: 1, revision: 1, events: [event, duplicate]).recordingEvents(["QNT9"]).issues.count == 2, "Duplicate event identity must block both entries")
        duplicate.courseCode = "OLDCOURSE"
        precondition(Schedule(schemaVersion: 1, revision: 1, events: [event, duplicate]).recordingEvents(["QNT9"]).issues.count == 2, "An invalid duplicate identity must not leave an ambiguous valid entry runnable")
        let config = CaptureConfiguration(revision: 1, enabled: true, paused: false, refreshHours: 6,
                                          recordBeforeSeconds: 0, recordAfterSeconds: 120,
                                          outputDirectory: root.appendingPathComponent("recordings").path,
                                          stageDirectory: root.appendingPathComponent("staging").path,
                                          pythonExecutable: "/usr/bin/false", courseCodes: ["QNT9"])
        try CaptureJSON.save(config, to: root.appendingPathComponent("config/capture.json"))
        try CaptureJSON.save(Schedule(schemaVersion: 1, revision: 1, events: [event, obsolete, invalid]), to: root.appendingPathComponent("state/capture/schedule.json"))
        var stale = Session(id: UUID().uuidString, event: event, directory: root.appendingPathComponent("attempt").path,
                            actualStart: now, status: "RECORDING", partial: false, reason: "", segments: ["one"], isTest: false)
        let replayID = UUID().uuidString
        stale.requestID = replayID
        try CaptureJSON.save(stale, to: root.appendingPathComponent("state/capture/sessions/\(stale.id).json"))
        do {
        var authorizationChecks = 0
        var authorizeOnce = false
        let engine = try CaptureEngine(workspace: root, authorization: {
            authorizationChecks += 1
            if authorizeOnce { authorizeOnce = false; return true }
            return false
        })
        var named = scheduled
        named.title = "QNT 03"; named.courseCode = "QNT9"; named.lessonNumber = 3
        let legacyOutput = URL(fileURLWithPath: config.outputDirectory).appendingPathComponent(named.legacyFilename)
        try FileManager.default.createDirectory(at: legacyOutput.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("previous original".utf8).write(to: legacyOutput)
        precondition(engine.outputExists(named), "Existing UUID-named outputs must prevent new recordings after a naming upgrade")
        try FileManager.default.removeItem(at: legacyOutput)
        let canonicalOutput = legacyOutput.deletingLastPathComponent().appendingPathComponent(named.filename)
        try Data("renamed original".utf8).write(to: canonicalOutput)
        precondition(engine.outputExists(named), "Canonical outputs must also prevent duplicate acquisition")
        precondition(engine.sessions.first?.status == "INTERRUPTED", "Restart must preserve interrupted session")
        let requestDirectory = root.appendingPathComponent("state/capture/requests")
        let responseDirectory = root.appendingPathComponent("state/capture/responses")
        let expiredID = UUID().uuidString
        let expired = ControlRequest(schemaVersion: 1, id: expiredID, action: "start", createdAt: now.addingTimeInterval(-120),
                                     expiresAt: now.addingTimeInterval(-60), payload: ControlPayload(event: event))
        try CaptureJSON.save(expired, to: requestDirectory.appendingPathComponent("\(expiredID).json"))
        let replay = ControlRequest(schemaVersion: 1, id: replayID, action: "start", createdAt: now,
                                    expiresAt: now.addingTimeInterval(60), payload: ControlPayload(event: event))
        try CaptureJSON.save(replay, to: requestDirectory.appendingPathComponent("\(replayID).json"))
        engine.evaluate(now: now)
        let expiredResponse = try CaptureJSON.load(ControlResponse.self, from: responseDirectory.appendingPathComponent("\(expiredID).json"))
        let replayResponse = try CaptureJSON.load(ControlResponse.self, from: responseDirectory.appendingPathComponent("\(replayID).json"))
        precondition(expiredResponse.status == "REJECTED", "Expired commands must not execute")
        precondition(replayResponse.sessionID == stale.id && replayResponse.status == "INTERRUPTED", "Persisted request identity must prevent replay")
        try CaptureJSON.save(replay, to: requestDirectory.appendingPathComponent("\(replayID).json"))
        engine.evaluate(now: now)
        let unchangedResponse = try CaptureJSON.load(ControlResponse.self, from: responseDirectory.appendingPathComponent("\(replayID).json"))
        precondition(unchangedResponse.sessionID == stale.id && !FileManager.default.fileExists(atPath: requestDirectory.appendingPathComponent("\(replayID).json").path), "Duplicate request must retain acknowledgement")
        precondition(!engine.isRecording, "Denied microphone must not claim REC")
        let deniedRuntime = try CaptureJSON.load(RuntimeStatus.self, from: root.appendingPathComponent("state/capture/runtime.json"))
        precondition(deniedRuntime.title == "Recording failed" && deniedRuntime.detail.contains("microphone"), "Failed recording must remain visible instead of showing the next lecture")
        precondition(deniedRuntime.scheduleIssues?.count == 1, "Native quarantine must be disclosed to the dashboard")
        let previousAuthorizationChecks = authorizationChecks
        authorizeOnce = true
        engine.evaluate(now: now)
        precondition(authorizationChecks == previousAuthorizationChecks + 2, "An authorization transition must retry the blocked event; this fixture denies again before microphone acquisition")
        let sentinel = root.appendingPathComponent("segments")
        try FileManager.default.createDirectory(at: sentinel, withIntermediateDirectories: true)
        let unjournalled = sentinel.appendingPathComponent("segment-001.m4a")
        let protectedSegment = Data("unjournalled audio must survive".utf8)
        try protectedSegment.write(to: unjournalled)
        let reserved = try SegmentedRecorder.reserveSegment(in: sentinel, startingAt: 1)
        precondition(reserved.lastPathComponent == "segment-002.aac", "Crash leftovers must not be reused, whatever their kind")
        let unchangedSegment = try Data(contentsOf: unjournalled)
        precondition(unchangedSegment == protectedSegment, "Unjournalled segments must remain byte-identical")
        engine.interrupt()
        engine.evaluate(now: now)
        precondition(!engine.isRecording, "Sleeping app must not record")
        engine.shutdown()
        }
        let first = Session(id: "one", event: event, directory: "one", actualStart: now, actualStop: now.addingTimeInterval(-60), status: "INTERRUPTED", partial: true, reason: "", segments: ["one"], isTest: false)
        var second = first; second.id = "two"; second.segments = ["one", "two"]
        second.reason = "Resumed after interruption; audio contains a gap"
        precondition(second.finalReason("Scheduled end").contains("audio contains a gap"), "Scheduled completion must retain partial coverage explanation")
        precondition(second.finalReason("Stopped manually") == "Stopped manually", "Explicit stop reasons remain actionable")
        precondition(RecoveryPolicy.unambiguous([first, second]).isEmpty, "Multiple attempts require explicit selection")
        let lockURL = root.appendingPathComponent("lock")
        let lock = try InstanceLock(url: lockURL)
        var collision = false
        do { _ = try InstanceLock(url: lockURL) } catch { collision = true }
        withExtendedLifetime(lock) { precondition(collision, "Single-instance lock must be exclusive") }

        if CommandLine.arguments.contains("--scheduler-only") {
            print("PASS: calendar quarantine, duplicate identity/output protection, start deadlines, permission-transition retry without microphone, crash segment protection, stale-state recovery, command replay, sleep guard, attempt selection, single instance")
            return
        }

        let format = AVAudioFormat(standardFormatWithSampleRate: 44_100, channels: 1)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 44_100)!
        buffer.frameLength = 44_100
        for i in 0..<44_100 { buffer.floatChannelData![0][i] = Float(sin(Double(i) * 2 * .pi * 440 / 44_100) * 0.1) }
        var segments: [URL] = []
        for i in 1...3 {
            let url = root.appendingPathComponent("segment-\(i).caf")
            try AVAudioFile(forWriting: url, settings: format.settings).write(from: buffer)
            segments.append(url)
        }
        // The power goes away while a segment is written: what is on the disk is heard, up to its last packet.
        let whole = root.appendingPathComponent("whole.aac"), cut = root.appendingPathComponent("cut.aac"), saved = root.appendingPathComponent("cut-saved.m4a")
        do {
            let file = try AVAudioFile(forWriting: whole, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 128_000])
            for _ in 0..<20 { try file.write(from: buffer) }
        }
        let bytes = try Data(contentsOf: whole)
        try bytes.prefix(bytes.count / 2 + 3).write(to: cut)
        let heard = try await SegmentAssembler.assemble([segments[0], cut], to: saved, keepGoing: true)
        precondition(heard > 9.5 && heard < 13.5, "Half of an open segment must give half of its audio, not \(heard) s")
        let output = root.appendingPathComponent("QNT9_L01.m4a")
        let duration = try await SegmentAssembler.assemble(segments, to: output)
        precondition(abs(duration - 3) < 0.1, "Audio assembly must preserve segment duration")
        let original = try Data(contentsOf: output)
        var protected = false
        do { _ = try await SegmentAssembler.assemble(segments, to: output) } catch { protected = true }
        let unchanged = try Data(contentsOf: output)
        precondition(protected && unchanged == original, "Existing audio must never be overwritten")
        let corrupt = root.appendingPathComponent("corrupt.m4a")
        try Data("not audio".utf8).write(to: corrupt)
        let invalidOutput = root.appendingPathComponent("invalid.m4a")
        var rejected = false
        do { _ = try await SegmentAssembler.assemble([corrupt], to: invalidOutput) } catch { rejected = true }
        precondition(rejected && !FileManager.default.fileExists(atPath: invalidOutput.path), "Corrupt segments must fail export")
        // A power cut leaves the open segment unreadable: the readable ones still make the lesson.
        let survivors = root.appendingPathComponent("survivors.m4a")
        let survived = try await SegmentAssembler.assemble([segments[0], corrupt, root.appendingPathComponent("gone.m4a"), segments[1]], to: survivors, keepGoing: true)
        precondition(abs(survived - 2) < 0.1, "A damaged segment must not lose the rest of a partial attempt")
        rejected = false
        do { _ = try await SegmentAssembler.assemble([corrupt], to: invalidOutput, keepGoing: true) } catch { rejected = true }
        precondition(rejected && !FileManager.default.fileExists(atPath: invalidOutput.path), "Nothing readable must not publish an empty lesson")
        let tone = root.appendingPathComponent("tone.m4a")
        _ = try await SegmentAssembler.assemble([segments[0]], to: tone)

        // Headphones unplugged mid-lesson: the same attempt continues, and one file covers both halves.
        // Started by hand it is the same, also while automatic recording is paused.
        for byHand in [false, true] {
        let lostRoot = root.appendingPathComponent("lost-device-workspace-\(byHand)")
        var lostConfig = config
        lostConfig.paused = byHand
        lostConfig.outputDirectory = lostRoot.appendingPathComponent("recordings").path
        lostConfig.stageDirectory = lostRoot.appendingPathComponent("staging").path
        try CaptureJSON.save(lostConfig, to: lostRoot.appendingPathComponent("config/capture.json"))
        let begun = Date()
        var lostEvent = event
        if byHand { lostEvent.id = "manual:QNT9-L01"; lostEvent.sourceID = "manual" }
        lostEvent.startsAt = begun; lostEvent.recordAt = begun
        lostEvent.endsAt = begun.addingTimeInterval(3600); lostEvent.stopAt = begun.addingTimeInterval(3720)
        try CaptureJSON.save(Schedule(schemaVersion: 1, revision: 1, events: byHand ? [] : [lostEvent]), to: lostRoot.appendingPathComponent("state/capture/schedule.json"))
        ToneRecorder.made = []
        let lostEngine = try CaptureEngine(workspace: lostRoot, authorization: { true },
                                           makeRecorder: { ToneRecorder(directory: $0, segments: $1, tone: tone) })
        if byHand { try ask("start", event: lostEvent, in: lostRoot) }
        lostEngine.evaluate(now: Date())
        precondition(lostEngine.isRecording && ToneRecorder.made.count == 1)
        ToneRecorder.unavailable = true
        ToneRecorder.made[0].loseDevice()
        await Task.yield()
        for _ in 0..<20 where lostEngine.isRecording { try await Task.sleep(nanoseconds: 10_000_000) }
        precondition(!lostEngine.isRecording)
        lostEngine.evaluate(now: Date().addingTimeInterval(6))
        precondition(!lostEngine.isRecording && ToneRecorder.made.count == 2, "No input device yet: the attempt must be retried, not abandoned")
        precondition(lostEngine.staysAwake, "The Mac must not fall asleep while it waits for the microphone")
        let waiting = try CaptureJSON.load(RuntimeStatus.self, from: lostRoot.appendingPathComponent("state/capture/runtime.json"))
        precondition(waiting.title == "Recording failed", "The app must know that nothing is being recorded")
        precondition(waiting.waitingSession?.id == lostEngine.sessions[0].id && !waiting.recording, "The app must know what waits for the microphone, to offer Stop")
        lostEngine.evaluate(now: Date().addingTimeInterval(8))
        precondition(ToneRecorder.made.count == 2, "Retries must not run in a tight loop")
        ToneRecorder.unavailable = false
        lostEngine.evaluate(now: Date().addingTimeInterval(40))
        precondition(lostEngine.isRecording && lostEngine.sessions.count == 1, "The rest of the lesson must join the same attempt")
        precondition(lostEngine.sessions[0].segments.count == 2 && lostEngine.sessions[0].partial)
        let resumed = try CaptureJSON.load(RuntimeStatus.self, from: lostRoot.appendingPathComponent("state/capture/runtime.json"))
        precondition(resumed.recording && resumed.waitingSession == nil)
        lostEngine.evaluate(now: lostEvent.stopAt)
        for _ in 0..<100 where lostEngine.sessions[0].outputPath == nil { try await Task.sleep(nanoseconds: 100_000_000) }
        precondition(lostEngine.sessions[0].status == "PARTIAL" && abs((lostEngine.sessions[0].durationSeconds ?? 0) - 2) < 0.2, "One file must hold the audio before and after the gap")
        precondition(!lostEngine.staysAwake, "After the lesson the Mac may sleep")
        lostEngine.shutdown()
        }

        // The lecture goes on and the calendar says so: it is recorded to its new end. An earlier end cuts nothing short,
        // and a lesson that would run over another one keeps the end it had.
        for change in ["longer", "shorter", "moved", "over another"] {
        let longRoot = root.appendingPathComponent("rescheduled \(change)")
        var longConfig = config
        longConfig.outputDirectory = longRoot.appendingPathComponent("recordings").path
        longConfig.stageDirectory = longRoot.appendingPathComponent("staging").path
        try CaptureJSON.save(longConfig, to: longRoot.appendingPathComponent("config/capture.json"))
        let begun = Date(timeIntervalSince1970: Date().timeIntervalSince1970.rounded(.down))  // The timetable keeps whole seconds.
        var lecture = event
        lecture.startsAt = begun; lecture.recordAt = begun
        lecture.endsAt = begun.addingTimeInterval(3600); lecture.stopAt = begun.addingTimeInterval(3720)
        let timetable = longRoot.appendingPathComponent("state/capture/schedule.json")
        try CaptureJSON.save(Schedule(schemaVersion: 1, revision: 1, events: [lecture]), to: timetable)
        ToneRecorder.made = []
        let longEngine = try CaptureEngine(workspace: longRoot, authorization: { true },
                                           makeRecorder: { ToneRecorder(directory: $0, segments: $1, tone: tone) })
        longEngine.evaluate(now: Date())
        precondition(longEngine.isRecording)
        var next = lecture
        let shift: TimeInterval = change == "shorter" ? -1800 : change == "moved" ? 10_800 : 1800
        next.endsAt += shift; next.stopAt += shift
        if change == "moved" { next.startsAt += shift; next.recordAt += shift }
        var other = lecture
        other.id = "after"; other.lessonNumber = (lecture.lessonNumber ?? 1) + 1; other.title = "After"
        other.startsAt = lecture.endsAt.addingTimeInterval(600); other.recordAt = other.startsAt
        other.endsAt = other.startsAt.addingTimeInterval(3600); other.stopAt = other.endsAt
        try CaptureJSON.save(Schedule(schemaVersion: 1, revision: 2, events: change == "over another" ? [next, other] : [next]), to: timetable)
        longEngine.evaluate(now: begun.addingTimeInterval(60))
        let end = change == "longer" ? next.stopAt : lecture.stopAt
        precondition(longEngine.sessions[0].event.stopAt == end, "The end to record to: \(change)")
        longEngine.evaluate(now: end.addingTimeInterval(-1))
        precondition(longEngine.isRecording, "Still recording one second before the end: \(change)")
        longEngine.evaluate(now: end)
        precondition(!longEngine.isRecording && longEngine.sessions[0].reason == "Scheduled end", "Stopped at the end: \(change)")
        longEngine.shutdown()
        }

        // The student stops: nothing starts again by itself, whatever happens to the file or to the recorder.
        for scenario in ["the export fails", "between two attempts", "between two attempts, by hand", "the recorder restarts", "between two attempts it is closed"] {
        let between = scenario.hasPrefix("between"), byHand = scenario.hasSuffix("by hand")
        let stopRoot = root.appendingPathComponent("stopped \(scenario)")
        let output = stopRoot.appendingPathComponent("recordings")
        var stopConfig = config
        stopConfig.outputDirectory = output.path
        stopConfig.stageDirectory = stopRoot.appendingPathComponent("staging").path
        try CaptureJSON.save(stopConfig, to: stopRoot.appendingPathComponent("config/capture.json"))
        let begun = Date()
        var lesson = event
        if byHand { lesson.id = "manual:QNT9-L01"; lesson.sourceID = "manual" }
        lesson.startsAt = begun; lesson.recordAt = begun
        lesson.endsAt = begun.addingTimeInterval(3600); lesson.stopAt = begun.addingTimeInterval(3720)
        try CaptureJSON.save(Schedule(schemaVersion: 1, revision: 1, events: byHand ? [] : [lesson]), to: stopRoot.appendingPathComponent("state/capture/schedule.json"))
        ToneRecorder.made = []
        func recorder() throws -> CaptureEngine {
            try CaptureEngine(workspace: stopRoot, authorization: { true }, makeRecorder: { ToneRecorder(directory: $0, segments: $1, tone: tone) })
        }
        var engine: CaptureEngine? = try recorder()
        if byHand { try ask("start", event: lesson, in: stopRoot) }
        engine!.evaluate(now: Date())
        precondition(engine!.isRecording)
        if between {
            ToneRecorder.made[0].loseDevice()
            await Task.yield()
            precondition(!engine!.isRecording && engine!.staysAwake)
        }
        if scenario.hasSuffix("closed") {
            engine!.shutdown()
            precondition(!engine!.staysAwake, "A closed recorder must not keep the Mac awake")
            precondition(engine!.waitingSession == nil, "Closed or asleep, it must not say that it tries again")
            continue
        }
        if scenario == "the export fails" { try Data().write(to: output) }  // A file where the folder should be.
        try ask("stop", in: stopRoot)
        engine!.evaluate(now: Date())
        let file = stopRoot.appendingPathComponent("state/capture/sessions/\(engine!.sessions[0].id).json")
        let beforeSaving = try Data(contentsOf: file)
        for _ in 0..<100 where engine!.sessions[0].status == "EXPORTING" { try await Task.sleep(nanoseconds: 50_000_000) }
        precondition(engine!.sessions[0].status == (scenario == "the export fails" ? "FAILED" : "PARTIAL"), "A stop saves what was recorded: \(scenario)")
        engine!.evaluate(now: Date().addingTimeInterval(60))
        precondition(ToneRecorder.made.count == 1 && !engine!.staysAwake, "A stop must be a stop: \(scenario)")
        if !between {
            engine!.shutdown(); engine = nil
            try FileManager.default.removeItem(at: output)
            if scenario == "the recorder restarts" { try beforeSaving.write(to: file) }  // Killed before the file was saved.
            engine = try recorder()
            engine!.evaluate(now: Date().addingTimeInterval(20))
            precondition(ToneRecorder.made.count == 1, "A new recorder must remember the stop: \(scenario)")
            if scenario == "the export fails" { engine!.evaluate(now: lesson.stopAt.addingTimeInterval(20)) }
            for _ in 0..<100 where engine!.sessions[0].status != "PARTIAL" { try await Task.sleep(nanoseconds: 50_000_000) }
            precondition(engine!.sessions[0].status == "PARTIAL", "The stopped audio must still be saved: \(scenario)")
        }
        engine!.shutdown()
        }

        // The teacher does not come: what was recorded on Monday is not Friday's lesson, also when both have the same number.
        let today = Date(timeIntervalSince1970: Date().timeIntervalSince1970.rounded(.down))
        var numbered = event.at(today.addingTimeInterval(-600)); numbered.id = "calendar:a"; numbered.recordingID = String(repeating: "a", count: 32)
        var unnumbered = numbered; unnumbered.lessonNumber = nil; unnumbered.title = "Matematica"
        var withoutIdentity = numbered; withoutIdentity.recordingID = nil
        for lesson in [numbered, unnumbered, withoutIdentity] {
            for first in ["stopped", "recorded"] {
                let lab = try Lab("moved \(lesson.title) \(lesson.recordingID ?? "") \(first)", in: root, tone: tone, lesson)
                lab.engine.evaluate(now: today)
                if first == "stopped" { lab.engine.stopByStudent() } else { lab.engine.evaluate(now: lesson.stopAt) }
                try await lab.settle()
                let friday = lesson.at(today.addingTimeInterval(4 * 86_400))
                try lab.publish([friday])
                lab.engine.evaluate(now: friday.startsAt)
                precondition(lab.engine.isRecording && lab.engine.sessions.count == 2, "A lesson moved to another day must be recorded there: \(first)")
                lab.engine.stopByStudent(); try await lab.settle()
                precondition(lab.attempts.count == 2 && lab.attempts.allSatisfy(lab.exists) && Set(lab.attempts.map(\.outputPath)).count == 2, "Both recordings must be there: \(first)")
                precondition(Set(lab.attempts.map(\.event.recordingID)).count == 2, "The library shows one audio for each identity")
                lab.engine.evaluate(now: friday.startsAt.addingTimeInterval(60))
                precondition(!lab.engine.isRecording, "A stop on Friday is a stop")
                lab.close()
            }
        }
        // Moved by minutes, or longer, after it was recorded: it is the same lesson.
        for (moved, minutes) in [(600.0, 60.0), (-600, 80), (0, 120), (1800, 60)] {
            for first in ["stopped", "recorded"] {
                let lab = try Lab("minutes \(moved) \(minutes) \(first)", in: root, tone: tone, numbered.at(today.addingTimeInterval(-3000)))
                lab.engine.evaluate(now: today.addingTimeInterval(-3000))
                if first == "stopped" { lab.engine.stopByStudent() } else { lab.engine.evaluate(now: today.addingTimeInterval(720)) }
                try await lab.settle()
                try lab.publish([numbered.at(today.addingTimeInterval(-3000 + moved), minutes: minutes)])
                for wait in [0.0, 60, 725] { lab.engine.evaluate(now: today.addingTimeInterval(wait)) }
                precondition(!lab.engine.isRecording && ToneRecorder.made.count == 1, "The same lesson must not be recorded twice: \(moved) \(minutes) \(first)")
                lab.close()
            }
        }

        // The timetable changes during a lesson: the attempt after an interruption joins the one before, which would never become a file.
        for change in ["ends before", "ends later", "a lesson right after", "starts later", "another title"] {
            for lost in ["microphone", "restart"] {
                let lesson = unnumbered.at(today)
                let lab = try Lab("split \(change) \(lost)", in: root, tone: tone, lesson)
                lab.engine.evaluate(now: Date())
                var next = lesson, following: [Lecture] = []
                switch change {
                case "ends before": next = lesson.at(today, minutes: 50)
                case "ends later": next = lesson.at(today, minutes: 70)
                case "starts later": next = lesson.at(today.addingTimeInterval(300))
                case "another title": next.title = "Matematica (Aula 3)"
                default:
                    next = lesson.at(today, after: 0)
                    var after = numbered.at(lesson.endsAt); after.id = "calendar:b"; after.recordingID = String(repeating: "b", count: 32); after.lessonNumber = 6
                    following = [after]
                }
                try lab.publish([next] + following)
                lab.engine.evaluate(now: Date())
                if lost == "microphone" { ToneRecorder.made[0].loseDevice(); await Task.yield() } else { lab.close(); try lab.open() }
                precondition(!lab.engine.isRecording)
                lab.engine.evaluate(now: today.addingTimeInterval(600))
                precondition(lab.engine.isRecording, "The lesson goes on: \(change) \(lost)")
                lab.engine.evaluate(now: next.stopAt.addingTimeInterval(-1))
                precondition(lab.engine.isRecording, "To the end it has now: \(change) \(lost)")
                lab.engine.evaluate(now: next.stopAt)
                try await lab.settle()
                let parts = lab.attempts.filter { $0.event.id == lesson.id }
                precondition(parts.count == 1 && parts[0].segments.count == 2 && lab.exists(parts[0]) && abs((parts[0].durationSeconds ?? 0) - 2) < 0.2, "One file for the lesson: \(change) \(lost)")
                lab.close()
            }
        }
        // What 0.5.0 left in staging: two attempts of a lesson are two files, also when the second already has the name.
        let otherAudio = Data("the second part".utf8)
        for lesson in [numbered, unnumbered] {
            for second in ["saved", "staged"] {
                let over = lesson.at(today.addingTimeInterval(-3 * 3600))
                let lab = try Lab("two files \(lesson.title) \(second)", in: root, tone: tone, over)
                lab.close()
                var first = Session(id: UUID().uuidString, event: over.at(over.startsAt, minutes: 70), directory: root.path, actualStart: over.startsAt, actualStop: over.startsAt.addingTimeInterval(1200),
                                    status: "FAILED", partial: true, reason: "The recorder stopped unexpectedly", segments: [segments[0].path], isTest: false)
                var other = first
                other.id = UUID().uuidString; other.event = over; other.actualStart = over.startsAt.addingTimeInterval(1800); other.actualStop = over.stopAt
                if second == "saved" {
                    try FileManager.default.createDirectory(at: lab.recordings, withIntermediateDirectories: true)
                    other.status = "PARTIAL"; other.outputPath = lab.recordings.appendingPathComponent(over.filename).path
                    try otherAudio.write(to: URL(fileURLWithPath: other.outputPath!))
                }
                for session in [first, other] { try CaptureJSON.save(session, to: lab.root.appendingPathComponent("state/capture/sessions/\(session.id).json")) }
                try lab.open()
                lab.engine.evaluate(now: Date())
                for _ in 0..<200 where lab.engine.sessions.contains(where: { $0.status != "PARTIAL" }) { try await Task.sleep(nanoseconds: 50_000_000) }
                precondition(lab.attempts.count == 2 && lab.attempts.allSatisfy { $0.status == "PARTIAL" && lab.exists($0) }, "Each part must reach the student: \(second)")
                precondition(Set(lab.attempts.map(\.outputPath)).count == 2 && Set(lab.attempts.map(\.event.recordingID)).count == 2)
                first = lab.attempts[1]
                if second == "saved" { let kept = try Data(contentsOf: URL(fileURLWithPath: first.outputPath!)); precondition(kept == otherAudio, "The file that was there is not touched") }
                lab.close()
            }
        }

        // What was saved and is not there any more was moved or deleted by the student: it does not come back.
        do {
            let over = unnumbered.at(today.addingTimeInterval(-3 * 3600))
            let lab = try Lab("moved away", in: root, tone: tone, over)
            lab.close()
            for part in [0.0, 1800] {
                let saved = Session(id: UUID().uuidString, event: over, directory: root.path, actualStart: over.startsAt.addingTimeInterval(part), actualStop: over.stopAt, status: "PARTIAL",
                                    partial: true, reason: "", segments: [segments[0].path], outputPath: lab.recordings.appendingPathComponent("part \(part).m4a").path, isTest: false)
                try CaptureJSON.save(saved, to: lab.root.appendingPathComponent("state/capture/sessions/\(saved.id).json"))
            }
            try lab.open()
            lab.engine.evaluate(now: Date())
            try await Task.sleep(nanoseconds: 1_000_000_000)
            precondition(lab.attempts.count == 2 && lab.attempts.allSatisfy { $0.status == "PARTIAL" && !lab.exists($0) }, "A file the student moved must not come back")
            lab.close()
        }

        // New semester, numbers from 1 again, last year's audio still in the folder: nothing is skipped and nothing is replaced.
        let lastYear = Data("last year".utf8)
        for lesson in [numbered, withoutIdentity] {
            let lab = try Lab("last year \(lesson.recordingID ?? "")", in: root, tone: tone, lesson.at(today))
            let old = lab.recordings.appendingPathComponent(lesson.filename)
            try FileManager.default.createDirectory(at: lab.recordings, withIntermediateDirectories: true)
            try lastYear.write(to: old)
            try FileManager.default.setAttributes([.modificationDate: today.addingTimeInterval(-365 * 86_400)], ofItemAtPath: old.path)
            lab.engine.evaluate(now: Date())
            precondition(lab.engine.isRecording, "Last year's audio must not stand for this year's lesson")
            lab.engine.evaluate(now: today.addingTimeInterval(3720)); try await lab.settle()
            let kept = try Data(contentsOf: old)
            precondition(kept == lastYear && lab.attempts.count == 1 && lab.exists(lab.attempts[0]) && lab.attempts[0].outputPath != old.path, "A new name, and the old file as it was")
            precondition(lab.attempts[0].event.lessonNumber == lesson.lessonNumber && lab.attempts[0].event.courseCode == lesson.courseCode)
            lab.close()
        }

        // A lesson put over the one being recorded, then an interruption: the one already begun goes on, to the end it had.
        for lost in ["microphone", "sleep", "restart"] {
            for foundBy in ["the calendar", "the recorder", "nobody"] {
                var lesson = unnumbered.at(today), over = unnumbered.at(today.addingTimeInterval(1800))
                over.id = "calendar:b"; over.title = "Ricevimento"; over.recordingID = String(repeating: "b", count: 32)
                let lab = try Lab("conflict \(lost) \(foundBy)", in: root, tone: tone, lesson)
                lab.engine.evaluate(now: Date())
                if foundBy == "the calendar" { lesson.eligibility = "CONFLICT"; over.eligibility = "CONFLICT" }
                if foundBy == "nobody" { lesson.eligibility = "CANCELLED"; lesson.reasonCode = "OTHER_LESSON" }
                try lab.publish([lesson, over])
                switch lost {
                case "microphone": ToneRecorder.made[0].loseDevice(); await Task.yield()
                case "sleep": lab.engine.interrupt(); lab.engine.didWake()
                default: lab.close(); try lab.open()
                }
                lab.engine.evaluate(now: today.addingTimeInterval(60))
                precondition(lab.engine.isRecording && lab.attempts.count == 1, "The lesson already begun goes on: \(lost) \(foundBy)")
                lab.engine.evaluate(now: today.addingTimeInterval(3719))
                precondition(lab.engine.isRecording, "To the end it had: \(lost) \(foundBy)")
                lab.engine.evaluate(now: today.addingTimeInterval(3720)); try await lab.settle()
                let parts = lab.attempts.filter { $0.event.id == lesson.id }
                precondition(parts.count == 1 && parts[0].segments.count == 2 && lab.exists(parts[0]), "One file: \(lost) \(foundBy)")
                precondition(lab.engine.isRecording == (foundBy == "nobody"), "The other one starts only if nobody has to choose: \(lost) \(foundBy)")
                lab.close()
            }
        }

        // What a calendar has besides the lessons of the courses: no microphone, and no word that it was missed.
        do {
            var dinner = unnumbered.at(today); dinner.eligibility = "CANCELLED"; dinner.reasonCode = "NOT_A_LESSON"
            let lab = try Lab("not a lesson", in: root, tone: tone, dinner)
            lab.engine.evaluate(now: Date())
            precondition(!lab.engine.isRecording && ToneRecorder.made.isEmpty, "An event that is not a lesson is not recorded")
            lab.engine.evaluate(now: today.addingTimeInterval(3720))
            precondition(ToneRecorder.made.isEmpty && lab.engine.sessions.isEmpty, "Nothing is kept of it")
            lab.close()
        }

        // "Start selected lecture": the lesson on now or about to begin, never tomorrow's; one stopped by mistake goes on.
        do {
            var after = numbered.at(today.addingTimeInterval(3000)); after.id = "calendar:b"; after.lessonNumber = 6; after.recordingID = String(repeating: "b", count: 32)
            let lab = try Lab("stopped by mistake", in: root, tone: tone, numbered.at(today.addingTimeInterval(-600)), after)
            lab.engine.evaluate(now: Date()); lab.engine.stopByStudent(); try await lab.settle()
            lab.engine.evaluate(now: Date().addingTimeInterval(20))
            precondition(!lab.engine.isRecording, "A stop is a stop")
            lab.engine.startSelected()
            precondition(lab.engine.isRecording && lab.engine.sessions.contains { $0.status == "RECORDING" && $0.event.id == numbered.id }, "The lesson stopped by mistake goes on, not the next one")
            ToneRecorder.made.last!.loseDevice(); await Task.yield()
            lab.engine.evaluate(now: Date().addingTimeInterval(60))
            precondition(lab.engine.isRecording && lab.attempts.count == 2, "Started again, it is protected again")
            lab.engine.evaluate(now: today.addingTimeInterval(3120)); try await lab.settle()
            let parts = lab.attempts.filter { $0.event.id == numbered.id }
            precondition(parts.count == 2 && parts.allSatisfy(lab.exists) && parts[1].segments.count == 2 && parts[0].outputPath != parts[1].outputPath, "The rest of the lesson is another file")
            lab.close()
        }
        for minutes in [-10.0, 20, 40, 840] {
            let lesson = unnumbered.at(today.addingTimeInterval(minutes * 60))
            let lab = try Lab("start \(minutes)", in: root, tone: tone, lesson)
            if minutes > 0 { lab.engine.evaluate(now: Date()) }
            precondition(!lab.engine.isRecording)
            lab.engine.startSelected()
            precondition(lab.engine.isRecording == (minutes < 30), "Only a lesson on now or about to begin: \(minutes)")
            if minutes > 30 {
                lab.engine.evaluate(now: lesson.startsAt.addingTimeInterval(60))
                precondition(lab.engine.isRecording && lab.engine.sessions.count == 1, "Tomorrow's lesson is still recorded: \(minutes)")
            }
            lab.close()
        }

        // The disk is full when the lesson ends, or when the recorder starts again after a crash: it says so, and saves the lesson when there is room.
        for crashed in [false, true] {
            let lesson = unnumbered.at(today.addingTimeInterval(-3600))
            let lab = try Lab("full disk \(crashed)", in: root, tone: tone, lesson)
            lab.engine.evaluate(now: today.addingTimeInterval(-60))
            precondition(lab.engine.isRecording)
            try Data().write(to: lab.recordings)  // Nothing can be written there.
            lab.free = 1000
            if crashed { lab.close(); try lab.open() }
            // Room for one of two lessons: it was there, and is not any more. No attempt is spent.
            for wait in [0.0, 30] {
                lab.free = nil; lab.engine.evaluate(now: lesson.stopAt.addingTimeInterval(wait)); lab.free = 1000
                for _ in 0..<40 { await Task.yield(); try await Task.sleep(nanoseconds: 10_000_000) }  // It fails at once.
                precondition(lab.attempts[0].status == "FAILED" && lab.attempts[0].reason.contains("disk is full"), "The room that ran out is the reason")
            }
            for wait in [0.0, 60, 120, 180] { lab.engine.evaluate(now: lesson.stopAt.addingTimeInterval(wait)); try await lab.settle() }
            precondition(lab.attempts[0].status == "FAILED" && lab.attempts[0].reason.contains("disk is full"), "The student must know why")
            try FileManager.default.removeItem(at: lab.recordings)
            lab.free = nil
            lab.engine.evaluate(now: lesson.stopAt.addingTimeInterval(240))
            for _ in 0..<200 where lab.attempts[0].status != "PARTIAL" { try await Task.sleep(nanoseconds: 50_000_000) }
            precondition(lab.attempts.count == 1 && lab.attempts[0].status == "PARTIAL" && lab.exists(lab.attempts[0]), "The lesson must be saved when there is room")
            lab.close()
        }

        // A segment recorded just before a crash or on a full disk may be missing from the session file.
        let stageWithExtra = root.appendingPathComponent("unlisted")
        try FileManager.default.createDirectory(at: stageWithExtra, withIntermediateDirectories: true)
        for name in ["segment-001.m4a", "segment-002.aac", "other.txt"] { try Data("x".utf8).write(to: stageWithExtra.appendingPathComponent(name)) }
        let listedOnly = [stageWithExtra.appendingPathComponent("segment-001.m4a").path]
        precondition(SegmentedRecorder.staged(in: stageWithExtra.path, listed: listedOnly).map { URL(fileURLWithPath: $0).lastPathComponent } == ["segment-001.m4a", "segment-002.aac"])
        // A weekly "FISICA 2" is not lesson 2 every time: marked occurrences keep distinct names and stay scheduled.
        var weekly = standalone
        weekly.title = "FISICA 2"; weekly.uniqueName = true
        var nextWeek = weekly
        nextWeek.id = "free-next"; nextWeek.recordingID = String(repeating: "b", count: 32)
        for keyPath in [\Lecture.startsAt, \Lecture.endsAt, \Lecture.recordAt, \Lecture.stopAt] { nextWeek[keyPath: keyPath] += 7 * 86_400 }
        let weeks = Schedule(schemaVersion: 1, revision: 1, events: [weekly, nextWeek]).recordingEvents([])
        precondition(weeks.issues.isEmpty && weeks.events.allSatisfy { $0.eligibility == "SCHEDULED" }, "Repeated titles must not block every lesson")
        // Restart inside the recovery settling period, then advance the scheduler.
        // The input is a generated tone, never microphone audio.
        let recoveryRoot = root.appendingPathComponent("recovery-workspace")
        var recoveryConfig = config
        recoveryConfig.outputDirectory = recoveryRoot.appendingPathComponent("recordings").path
        recoveryConfig.stageDirectory = recoveryRoot.appendingPathComponent("staging").path
        try CaptureJSON.save(recoveryConfig, to: recoveryRoot.appendingPathComponent("config/capture.json"))
        var expiredEvent = event
        expiredEvent.startsAt = now.addingTimeInterval(-600)
        expiredEvent.recordAt = expiredEvent.startsAt
        expiredEvent.endsAt = now.addingTimeInterval(-300)
        expiredEvent.stopAt = now.addingTimeInterval(-180)
        try CaptureJSON.save(Schedule(schemaVersion: 1, revision: 1, events: [expiredEvent]), to: recoveryRoot.appendingPathComponent("state/capture/schedule.json"))
        var recoverable = stale
        recoverable.event = expiredEvent; recoverable.requestID = nil
        recoverable.actualStop = nil; recoverable.segments = segments.map(\.path)
        try CaptureJSON.save(recoverable, to: recoveryRoot.appendingPathComponent("state/capture/sessions/\(recoverable.id).json"))
        let recoveryEngine = try CaptureEngine(workspace: recoveryRoot, authorization: { false })
        recoveryEngine.evaluate(now: Date())
        precondition(recoveryEngine.sessions.first?.status == "INTERRUPTED", "Fresh restart must wait for the settling period")
        recoveryEngine.evaluate(now: Date().addingTimeInterval(16))
        for _ in 0..<100 where recoveryEngine.sessions.first?.status == "INTERRUPTED" {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        precondition(recoveryEngine.sessions.first?.status == "PARTIAL", "Periodic evaluation must recover staged audio after settling, without another restart or wake")
        let recoveredPath = recoveryEngine.sessions.first?.outputPath ?? ""
        precondition(FileManager.default.fileExists(atPath: recoveredPath), "Recovered audio must actually exist")
        let recoveredBytes = try Data(contentsOf: URL(fileURLWithPath: recoveredPath))
        recoveryEngine.evaluate(now: Date().addingTimeInterval(32))
        let retainedRecoveredBytes = try Data(contentsOf: URL(fileURLWithPath: recoveredPath))
        precondition(recoveredBytes == retainedRecoveredBytes, "Repeated evaluation must not overwrite recovered output")
        recoveryEngine.shutdown()
        // The menu speaks to the student; what is saved for the app and the engine keeps its words.
        let source = try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../Sources/MyNotesCapture/App.swift"), encoding: .utf8)
        for match in source.matches(of: #/announce\("([^"\\]+)", (?:"([^"\\]+)")?/#) {
            precondition(Words.title(String(match.1)) != String(match.1) || match.1.hasPrefix("Aggiornamento"), "The menu has no words for: \(match.1)")
            if let detail = match.2 { precondition(Words.detail(String(detail)) != String(detail), "The menu has no words for: \(detail)") }
        }
        precondition(Words.title("Recording STAT-L03") == "Registro STAT-L03" && Words.title("Missed: STAT-L03") == "Non registrata: STAT-L03")
        precondition(Words.detail("STAT-L03: The recorder stopped unexpectedly").hasPrefix("STAT-L03: Il microfono"))
        precondition(Words.detail("Segments preserved: The disk is full: free some space").hasPrefix("Lo spazio sul disco è finito"))
        precondition(Words.detail("something the system said") == "something the system said", "A reason that is not known is never guessed")
        print("PASS: calendar quarantine, deadline and permission-transition guards, crash segment protection, stale-state recovery, expired commands, replay, sleep guard, attempt selection, single instance, synthetic audio assembly, original-file protection, corrupt-segment rejection, periodic staged recovery with real synthetic output")
    }
}
