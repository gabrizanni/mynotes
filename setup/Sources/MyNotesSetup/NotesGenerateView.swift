import SwiftUI

/// Paid, destructive or course-wide actions always pass through one of these questions.
private enum NotesQuestion: Identifiable {
    case start, rewrite, resume, regenerate, approve, interrupt
    var id: Self { self }
    var title: String {
        switch self {
        case .start: return "Generare gli appunti?"
        case .resume: return "Riprendere il lavoro?"
        case .rewrite, .regenerate: return "Generare di nuovo da capo?"
        case .approve: return "Aggiornare il Word del corso?"
        case .interrupt: return "Interrompere il lavoro?"
        }
    }
    var action: String {
        switch self {
        case .start: return "Genera"
        case .resume: return "Riprendi"
        case .rewrite, .regenerate: return "Genera da capo"
        case .approve: return "Aggiorna Word"
        case .interrupt: return "Interrompi"
        }
    }
}

struct NotesGenerateView: View {
    @ObservedObject var notes: NotesModel
    @ObservedObject var capture: CaptureModel
    /// The model chosen for notes in Settings, used by a new version.
    let writer: String
    /// Nil shows the current work only, whatever course it belongs to.
    let course: String?
    let preselected: Set<String>
    @Environment(\.dismiss) private var dismiss
    @CaptureViewState private var chosen = Set<String>()
    @CaptureViewState private var showsOutcome = false
    @CaptureViewState private var showsSaved = false
    @CaptureViewState private var question: NotesQuestion?

    init(notes: NotesModel, capture: CaptureModel, writer: String, course: String? = nil, preselected: Set<String> = []) {
        self.notes = notes; self.capture = capture; self.writer = writer; self.course = course; self.preselected = preselected
    }
    private var choices: [NotesLessonChoice] { course.map { NotesLessonChoice.all(capture.lessons, course: $0) } ?? [] }
    /// Chosen lessons whose notes are already in the course Word: writing them again is paid again.
    private var rewritten: [NotesLessonChoice] { choices.filter { chosen.contains($0.id) && $0.inCourseWord } }
    private var courseName: String { course.flatMap { code in capture.snapshot?.courses.first { $0.code == code }?.name } ?? "" }

    /// The outcome filling the sheet: the run just followed, or earlier work opened from its summary.
    private var opened: NotesOutcome? { showsOutcome || course == nil ? notes.outcome : showsSaved ? notes.saved : nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Genera appunti").font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                if !courseName.isEmpty { Text(courseName).foregroundStyle(.secondary) }
            }.padding(.horizontal, 28).padding(.top, 28).padding(.bottom, 16)
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if let notice = notes.notice { Label(notice, systemImage: "info.circle").font(.callout) }
                    if let run = notes.run { NotesRunView(run: run) }
                    else if notes.phase == .starting { NotesProgressRow(text: "Avvio il lavoro…") }
                    else if let opened { NotesOutcomeView(outcome: opened, capture: capture) }
                    else if course == nil { Text("Nessuna generazione in corso.").foregroundStyle(.secondary) }
                    else { selection }
                    if let error = notes.error ?? capture.error {
                        Label(error, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(.red).textSelection(.enabled)
                    }
                }.padding(28).frame(maxWidth: .infinity, alignment: .leading)
            }
            if notes.run == nil, notes.phase != .starting, opened == nil, let saved = notes.saved {
                Divider()
                savedSummary(saved).padding(.horizontal, 28).padding(.vertical, 16).background(WorkspaceStyle.subtle)
            }
            Divider()
            footer.padding(.horizontal, 28).padding(.vertical, 16)
        }
        .frame(minWidth: 560, idealWidth: 620, minHeight: 480, idealHeight: 580)
        .background(WorkspaceStyle.background)
        .onAppear {
            showsOutcome = notes.run != nil
            guard notes.run == nil, course != nil else { return }
            chosen = preselected.intersection(choices.filter { $0.lecture != nil }.map(\.id))
            check()
        }
        .onChange(of: notes.run != nil) { _, running in if running { showsOutcome = true } }
        .onDisappear { if notes.run == nil, showsOutcome || course == nil { notes.dismissOutcome() } }
        .confirmationDialog(question?.title ?? "", isPresented: Binding(get: { question != nil }, set: { if !$0 { question = nil } }), presenting: question) { value in
            Button(value.action, role: value == .interrupt ? .destructive : nil) { confirm(value) }
            Button("Annulla", role: .cancel) {}
        } message: { Text(message($0)) }
    }

    // MARK: Lessons and sources

    @ViewBuilder private var selection: some View {
        if choices.isEmpty {
            Text("Questo corso non ha ancora lezioni con una trascrizione o un audio.").foregroundStyle(.secondary)
        } else {
            Text("Scegli le lezioni. Prima di partire vedi quali fonti userà MyNotes.").foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(choices) { lesson in
                    VStack(alignment: .leading, spacing: 8) {
                        Toggle(isOn: Binding(get: { chosen.contains(lesson.id) }, set: { on in
                            if on { chosen.insert(lesson.id) } else { chosen.remove(lesson.id) }
                            check()
                        })) { Text(lesson.name).font(.body.weight(.medium)).lineLimit(2) }
                            .toggleStyle(.checkbox).disabled(lesson.lecture == nil)
                        if lesson.inCourseWord { Text("Già nel Word del corso").font(.callout).foregroundStyle(.secondary).padding(.leading, 20) }
                        if lesson.lecture == nil {
                            Text(lesson.number == nil ? "Assegna un numero alla lezione da «Modifica lezione…» per generare gli appunti." : "Gli appunti sono disponibili per i numeri di lezione da 1 a 99.")
                                .font(.callout).foregroundStyle(.secondary).padding(.leading, 20)
                        } else if chosen.contains(lesson.id) {
                            sources(lesson).padding(.leading, 20)
                        }
                    }.padding(.vertical, 12).frame(maxWidth: .infinity, alignment: .leading)
                    Divider()
                }
            }
            if notes.phase == .ready, !notes.selection.isEmpty, notes.saved == nil {
                HStack(spacing: 12) {
                    Button("Rileggi le fonti") { check(rescan: true) }.controlSize(.small)
                    Text("Hai appena aggiunto slide o altri file? MyNotes li cerca di nuovo nelle cartelle del corso.").font(.caption).foregroundStyle(.secondary)
                }
            }
            if !notes.unresolved.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Label("Prima di partire serve una tua scelta sulle fonti", systemImage: "exclamationmark.circle").font(.callout.weight(.medium)).foregroundStyle(.orange)
                    ForEach(notes.unresolved, id: \.self) { Text($0).font(.callout).textSelection(.enabled) }
                    Text("Sistema i file del corso e premi «Rileggi le fonti», oppure chiedi aiuto dalla chat.").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
    }

    /// Always in view: with this selection there is already something to open or resume.
    private func savedSummary(_ saved: NotesOutcome) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(saved.title).font(.callout.weight(.medium))
                Text(saved.explanation).font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 0)
            if saved.kind != .runningElsewhere { Button("Dettagli") { showsSaved = true }.accessibilityLabel("Dettagli del lavoro già salvato") }
            if let document = saved.documents.first { NotesOpenButton(document: document, preview: saved.kind == .awaitingApproval, capture: capture) }
        }
    }

    @ViewBuilder private func sources(_ lesson: NotesLessonChoice) -> some View {
        if notes.phase == .checking {
            NotesProgressRow(text: "Leggo le fonti…").font(.callout)
        } else if let row = lesson.lecture.flatMap({ notes.sources[$0] }) {
            VStack(alignment: .leading, spacing: 6) {
                source("Trascrizione", row.transcript, missing: "manca. Collega un TXT o trascrivi l’audio dalla pagina della lezione.", required: true)
                source("Slide e materiali", row.materials, missing: "nessun file trovato per questa lezione")
                if !row.personalNotes.isEmpty { source("Quaderno personale", row.personalNotes, missing: "") }
                if !row.syllabus.isEmpty { source("Programma del corso", row.syllabus, missing: "") }
                if !row.web.isEmpty { source("Pagine web salvate", row.web, missing: "") }
                if let problem = row.problem {
                    Label("Queste fonti non sono utilizzabili: " + problem, systemImage: "exclamationmark.circle").foregroundStyle(.orange).textSelection(.enabled)
                }
            }.font(.callout)
        }
    }

    private func source(_ title: String, _ files: [String], missing: String, required: Bool = false) -> some View {
        Label {
            Text(title + ": ").fontWeight(.medium) + Text(files.isEmpty ? missing : files.joined(separator: ", ")).foregroundStyle(.secondary)
        } icon: {
            Image(systemName: files.isEmpty ? (required ? "exclamationmark.circle" : "minus.circle") : "checkmark.circle")
                .foregroundStyle(files.isEmpty ? (required ? Color.orange : .secondary) : .green)
        }.accessibilityElement(children: .combine)
    }

    private func check(rescan: Bool = false) {
        showsOutcome = false; showsSaved = false; capture.error = nil
        notes.check(choices.filter { chosen.contains($0.id) }, rescan: rescan)
    }

    // MARK: Actions

    private var footer: some View {
        HStack(spacing: 12) {
            Button("Chiudi") { dismiss() }.keyboardShortcut(.cancelAction)
            Spacer()
            if let run = notes.run {
                if !run.publishing { Button("Interrompi…", role: .destructive) { question = .interrupt }.disabled(run.interrupting) }
            } else if notes.phase == .starting {
                Button("Avvio…") {}.disabled(true)
            } else if let work = opened ?? (course == nil ? nil : notes.saved) {
                if opened != nil, course != nil { Button("Altre lezioni") { check() } }
                actions(work)
            } else if course != nil {
                let again = !rewritten.isEmpty
                Button(again && rewritten.count == chosen.count ? "Genera da capo…" : "Genera appunti…") { question = again ? .rewrite : .start }
                    .buttonStyle(NotesProminence(prominent: !again))
                    .disabled(!notes.canStart || capture.isPreview)
            }
        }
    }

    @ViewBuilder private func actions(_ work: NotesOutcome) -> some View {
        if work.kind != .runningElsewhere, work.kind != .needsTranscript, !work.lectures.isEmpty {
            Button("Genera da capo…") { question = .regenerate }.disabled(capture.isPreview)
        }
        if work.canResume {
            Button(work.kind == .awaitingApproval ? "Ricrea anteprima…" : "Riprendi…") { question = .resume }
                .buttonStyle(NotesProminence(prominent: work.kind == .stopped)).disabled(capture.isPreview)
        }
        if work.kind == .awaitingApproval, work.candidate != nil {
            Button("Aggiorna il Word del corso…") { question = .approve }.buttonStyle(.borderedProminent).disabled(capture.isPreview)
        }
    }

    private func confirm(_ value: NotesQuestion) {
        switch value {
        case .start, .rewrite: notes.start(.new)
        case .resume: notes.start(.resume)
        case .regenerate: notes.start(.regenerate)
        case .approve: notes.approve()
        case .interrupt: notes.interrupt()
        }
    }

    private func message(_ value: NotesQuestion) -> String {
        switch value {
        case .start:
            let agent = notes.agent?.label ?? writer
            return "\(NotesLecture.label(notes.selection.compactMap(\.lecture))). \(agent) scrive gli appunti una sola volta e usa la quota del tuo abbonamento. MyNotes non ripete la richiesta da solo: se qualcosa si ferma, il lavoro salvato resta sul Mac e decidi tu."
        case .rewrite:
            let lectures = rewritten.compactMap(\.lecture)
            return "\(NotesLecture.label(lectures)): gli appunti sono già nel Word del corso. Se continui, MyNotes li riscrive con una nuova generazione completa, che usa altra quota del tuo abbonamento. "
                + (lectures.count < chosen.count ? "Se vuoi solo gli appunti nuovi, togli dalla scelta le lezioni già nel Word." : "Per rileggerli basta aprire il Word.")
        case .resume:
            return "MyNotes riparte da ciò che è già salvato. Se l’agente non aveva ancora consegnato gli appunti, può servire altra quota del tuo abbonamento."
        case .regenerate:
            return "Serve una nuova generazione completa con \(writer), che usa altra quota del tuo abbonamento. Gli appunti e i tentativi precedenti restano salvati."
        case .approve:
            return "Le nuove lezioni entrano nel Word del corso. Prima viene salvata una copia della versione attuale, che ritrovi nella Cronologia appunti del corso."
        case .interrupt:
            return "Ciò che è già salvato resta. Se l’agente sta ancora scrivendo, la sua risposta va persa e per finire può servire una nuova generazione."
        }
    }
}

/// Lets one button be prominent only when it is the natural next step.
private struct NotesProminence: PrimitiveButtonStyle {
    let prominent: Bool
    func makeBody(configuration: Configuration) -> some View {
        if prominent { Button(configuration).buttonStyle(.borderedProminent) } else { Button(configuration).buttonStyle(.bordered) }
    }
}

private struct NotesProgressRow: View {
    let text: String
    var body: some View {
        // Merged with the spinner, the words would be read as an unnamed busy indicator.
        HStack(spacing: 10) { ProgressView().controlSize(.small).accessibilityHidden(true); Text(text).foregroundStyle(.secondary) }
    }
}

private struct NotesRunView: View {
    let run: NotesRun
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(NotesLecture.label(run.lectures)).font(.headline)
            HStack(spacing: 12) {
                ProgressView().controlSize(.small).accessibilityHidden(true)
                Text(run.stageLabel).font(.title3)
                Spacer()
                NotesElapsed(since: run.startedAt)
            }
            if run.disconnected {
                Label("Non riesco a leggere l’avanzamento. Il lavoro continua e riprovo da solo.", systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.orange)
            }
            Text("Puoi chiudere questa finestra e anche MyNotes: il lavoro continua e lo ritrovi qui.").font(.callout).foregroundStyle(.secondary)
        }
    }
}

private struct NotesElapsed: View {
    let since: Date
    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let elapsed = Duration.seconds(max(0, context.date.timeIntervalSince(since)).rounded(.down))
            Text(elapsed.formatted(.time(pattern: .hourMinuteSecond))).monospacedDigit().font(.callout).foregroundStyle(.secondary)
                .accessibilityLabel("Tempo trascorso: " + elapsed.formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide).locale(Locale(identifier: "it_IT"))))
                .accessibilityAddTraits(.updatesFrequently)
        }
    }
}

struct NotesOutcomeView: View {
    let outcome: NotesOutcome
    @ObservedObject var capture: CaptureModel
    private static let shortList = 6
    private var symbol: (name: String, color: Color) {
        switch outcome.kind {
        case .delivered: return outcome.points.isEmpty ? ("checkmark.circle.fill", .green) : ("checkmark.circle", .green)
        case .awaitingApproval, .notInCourseWord: return ("doc.badge.clock", .accentColor)
        case .runningElsewhere: return ("hourglass", .secondary)
        case .stopped, .needsTranscript: return ("pause.circle", .orange)
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: symbol.name).foregroundStyle(symbol.color).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 6) {
                    Text(outcome.title).font(.headline)
                    if !outcome.lectures.isEmpty { Text(NotesLecture.label(outcome.lectures)).font(.callout).foregroundStyle(.secondary) }
                    Text(outcome.explanation).font(.callout).fixedSize(horizontal: false, vertical: true)
                }
            }
            ForEach(Array(outcome.documents.enumerated()), id: \.element.id) { index, document in
                HStack(spacing: 10) {
                    if index == 0 { open(document).buttonStyle(.borderedProminent) } else { open(document).buttonStyle(.bordered) }
                    Text(document.title).font(.callout).foregroundStyle(.secondary)
                    Spacer()
                    if outcome.kind != .awaitingApproval { Button("Mostra nel Finder") { capture.revealFile(document.path) }.buttonStyle(.link) }
                }
            }
            if !outcome.points.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text(outcome.points.count == 1 ? "Un punto da rivedere" : "\(outcome.points.count) punti da rivedere").font(.callout.weight(.medium)).accessibilityAddTraits(.isHeader)
                    list(outcome.points.prefix(Self.shortList))
                    if outcome.points.count > Self.shortList {
                        DisclosureGroup("Altri \(outcome.points.count - Self.shortList)") { list(outcome.points.dropFirst(Self.shortList)) }.font(.callout)
                    }
                }
            }
            if let detail = outcome.detail, !detail.isEmpty {
                let text = Text(detail).font(.callout).foregroundStyle(.secondary).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                if outcome.detailIsReason {
                    VStack(alignment: .leading, spacing: 6) { Text("Motivo indicato da MyNotes").font(.callout.weight(.medium)); text }
                } else { DisclosureGroup("Dettagli") { text }.font(.callout) }
            }
        }
    }
    private func open(_ document: NotesDocument) -> some View {
        NotesOpenButton(document: document, preview: outcome.kind == .awaitingApproval, capture: capture)
    }
    private func list(_ points: ArraySlice<String>) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(points, id: \.self) { point in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("•").accessibilityHidden(true)
                    Text(point).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                }.font(.callout)
            }
        }
    }
}

/// A preview opens as a read-only copy: the engine publishes exactly the file it checked.
private struct NotesOpenButton: View {
    let document: NotesDocument
    let preview: Bool
    let capture: CaptureModel
    var body: some View {
        Button(preview ? "Apri anteprima" : "Apri Word") {
            capture.openFile(preview ? (try? NotesPreview.copy(document.path, named: document.title).path) ?? document.path : document.path)
        }.accessibilityLabel((preview ? "Apri " : "Apri Word: ") + document.title)
    }
}

/// Keeps a running or just finished job reachable from every page.
struct NotesActivityBar: View {
    @ObservedObject var notes: NotesModel
    var show: () -> Void
    var body: some View {
        if let run = notes.run {
            HStack(spacing: 12) {
                ProgressView().controlSize(.small).accessibilityHidden(true)
                Text("Appunti · " + NotesLecture.label(run.lectures)).font(.callout.weight(.medium))
                Text(run.stageLabel).font(.callout).foregroundStyle(.secondary)
                NotesElapsed(since: run.startedAt)
                Spacer()
                Button("Mostra") { show() }
            }.padding(.horizontal, 24).padding(.vertical, 12).background(WorkspaceStyle.subtle)
        } else if let outcome = notes.outcome {
            HStack(spacing: 12) {
                Text(outcome.title).font(.callout.weight(.medium))
                Text(NotesLecture.label(outcome.lectures)).font(.callout).foregroundStyle(.secondary)
                Spacer()
                Button("Vedi esito") { show() }
                Button { notes.dismissOutcome() } label: { Image(systemName: "xmark") }.buttonStyle(.plain).accessibilityLabel("Chiudi esito")
            }.padding(.horizontal, 24).padding(.vertical, 12).background(WorkspaceStyle.subtle)
        }
    }
}
