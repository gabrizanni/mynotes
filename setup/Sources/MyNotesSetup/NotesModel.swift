import Foundation
import Combine

/// A lesson that can be chosen for notes, with the transcript the library uses for it.
struct NotesLessonChoice: Equatable, Identifiable, Sendable {
    var id: String; var course: String; var number: Int?; var title: String; var transcriptPath: String?
    /// Writing it again costs a second generation: the person must know before confirming.
    var inCourseWord = false
    var lecture: String? { number.flatMap { NotesLecture.numbers.contains($0) ? NotesLecture.id(course, $0) : nil } }
    var name: String { number.map { "Lezione \($0) · \(title)" } ?? title }

    /// The course's lessons with something to write about, in teaching order.
    static func all(_ lessons: [WorkspaceLesson], course: String) -> [NotesLessonChoice] {
        lessons.filter { $0.courseCode == course && $0.registry?.cancelled != true && $0.registry?.notRecorded != true && $0.hasContent }
            .map { NotesLessonChoice(id: $0.id, course: course, number: $0.registry?.number, title: $0.title, transcriptPath: $0.transcriptPath, inCourseWord: $0.inCourseWord) }
            .sorted { ($0.number ?? .max, $0.title) < ($1.number ?? .max, $1.title) }
    }
}

/// The job this app is following. It keeps running if the app closes.
struct NotesRun: Equatable, Sendable {
    var jobID: String; var lectures: [String]; var startedAt: Date; var stage: String?
    var publishing = false
    var interrupting = false
    /// Set while the progress cannot be read; the job itself is not affected.
    var disconnected = false
    var stageLabel: String { interrupting ? "Interrompo il lavoro" : publishing ? "Aggiorno il Word del corso" : NotesStage.label(stage) }
}

/// Writing notes, from the summary of the sources to the finished Word.
/// Every rule stays in the engine: this model asks, shows and never starts twice.
@MainActor final class NotesModel: ObservableObject {
    enum Phase: Equatable { case idle, checking, ready, starting, running, finished }
    enum Start: Equatable { case new, resume, regenerate }

    @Published private(set) var phase = Phase.idle
    @Published private(set) var selection: [NotesLessonChoice] = []
    @Published private(set) var sources: [String: NotesLessonSources] = [:]
    @Published private(set) var agent: NotesModelChoice?
    /// The engine accepts these lessons and sources as they are.
    @Published private(set) var planned = false
    /// Choices only a person can make about the sources, as listed by the engine.
    @Published private(set) var unresolved: [String] = []
    /// Work already done, or stopped, for exactly this selection.
    @Published private(set) var saved: NotesOutcome?
    @Published private(set) var run: NotesRun?
    @Published private(set) var outcome: NotesOutcome?
    @Published var error: String?
    @Published var notice: String?

    /// Read again at each request: the first setup can create the workspace while the app is open.
    private var engine: NotesEngine { NotesEngine() }
    private let retryDelay: Double
    private var checking: Task<Void, Never>?

    init(retryDelay: Double = 2) { self.retryDelay = retryDelay }

    private var idle: Bool { run == nil && phase != .starting }
    /// Finished or stopped work is offered first: a new version is an explicit choice.
    var canStart: Bool { phase == .ready && idle && planned && saved == nil }
    /// The work a resume or a new version refers to.
    private var current: NotesOutcome? { outcome ?? saved }

    // MARK: Sources

    /// Reads what the engine would use for these lessons. Local and free: no agent, no transcription.
    @discardableResult func check(_ lessons: [NotesLessonChoice], rescan: Bool = false) -> Task<Void, Never>? {
        guard idle else { return nil }
        let previous = checking
        previous?.cancel()
        selection = lessons.sorted { ($0.number ?? .max) < ($1.number ?? .max) }
        saved = nil; outcome = nil; unresolved = []; planned = false; error = nil; notice = nil
        phase = lessons.isEmpty ? .idle : .checking
        let task = Task { [selection] in
            await previous?.value  // Two preparations of the same lesson never overlap.
            guard !Task.isCancelled, !selection.isEmpty else { return }
            await readSources(selection, rescan: rescan)
        }
        checking = task
        return task
    }

    private func readSources(_ lessons: [NotesLessonChoice], rescan: Bool) async {
        let course = lessons[0].course
        do {
            let chosen = lessons.filter { $0.lecture != nil }
            guard chosen.count == lessons.count else { phase = .ready; return }
            let lectures = chosen.compactMap(\.lecture)
            var plan = try await self.plan(course, chosen)
            var earlier = await savedWork(plan, lectures: lectures)
            var waiting = Set(rescan ? lectures : plan.pending.compactMap(\.lectureID))
            if earlier == nil { waiting.formUnion(chosen.filter(usesAnotherTranscript).compactMap(\.lecture)) }
            var found: [String: NotesLessonSources] = [:]
            for lesson in chosen where waiting.contains(lesson.lecture!) {
                if Task.isCancelled { return }
                found[lesson.lecture!] = await prepare(lesson, rescan: rescan)
            }
            if !waiting.isEmpty {
                plan = try await self.plan(course, chosen)
                earlier = await savedWork(plan, lectures: lectures)
            }
            for lecture in lectures {
                var row = found[lecture] ?? NotesLessonSources()
                if let pack = pack(lecture) { row = NotesLessonSources(pack: pack, problem: row.problem) }
                // A lesson with a transcript that still cannot be used: the engine says why.
                if row.problem == nil, !row.transcript.isEmpty { row.problem = plan.pending.first { $0.lectureID == lecture }?.reason }
                found[lecture] = row
            }
            guard !Task.isCancelled else { return }
            sources.merge(found) { $1 }
            agent = plan.model; saved = earlier; planned = plan.status == "PLANNED"
            unresolved = plan.status == "NEEDS_SELECTION" ? (plan.unresolved.isEmpty ? [NotesWarning.unspecified] : plan.unresolved.map(\.text)) : []
            phase = .ready
        } catch {
            guard !Task.isCancelled else { return }
            self.error = Self.text(error); phase = .ready; sources = sources.filter { item in !lessons.contains { $0.lecture == item.key } }
        }
    }

    private func plan(_ course: String, _ lessons: [NotesLessonChoice]) async throws -> NotesPlan {
        let reply: NotesCommandReply<NotesPlan> = try await engine.call("notes.plan", ["course": course, "lessons": Self.numbers(lessons)], timeout: 300)
        guard let plan = reply.data else { throw NotesEngineError(code: reply.exitCode, message: "MyNotes non ha restituito il riepilogo delle fonti.") }
        return plan
    }

    /// Builds the lesson's source pack from its existing transcript. Without one
    /// the command could start a transcription, so it is never called.
    private func prepare(_ lesson: NotesLessonChoice, rescan: Bool) async -> NotesLessonSources {
        guard let lecture = lesson.lecture else { return NotesLessonSources() }
        let kept = (pack(lecture)?.sources ?? []).filter { FileManager.default.fileExists(atPath: $0.path) }
        guard let transcript = lesson.transcriptPath ?? kept.first(where: { $0.role == "imported_transcript" })?.path else { return NotesLessonSources() }
        var arguments = ["prepare", lecture, "--workspace", engine.workspace, "--transcript", transcript]
        for source in kept {
            switch source.role {
            case "web_snapshot": arguments += ["--web-snapshot", source.path]
            // Looking again for the files means letting the course folders decide.
            case "lecture_material", "syllabus": if !rescan { arguments += ["--material", source.path] }
            case "personal_notes": if !rescan { arguments += ["--personal-notes", source.path] }
            default: break
            }
        }
        do {
            // Changing the selection abandons the summary, never a preparation half way.
            let work = Task.detached { [engine, arguments] in try await engine.command(arguments, timeout: 1200) }
            _ = try await work.value
            return NotesLessonSources()
        } catch { return NotesLessonSources(problem: Self.text(error)) }
    }

    private func pack(_ lecture: String) -> NotesLessonSources.Pack? {
        let url = URL(fileURLWithPath: engine.workspace).appendingPathComponent("runs/\(lecture)/source_pack.json")
        return (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(NotesLessonSources.Pack.self, from: $0) }
    }

    /// The person chose another transcript for this lesson after its sources were prepared.
    private func usesAnotherTranscript(_ lesson: NotesLessonChoice) -> Bool {
        guard let chosen = lesson.transcriptPath, let lecture = lesson.lecture else { return false }
        let used = (pack(lecture)?.sources ?? []).filter { $0.role == "imported_transcript" }.map(\.path)
        return !used.isEmpty && !used.contains(chosen)
    }

    /// The most recent work on the same lessons: the plan's own, or a later explicit regeneration.
    private func savedWork(_ plan: NotesPlan, lectures: [String]) async -> NotesOutcome? {
        guard plan.status == "PLANNED" else { return nil }
        let jobs = (try? await self.jobs()) ?? []
        let latest = jobs.first { $0.writesNotes && !$0.isRunning && $0.batchID != nil && Set($0.lectures) == Set(lectures) }?.batchID
        var newest: NotesResult?
        for batch in Set([latest, plan.batchID].compactMap { $0 }) {
            // An unknown batch is an error for the engine: nothing was saved for it.
            let reply = try? await engine.call("notes.batchStatus", ["batchId": batch], as: NotesCommandReply<NotesBatchStatus>.self)
            if let request = reply?.data?.request, (request.updatedAt ?? 0) >= (newest?.updatedAt ?? 0) { newest = request }
        }
        guard let newest else { return nil }
        let value = NotesOutcome(newest)
        if value.kind == .awaitingApproval, let publication = jobs.first(where: { $0.method == "notes.publish" && $0.state == "COMPLETED" && $0.params?.candidate == value.candidate })?.result?.publication {
            return NotesOutcome(published: publication, after: value) ?? value
        }
        return value
    }

    private func jobs() async throws -> [NotesJob] {
        try await engine.call("job.list", ["limit": 200], as: NotesJobList.self).jobs
    }

    // MARK: Running

    /// Finds a job left running by an earlier session of the app.
    @discardableResult func reattach() -> Task<Void, Never>? {
        guard idle else { return nil }
        return Task {
            guard let job = (try? await jobs())?.first(where: { $0.isRunning && ($0.writesNotes || $0.method == "notes.publish") }), idle else { return }
            checking?.cancel()
            await follow(job)
        }
    }

    /// Starts one job. A second call while the first is starting or running does nothing.
    /// `resume` continues the stopped work; `regenerate` writes a new version and costs a new generation.
    @discardableResult func start(_ mode: Start) -> Task<Void, Never>? {
        guard idle else { return nil }
        if mode == .new {
            guard canStart, let course = selection.first?.course else { return nil }
            return launch("notes.run", ["course": course, "lessons": Self.numbers(selection)], lectures: selection.compactMap(\.lecture))
        }
        guard let work = current, work.kind != .runningElsewhere, let course = work.lectures.first?.components(separatedBy: "-L").first else { return nil }
        if mode == .resume {
            guard work.canResume, let batch = work.batchID else { return nil }
            return launch("notes.run", ["course": course, "resume": batch], lectures: work.lectures)
        }
        let numbers = work.lectures.compactMap(NotesLecture.number).sorted().map(String.init).joined(separator: ",")
        return launch("notes.run", ["course": course, "lessons": numbers, "regenerate": true], lectures: work.lectures)
    }

    /// Writes the approved preview into the course Word.
    @discardableResult func approve() -> Task<Void, Never>? {
        guard idle, let waiting = current, waiting.kind == .awaitingApproval, let candidate = waiting.candidate, let lecture = waiting.lectures.first else { return nil }
        return launch("notes.publish", ["lecture": lecture, "candidate": candidate], lectures: waiting.lectures)
    }

    private func launch(_ method: String, _ parameters: [String: Any], lectures: [String]) -> Task<Void, Never> {
        let before = phase
        phase = .starting; error = nil; notice = nil
        checking?.cancel()
        return Task {
            do {
                if let active = try await runningJob() {
                    notice = "C’è già un lavoro sugli appunti in corso: te lo mostro. La nuova richiesta non è partita."
                    await follow(active); return
                }
                let started: NotesStarted = try await engine.call(method, parameters)
                await follow(started.job, lectures: lectures)
            } catch {
                // The job may have started even if its confirmation was lost.
                if let active = try? await runningJob() { await follow(active, lectures: lectures); return }
                self.error = Self.text(error); phase = before
            }
        }
    }

    private func runningJob() async throws -> NotesJob? {
        try await jobs().first { $0.isRunning && ($0.writesNotes || $0.method == "notes.publish") }
    }

    private func follow(_ job: NotesJob, lectures: [String] = []) async {
        let publishing = job.method == "notes.publish"
        outcome = publishing ? current : nil
        run = NotesRun(jobID: job.id, lectures: lectures.isEmpty ? job.lectures : lectures,
                       startedAt: job.startedAt.map { Date(timeIntervalSince1970: $0) } ?? Date(), stage: job.lastProgress?.stage, publishing: publishing)
        phase = .running
        var failures = 0.0
        // A stage announced between two connections is only in the job's record: ask soon after
        // the start, when writing begins at once, then every half minute.
        var patience = 2
        while !Task.isCancelled {
            do {
                // The engine answers when the job ends; its events carry the stages.
                let current: NotesJob = try await engine.call("job.wait", ["jobId": job.id, "timeoutSeconds": patience], timeout: 90) { [weak self] event in
                    guard event.params.jobId == job.id, let stage = event.params.stage else { return }
                    Task { @MainActor [weak self] in self?.advance(job.id, stage) }
                }
                failures = 0; patience = 30; run?.disconnected = false
                if let stage = current.lastProgress?.stage { advance(job.id, stage) }
                if !current.isRunning { finish(current); return }
            } catch {
                if (error as? NotesEngineError)?.code == NotesEngineError.jobNotFound { finish(job); return }
                failures += 1; run?.disconnected = true
                try? await Task.sleep(for: .seconds(min(30, retryDelay * failures)))
            }
        }
    }

    private func advance(_ job: String, _ stage: String) {
        if run?.jobID == job { run?.stage = stage }
    }

    private func finish(_ job: NotesJob) {
        let followed = run
        run = nil; phase = .finished
        if job.method == "notes.publish" {
            if let publication = job.result?.publication, let value = NotesOutcome(published: publication, after: outcome) { outcome = value; return }
            error = "Il Word del corso non è stato aggiornato e resta com’era." + (job.error?.message.map { " " + $0 } ?? "")
            if outcome == nil { phase = .idle }
            return
        }
        var value = job.result?.data.map(NotesOutcome.init) ?? NotesOutcome(job: job)
        if value.lectures.isEmpty { value.lectures = followed?.lectures ?? [] }
        outcome = value
    }

    /// Asks the engine to stop. The connection stays open until the job has
    /// really ended, because the engine escalates from the same process.
    @discardableResult func interrupt() -> Task<Void, Never>? {
        guard let current = run, !current.interrupting, !current.publishing else { return nil }
        run?.interrupting = true; error = nil
        return Task {
            do {
                let job: NotesJob = try await engine.call("job.wait", ["jobId": current.jobID, "timeoutSeconds": 60], timeout: 90,
                                                          first: ("job.cancel", ["jobId": current.jobID]))
                if job.isRunning, run?.jobID == current.jobID { throw NotesEngineError(code: 0, message: "Il lavoro è ancora attivo. Riprova tra poco.") }
            } catch {
                guard run?.jobID == current.jobID else { return }
                run?.interrupting = false; self.error = "Non sono riuscito a interrompere il lavoro. " + Self.text(error)
            }
        }
    }

    /// Leaves the outcome and returns to the choice of lessons.
    func dismissOutcome() {
        guard idle else { return }
        outcome = nil; notice = nil; error = nil
        if phase == .finished { phase = .idle }
    }

    static func numbers(_ lessons: [NotesLessonChoice]) -> String { lessons.compactMap(\.number).sorted().map(String.init).joined(separator: ",") }
    static func text(_ error: Error) -> String { EngineMessage.plain(error.localizedDescription) }
}
