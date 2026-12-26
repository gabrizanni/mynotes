import AppKit
import SwiftUI
import Combine
import UniformTypeIdentifiers

@MainActor final class WorkspaceState: ObservableObject {
    let capture = CaptureModel()
    let setup = SetupModel()
    let notes = NotesModel()
    let notesHistory = NotesHistoryModel()
    @Published var route: WorkspaceRoute = .today
    private var changes: AnyCancellable?

    init() {
        // A finished job, an undo or a restored version changes which lessons are in the course Word.
        changes = notes.$run.map { $0 != nil }.removeDuplicates().dropFirst()
            .merge(with: notesHistory.$busy.removeDuplicates().dropFirst())
            .sink { [capture] working in if !working { Task { await capture.reloadLibrary() } } }
    }
}

enum WorkspaceStyle {
    static let background = Color(nsColor: .textBackgroundColor)
    static let sidebar = Color(nsColor: .windowBackgroundColor)
    static let subtle = Color.primary.opacity(0.045)
    static let space: CGFloat = 8
    static let radius: CGFloat = 10
}

private enum WorkspaceSheet: Identifiable {
    case courses(String?), record, schedule, createLesson, edit(CaptureEvent), detail(String), importAudio([URL], String?), notes(String?)
    var id: String {
        switch self {
        case .courses: return "courses"; case .record: return "record"; case .schedule: return "schedule"
        case .createLesson: return "createLesson"
        case .edit(let event): return "edit:" + event.id
        case .detail(let id): return "detail:" + id
        case .importAudio: return "import"
        case .notes(let course): return "notes:" + (course ?? "")
        }
    }
}

private enum LibrarySection: String, Hashable {
    case lessons, history, profile
}

struct MyNotesWorkspaceView: View {
    @ObservedObject var state: WorkspaceState
    @ObservedObject var model: CaptureModel
    @ObservedObject var setup: SetupModel
    @CaptureViewState<WorkspaceSheet?> private var sheet: WorkspaceSheet?
    @CaptureViewState<Bool> private var showImporter = false
    @CaptureViewState<String?> private var importEventID: String?
    @CaptureViewState<String?> private var selectedLessonID: String?
    @CaptureViewState<String> private var query = ""
    @CaptureViewState<String> private var course = "all"
    @CaptureViewState<LibrarySection> private var librarySection = .lessons
    @CaptureViewState<Bool> private var libraryRefreshing = false
    @CaptureViewState<WorkspaceActivityCourse> private var activityCourse = .all
    @CaptureViewState<Bool> private var coursesExpanded = true
    @CaptureViewState<Bool> private var attentionOnly = false
    @CaptureViewState<String> private var displayTimezoneID = TimeZone.autoupdatingCurrent.identifier
    @CaptureViewState<Date> private var clockInstant = Date()
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openSettings) private var openSettings
    private let poll = Timer.publish(every: 5, on: .main, in: .common).autoconnect()
    private var now: Date { ProcessInfo.processInfo.environment["MYNOTES_PREVIEW_DATE"].flatMap(CaptureDates.read) ?? clockInstant }
    private var lessons: [WorkspaceLesson] { model.lessons }
    private var selectedCourse: CaptureCourse? { model.snapshot?.courses.first { $0.code == course } }
    private var clock: WorkspaceCalendar { WorkspaceCalendar(timezone: displayTimezoneID) }
    private var collection: [WorkspaceLesson] {
        lessons.filter {
            ($0.hasContent || $0.inCourseWord || $0.registry?.eventIDs.isEmpty == true || ($0.event?.end ?? .distantFuture) < now)
            && (course == "all" || (course == "none" ? $0.isUnassigned : $0.courseCode == course))
            && (!attentionOnly || $0.needsAttention)
            && (query.isEmpty || ($0.title + " " + ($0.courseCode ?? "") + " " + courseName($0.courseCode)).localizedStandardContains(query))
        }
    }
    var body: some View {
        NavigationSplitView {
            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Image(systemName: "book.closed.fill").foregroundStyle(.tint)
                    Text("MyNotes").font(.headline)
                    Spacer()
                }.padding(.horizontal, 20).padding(.vertical, 24)
                List(selection: $state.route) {
                    ForEach(WorkspaceRoute.allCases) { route in
                        Button {
                            state.route = route
                            if route == .library { selectCourse("all"); coursesExpanded = true }
                        } label: { HStack {
                            Label(route.title, systemImage: route.symbol)
                            Spacer()
                            if route == .activity, let count = model.queue?.activeJobs.count, count > 0 {
                                Text(count, format: .number).font(.caption).foregroundStyle(.secondary)
                            }
                        } }.buttonStyle(.plain).tag(route).padding(.vertical, 5)
                        if route == .library {
                            DisclosureGroup("Corsi", isExpanded: $coursesExpanded) {
                                ForEach(model.snapshot?.courses ?? []) { item in
                                    Button { selectCourse(item.code); state.route = .library } label: {
                                        HStack { Text(item.name); Spacer(); if course == item.code && state.route == .library { Image(systemName: "checkmark") } }
                                    }.buttonStyle(.plain).padding(.vertical, 4)
                                }
                                Button("Da associare") { selectCourse("none"); state.route = .library }.buttonStyle(.plain)
                                Button("Elenco corsi…") { sheet = .courses(nil) }.buttonStyle(.plain).padding(.top, 8)
                            }
                        }
                    }
                }.listStyle(.sidebar)
                VStack(spacing: 8) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Chat · " + setup.chatModelSelection.summary).lineLimit(2).help(setup.chatModelSelection.summary)
                        Text("Note · " + setup.notesModelSelection.summary).lineLimit(2).help(setup.notesModelSelection.summary)
                        Button("Modelli AI…") {
                            UserDefaults.standard.set("agents", forKey: "MyNotesSettingsSection")
                            openSettings()
                        }.buttonStyle(.link)
                    }.font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 8)
                    Button { setup.openChat() } label: { Label("Apri chat esterna", systemImage: "arrow.up.right.square").frame(maxWidth: .infinity, alignment: .leading) }
                        .buttonStyle(.plain).disabled(model.isPreview || !setup.prepared || !setup.providerFound || !setup.agentUsable || !setup.allModelsValid || setup.savingSelection || setup.busy)
                        .help("Apre l’agente selezionato. Gestisci agente e strumenti nelle Impostazioni.")
                    Button { openSettings() } label: { Label("Impostazioni", systemImage: "gearshape").frame(maxWidth: .infinity, alignment: .leading) }
                        .buttonStyle(.plain).keyboardShortcut(",", modifiers: .command)
                }.font(.callout).padding(20)
            }.background(WorkspaceStyle.sidebar).navigationSplitViewColumnWidth(min: 176, ideal: 192, max: 232)
        } detail: {
            VStack(spacing: 0) {
                if model.snapshot?.isRecording == true || model.snapshot?.isExporting == true {
                    WorkspaceRecordingBar(model: model)
                    Divider()
                }
                NotesActivityBar(notes: state.notes) { sheet = .notes(nil) }
                if model.error != nil || model.refreshWarning != nil || model.recorderRecoveryBlocked {
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: "exclamationmark.circle").foregroundStyle(.orange)
                        Text(model.recorderRecoveryBlocked ? "Capture riprenderà quando chiudi Digiexam e torni a MyNotes." : model.error ?? model.refreshWarning ?? "")
                            .font(.callout).textSelection(.enabled)
                        Spacer()
                        Button("Riprova") { Task { await refresh(recover: true) } }.controlSize(.small)
                        if model.error != nil { Button { model.error = nil } label: { Image(systemName: "xmark") }.buttonStyle(.plain).accessibilityLabel("Chiudi messaggio") }
                    }.padding(16).background(WorkspaceStyle.subtle)
                    Divider()
                }
                if model.snapshot == nil {
                    ContentUnavailableView("Prepariamo il tuo spazio", systemImage: "book.closed", description: Text("Leggiamo calendario e raccolta. Se serve, completa la configurazione dalle Impostazioni."))
                } else {
                    page.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }.background(WorkspaceStyle.background)
            .navigationTitle(state.route.title)
            .toolbar { workspaceToolbar }
        }
        .overlay(alignment: .bottomTrailing) {
            if let notice = model.notice {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "checkmark.circle").foregroundStyle(.secondary)
                    Text(notice).font(.callout).fixedSize(horizontal: false, vertical: true)
                    Button { model.notice = nil } label: { Image(systemName: "xmark") }.buttonStyle(.plain).accessibilityLabel("Chiudi conferma")
                }.padding(16).frame(maxWidth: 440, alignment: .leading)
                    .background(WorkspaceStyle.sidebar, in: RoundedRectangle(cornerRadius: 10)).padding(20)
            }
        }
        .task(id: model.notice) {
            guard let notice = model.notice else { return }
            try? await Task.sleep(for: .seconds(10))
            if !Task.isCancelled && model.notice == notice { model.notice = nil }
        }
        .onChange(of: course) { _, _ in
            if let id = selectedLessonID, !collection.contains(where: { $0.id == id }) { selectedLessonID = nil }
        }
        .onChange(of: model.lessonProjectionRevision) { _, _ in
            if let id = selectedLessonID, !collection.contains(where: { $0.id == id }) { selectedLessonID = nil }
        }
        .onChange(of: state.route) { _, value in if value == .library { coursesExpanded = true } }
        .onChange(of: model.importedRecordingID) { _, id in
            if let id, let lesson = lessons.first(where: { $0.audio.contains(where: { $0.id == id }) }) {
                selectedLessonID = lesson.id; query = ""; selectCourse("all"); librarySection = .lessons
                attentionOnly = false; state.route = .library
            }
        }
        .frame(minWidth: 900, minHeight: 620)
        .background(CaptureWindowLease().frame(width: 0, height: 0))
        .task {
            if ProcessInfo.processInfo.environment["MYNOTES_INITIAL_SECTION"] == "capture" { state.route = .calendar }
            if let route = ProcessInfo.processInfo.environment["MYNOTES_INITIAL_ROUTE"].flatMap(WorkspaceRoute.init(rawValue:)) { state.route = route }
            if !model.isPreview { state.notes.reattach() }
            await refresh(recover: true)
        }
        .environment(\.timeZone, TimeZone(identifier: displayTimezoneID) ?? .autoupdatingCurrent)
        .onReceive(NotificationCenter.default.publisher(for: .NSSystemTimeZoneDidChange).receive(on: RunLoop.main)) { _ in
            displayTimezoneID = TimeZone.autoupdatingCurrent.identifier
            clockInstant = Date()
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSSystemClockDidChange).receive(on: RunLoop.main)) { _ in clockInstant = Date() }
        .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged).receive(on: RunLoop.main)) { _ in clockInstant = Date() }
        .onChange(of: setup.chatModelSelection.provider) { _, _ in setup.refreshProvider() }
        .onChange(of: scenePhase) { _, phase in if phase == .active && sheet == nil { Task { await refresh(recover: true) } } }
        .onReceive(poll) { date in
            if abs(date.timeIntervalSince(clockInstant)) >= 30 { clockInstant = date }
            guard scenePhase == .active, sheet == nil, model.claimPoll(at: date) else { return }
            Task { await model.refresh(silent: true, includeLibrary: true) }
        }
        .fileImporter(isPresented: $showImporter, allowedContentTypes: [.audio], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls): sheet = .importAudio(urls, importEventID)
            case .failure(let error): model.error = error.localizedDescription
            }
        }
        .dropDestination(for: URL.self) { urls, _ in
            guard !urls.isEmpty, !model.busy, !model.queueBusy else { return false }
            sheet = .importAudio(urls, nil); return true
        }
        .sheet(item: $sheet, onDismiss: { Task { await model.refresh(silent: true, includeLibrary: true) } }) { kind in
            if let snapshot = model.snapshot {
                switch kind {
                case .courses(let code):
                    LibraryManagementView(model: model, course: code) { code in
                        selectCourse(code)
                        librarySection = .profile
                        state.route = .library
                        sheet = nil
                    }
                case .record: CaptureLessonForm(model: model, snapshot: snapshot, event: nil, immediate: true)
                case .schedule: CaptureLessonForm(model: model, snapshot: snapshot, event: nil, immediate: false)
                case .createLesson: LessonMetadataEditor(model: model)
                case .edit(let event):
                    if let lesson = model.libraryLessons.first(where: { $0.eventIDs.contains(event.id) }) {
                        LessonMetadataEditor(model: model, lessonID: lesson.id)
                    } else {
                        CaptureLessonForm(model: model, snapshot: snapshot, event: event, immediate: false)
                    }
                case .importAudio(let urls, let eventID): WorkspaceAudioImportView(model: model, urls: urls, initialEventID: eventID, initialCourse: course == "all" || course == "none" ? nil : course)
                case .notes(let course): NotesGenerateView(notes: state.notes, capture: model, writer: setup.notesModelSelection.summary, course: course)
                case .detail(let id):
                    NavigationStack {
                        if let lesson = model.lesson(withID: id) {
                            WorkspaceLessonDetail(model: model, notes: state.notes, writer: setup.notesModelSelection.summary, lesson: lesson, courseName: courseName(lesson.courseCode))
                        } else { ContentUnavailableView("Lezione non disponibile", systemImage: "doc.questionmark") }
                    }.toolbar { ToolbarItem(placement: .confirmationAction) { Button("Fine") { sheet = nil } } }
                        .frame(minWidth: 560, idealWidth: 660, minHeight: 580, idealHeight: 680)
                }
            }
        }
    }
    @ToolbarContentBuilder private var workspaceToolbar: some ToolbarContent {
                ToolbarItemGroup(placement: .primaryAction) {
                    Menu {
                        Button("Importa audio…", systemImage: "square.and.arrow.down") { importAudio() }
                        Button("Programma lezione…", systemImage: "calendar.badge.plus") { sheet = .schedule }
                    } label: { Label("Aggiungi", systemImage: "plus").labelStyle(.titleAndIcon) }
                    .disabled(model.snapshot == nil || model.busy || model.queueBusy)
                    if model.snapshot?.isRecording != true && model.snapshot?.isExporting != true {
                        Button { sheet = .record } label: { Label("Registra", systemImage: "record.circle").labelStyle(.titleAndIcon) }
                            .disabled(model.recorderRecoveryBlocked || model.snapshot?.canStartManualRecording != true || model.busy || model.queueBusy)
                    }
                }
    }
    @ViewBuilder private var page: some View {
        switch state.route {
        case .today: today
        case .calendar:
            WorkspaceCalendarView(model: model, lessons: lessons, now: now) { sheet = .detail($0) }
        case .library: library
        case .activity:
            WorkspaceActivityView(model: model, course: $activityCourse) { sheet = .detail($0) }
        }
    }
    private var today: some View {
        let dayLessons = lessons.filter { lesson in
            lesson.event.map { clock.clipped(start: $0.start, end: $0.end, on: now) != nil } ?? (lesson.heldOn.map { clock.sameDay($0, now) } == true)
        }.sorted { $0.date < $1.date }
        let next = lessons.filter { ($0.event?.end ?? .distantPast) > now && $0.event?.eligibility == "SCHEDULED" }.min { $0.date < $1.date }
        let problems = lessons.filter(\.needsAttention).filter { $0.hasContent || $0.event?.eligibility != "SCHEDULED" }
        return ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(clock.heading(now, format: "EEEE d MMMM")).font(.largeTitle.weight(.semibold))
                    Text("Il tuo spazio per lezioni, audio e trascrizioni.").foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 12) {
                    Text("Le lezioni di oggi").font(.headline)
                    if dayLessons.isEmpty {
                        VStack(alignment: .leading, spacing: 16) {
                            Text("Oggi non ci sono lezioni in calendario.").foregroundStyle(.secondary)
                            if let next {
                                Text("La prossima è " + next.title + " · " + CaptureDates.label(next.event?.startsAt, zone: displayTimezoneID)).font(.callout)
                                Button("Vedi lezione") { sheet = .detail(next.id) }
                            } else { Button("Importa un audio") { importAudio() } }
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(20).background(WorkspaceStyle.subtle, in: RoundedRectangle(cornerRadius: 10))
                    } else {
                        ForEach(dayLessons) { lesson in
                            Button { sheet = .detail(lesson.id) } label: { WorkspaceLessonRow(lesson: lesson, subtitle: courseName(lesson.courseCode), snapshot: model.snapshot) }.buttonStyle(.plain)
                            Divider()
                        }
                    }
                }
                if !problems.isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack { Text("Da sistemare").font(.headline); Spacer(); Button("Vedi tutti") { attentionOnly = true; state.route = .library }.buttonStyle(.plain).foregroundStyle(.tint) }
                        ForEach(Array(problems.prefix(4))) { lesson in
                            Button { sheet = .detail(lesson.id) } label: {
                                HStack(spacing: 12) {
                                    Image(systemName: "exclamationmark.circle").foregroundStyle(.orange)
                                    Text(lesson.title).lineLimit(1)
                                    Spacer()
                                    Text(lesson.needsChoice ? "Scegli audio" : lesson.isUnassigned ? "Da associare" : "Da verificare").font(.callout).foregroundStyle(.secondary)
                                    Image(systemName: "chevron.right").foregroundStyle(.tertiary)
                                }.padding(.vertical, 10).contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                    }
                }
                if let snapshot = model.snapshot, !snapshot.enabled || snapshot.paused || snapshot.running == false {
                    HStack(spacing: 12) {
                        Image(systemName: "mic.slash").foregroundStyle(.secondary)
                        VStack(alignment: .leading, spacing: 4) { Text(snapshot.stateLabel).font(.callout.weight(.medium)); Text(snapshot.paused ? "Il calendario resta in pausa finché non lo riprendi." : "Gestisci registrazione e calendario nelle Impostazioni.").font(.caption).foregroundStyle(.secondary) }
                        Spacer(); Button("Impostazioni") { openSettings() }
                    }.padding(16).background(WorkspaceStyle.subtle, in: RoundedRectangle(cornerRadius: 10))
                }
            }.padding(32).frame(maxWidth: 940, alignment: .leading).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
    private var library: some View {
        VStack(spacing: 0) {
            if let selectedCourse {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(selectedCourse.name).font(.title.weight(.semibold))
                            .accessibilityAddTraits(.isHeader)
                        Spacer(minLength: 0)
                        if let word = lessons.first(where: { $0.courseCode == selectedCourse.code && $0.courseWord != nil })?.courseWord {
                            Button("Apri Word", systemImage: "doc.richtext") { model.openFile(word) }
                                .help(word).accessibilityLabel("Apri il Word del corso")
                        }
                    }
                    Text(selectedCourse.code).font(.caption).foregroundStyle(.secondary)
                    Picker("Sezione del corso", selection: $librarySection) {
                        Text("Lezioni").tag(LibrarySection.lessons)
                        Text("Cronologia appunti").tag(LibrarySection.history)
                        Text("Profilo del corso").tag(LibrarySection.profile)
                    }.pickerStyle(.segmented).labelsHidden().fixedSize()
                }.padding(20).frame(maxWidth: .infinity, alignment: .leading)
                Divider()
            }
            if librarySection == .profile, let selectedCourse {
                WorkspaceCourseProfileView(model: model, setup: setup, code: selectedCourse.code).id(selectedCourse.code)
            } else if librarySection == .history, let selectedCourse {
                NotesHistoryView(history: state.notesHistory, notes: state.notes, capture: model, course: selectedCourse.code)
            } else {
                libraryLessons
            }
        }
    }
    private var libraryLessons: some View {
        VStack(spacing: 0) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) { libraryFilters; Spacer(minLength: 0); libraryActions }
                VStack(alignment: .leading, spacing: 10) {
                    libraryFilters
                    libraryActions
                }
            }.padding(20).frame(maxWidth: .infinity, alignment: .leading)
            Divider()
            GeometryReader { container in
                if container.size.width >= 740 {
                HSplitView {
                    lessonList.frame(minWidth: 280, idealWidth: 310, maxWidth: 370, maxHeight: .infinity, alignment: .topLeading)
                    if let lesson = selectedLessonID.flatMap({ model.lesson(withID: $0) }) {
                        WorkspaceLessonDetail(model: model, notes: state.notes, writer: setup.notesModelSelection.summary, lesson: lesson, courseName: courseName(lesson.courseCode)).frame(minWidth: 410, maxHeight: .infinity, alignment: .topLeading)
                    } else { ContentUnavailableView("Tutto parte da una lezione", systemImage: "waveform", description: Text("Scegli una lezione per ascoltare l’audio e leggere la trascrizione.")).frame(minWidth: 410, maxWidth: .infinity, maxHeight: .infinity) }
                }.frame(width: container.size.width, height: container.size.height)
                } else {
                VStack(spacing: 0) {
                    if let lesson = selectedLessonID.flatMap({ model.lesson(withID: $0) }) {
                        HStack {
                            Button { selectedLessonID = nil } label: { Label("Raccolta", systemImage: "chevron.left") }
                                .buttonStyle(.plain).foregroundStyle(.tint).keyboardShortcut("[", modifiers: .command)
                            Spacer()
                        }.padding(.horizontal, 20).padding(.vertical, 12)
                        Divider()
                        WorkspaceLessonDetail(model: model, notes: state.notes, writer: setup.notesModelSelection.summary, lesson: lesson, courseName: courseName(lesson.courseCode))
                    } else {
                        List(collection) { lesson in
                            Button { selectedLessonID = lesson.id } label: {
                                WorkspaceLessonRow(lesson: lesson, subtitle: courseName(lesson.courseCode), snapshot: model.snapshot)
                            }.buttonStyle(.plain)
                        }.listStyle(.plain).overlay { if collection.isEmpty { emptyCollection } }
                    }
                }

                }
            }
        }
    }
    private var libraryFilters: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
                TextField("Cerca una lezione o un corso", text: $query).textFieldStyle(.plain)
            }.frame(minWidth: 160)
            Toggle("Solo da sistemare", isOn: $attentionOnly).fixedSize()
            Picker("Corso", selection: Binding(get: { course }, set: { selectCourse($0) })) {
                Text("Tutti i corsi").tag("all"); Text("Da associare").tag("none")
                ForEach(model.snapshot?.courses ?? []) { Text($0.name).tag($0.code) }
            }.labelsHidden().frame(width: 155, alignment: .leading)
        }
    }
    private var libraryActions: some View {
        HStack(spacing: 10) {
            let code = selectedCourse?.code
            if let code { Button("Genera appunti…", systemImage: "doc.text") { sheet = .notes(code) }.disabled(model.isPreview) }
            Button(code == nil ? "Elenco corsi…" : "Organizza lezioni…") { sheet = .courses(code) }
            Button(libraryRefreshing ? "Aggiornamento…" : "Aggiorna", systemImage: "arrow.clockwise") {
                libraryRefreshing = true
                Task {
                    defer { libraryRefreshing = false }
                    await model.refresh(includeLibrary: true)
                }
            }.disabled(model.busy || model.queueBusy || libraryRefreshing)
            Menu("Altre azioni", systemImage: "ellipsis.circle") {
                Button("Aggiungi lezione…") { sheet = .createLesson }
                Button("Verifica i file di tutti i corsi…") { Task { await model.queueAction("verify-library") } }
                    .disabled(model.queueBusy || model.busy || model.isPreview)
            }.fixedSize()
        }.fixedSize()
    }
    private func selectCourse(_ code: String) {
        if course != code { librarySection = .lessons }
        course = code
    }
    private var lessonList: some View {
        List(selection: $selectedLessonID) {
            ForEach(collection) { lesson in
                WorkspaceLessonRow(lesson: lesson, subtitle: courseName(lesson.courseCode), snapshot: model.snapshot).tag(lesson.id)
            }
        }.listStyle(.plain).overlay { if collection.isEmpty { emptyCollection } }
    }
    private var emptyCollection: some View { ContentUnavailableView("Nessun risultato", systemImage: "magnifyingglass", description: Text("Cambia i filtri o importa un audio dal menu Aggiungi.")) }
    private func courseName(_ code: String?) -> String { model.snapshot?.courses.first { $0.code == code }?.name ?? "Senza corso" }
    private func importAudio() { importEventID = nil; showImporter = true }
    private func refresh(recover: Bool) async {
        await model.refresh(silent: model.snapshot != nil, includeLibrary: true)
        if recover { await model.restoreRecorderIfNeeded(retry: true) }
    }
}

struct WorkspaceLessonRow: View {
    @Environment(\.timeZone) private var displayTimeZone
    let lesson: WorkspaceLesson
    let subtitle: String
    let snapshot: CaptureSnapshot?
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: lesson.inCourseWord ? "doc.text" : lesson.hasContent ? "waveform" : "calendar").foregroundStyle(.secondary).frame(width: 20).padding(.top, 2)
            VStack(alignment: .leading, spacing: 6) {
                Text(lesson.name).font(.body.weight(.medium)).lineLimit(2)
                Text(subtitle).font(.callout).foregroundStyle(.secondary).lineLimit(1)
                HStack(spacing: 8) {
                    if let held = lesson.heldOn { Text(CaptureDates.label(CaptureDates.write(held), zone: displayTimeZone.identifier)).lineLimit(1) }
                    if lesson.hasContent || lesson.inCourseWord { Text((lesson.heldOn == nil ? "" : "· ") + lesson.progressLabel).lineLimit(1) }
                }.font(.caption).foregroundStyle(.secondary)
                if let event = lesson.event, !lesson.hasContent, !lesson.inCourseWord { Text(snapshot?.eventStatusLabel(event) ?? event.statusLabel).font(.caption).foregroundStyle(lesson.needsAttention ? Color.orange : Color.secondary) }
            }
            Spacer(minLength: 0)
        }.padding(.vertical, 12).contentShape(Rectangle()).accessibilityElement(children: .combine)
    }
}

struct WorkspaceRecordingBar: View {
    @ObservedObject var model: CaptureModel
    var body: some View {
        HStack(spacing: 12) {
            Circle().fill(model.snapshot?.isRecording == true ? Color.red : Color.orange).frame(width: 8, height: 8)
            Text(model.snapshot?.isRecording == true ? "Registrazione in corso" : "Salvataggio audio").font(.callout.weight(.medium))
            if let session = model.snapshot?.runtime.currentSession {
                Text(session.event.courseLabel).font(.callout).foregroundStyle(.secondary)
                if let start = CaptureDates.read(session.actualStart) {
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        Text(Duration.seconds(max(0, context.date.timeIntervalSince(start))).formatted(.time(pattern: .hourMinuteSecond))).monospacedDigit().font(.callout)
                    }
                }
            }
            Spacer()
            if model.snapshot?.isRecording == true { Button("Stop e salva") { Task { await model.stopNow() } }.disabled(model.stopping || model.isPreview) }
        }.padding(.horizontal, 24).padding(.vertical, 12).background(WorkspaceStyle.subtle)
    }
}
