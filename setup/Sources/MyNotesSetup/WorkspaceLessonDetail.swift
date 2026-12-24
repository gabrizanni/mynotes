import AppKit
import SwiftUI
import AVFoundation
import Combine
import UniformTypeIdentifiers

private enum LessonSheet: Identifiable {
    case metadata, notes, transcript(String), linkAudio, linkText, manage, rename(CaptureRecording), renameTranscript(CaptureTranscript), associate(CaptureRecording), eventAssociation(CaptureEvent), edit(CaptureEvent), files([URL])
    var id: String { switch self { case .metadata: return "metadata"; case .notes: return "notes"; case .transcript(let path): return "read:" + path; case .linkAudio: return "linkAudio"; case .linkText: return "linkText"; case .manage: return "manage"; case .rename(let x): return "rename:" + x.id; case .renameTranscript(let x): return "transcript:" + x.id; case .associate(let x): return "associate:" + x.id; case .eventAssociation(let x): return "event-association:" + x.id; case .edit(let x): return "edit:" + x.id; case .files: return "files" } }
}

struct WorkspaceLessonDetail: View {
    @Environment(\.timeZone) private var displayTimeZone
    @ObservedObject var model: CaptureModel
    @ObservedObject var notes: NotesModel
    let writer: String
    let fallback: WorkspaceLesson
    let courseName: String
    @CaptureViewState<LessonSheet?> private var sheet: LessonSheet?
    @CaptureViewState<Bool> private var showImporter = false
    @CaptureViewState<CaptureRecording?> private var trashCandidate: CaptureRecording?
    @CaptureViewState<String?> private var trashTranscript: String?
    @CaptureViewState<Bool> private var showAlternatives = false
    @CaptureViewState<String> private var transcript = ""
    init(model: CaptureModel, notes: NotesModel, writer: String, lesson: WorkspaceLesson, courseName: String) { self.model = model; self.notes = notes; self.writer = writer; self.fallback = lesson; self.courseName = courseName }
    private var lesson: WorkspaceLesson {
        model.lesson(withID: fallback.id) ?? fallback
    }
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(lesson.title).font(.title2.weight(.semibold))
                        if let number = lesson.registry?.number, lesson.name != lesson.title { Text("Lezione \(number)").font(.headline) }
                        if lesson.registry != nil { Button("Modifica lezione…") { sheet = .metadata } }
                        Text(courseName).foregroundStyle(.secondary)
                        if let held = lesson.heldOn { Text(CaptureDates.label(CaptureDates.write(held), zone: displayTimeZone.identifier)).font(.callout).foregroundStyle(.secondary) }
                        if let sourceZone = lesson.event?.timezone, let original = WorkspaceCalendar(timezone: displayTimeZone.identifier).originalTimeLabel(lesson.date, timezone: sourceZone) {
                            Text("Orario originale · " + original).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    Menu {
                        Button("Importa audio…", systemImage: "square.and.arrow.down") { showImporter = true }
                        Button("Collega registrazione esistente…") { sheet = .linkAudio }
                        Button("Collega TXT esistente…") { sheet = .linkText }
                        Button("Gestisci e rimuovi lezione…") { sheet = .manage }
                        Button(lesson.registry?.cancelled == true ? "Ripristina lezione annullata" : "Segna lezione annullata") { Task {
                            await model.queueAction("lesson-edit", payload: ["id": lesson.id, "action": lesson.registry?.cancelled == true ? "uncancelled" : "cancelled"])
                        } }
                        if let event = lesson.event, let snapshot = model.snapshot {
                            if event.recordingID != nil { Button("Associa a corso e numero…") { sheet = .eventAssociation(event) }.disabled(!snapshot.editable(event)) }
                            if event.localChanges { Button("Ripristina dal calendario") { Task { await model.perform("reset-lesson", arguments: ["--event", event.id]) } } }
                        }
                    } label: { Label("Altre azioni sulla lezione", systemImage: "ellipsis").labelStyle(.iconOnly) }.menuStyle(.borderlessButton).fixedSize().accessibilityLabel("Altre azioni sulla lezione")
                }
                if lesson.numberConflict {
                    Label("Il titolo e il numero associato non coincidono. Verifica l’associazione prima di proseguire.", systemImage: "exclamationmark.circle")
                        .font(.callout).foregroundStyle(.orange)
                }
                if let event = lesson.event, !lesson.hasContent, !lesson.inCourseWord, let snapshot = model.snapshot {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(snapshot.eventStatusLabel(event), systemImage: "calendar").font(.callout.weight(.medium))
                        Text(snapshot.eventStatusExplanation(event)).font(.callout).foregroundStyle(.secondary)
                    }
                }
                if lesson.inCourseWord { notesSection }
                audioSection
                if lesson.registry?.revisionRequired == true {
                    Label("Scegli il TXT corretto qui sotto e conferma i collegamenti per proseguire con il numero attuale.", systemImage: "exclamationmark.circle").font(.callout).foregroundStyle(.orange)
                    if lesson.transcripts.isEmpty, let audio = lesson.selectedAudio {
                        Button("Conferma registrazione per il numero attuale") { Task {
                            await model.queueAction("lesson-edit", payload: ["id": lesson.id, "action": "review-sources", "recording": audio.id])
                        } }
                    }
                }
                ForEach(lesson.transcripts) { item in
                    HStack {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(item.title).font(.callout.weight(.medium))
                            Text(item.recordingID.flatMap { identifier in lesson.audio.first { $0.id == identifier }?.originalName } ?? (item.recordingID == nil ? "TXT indipendente" : "Da registrazione collegata")).font(.caption).foregroundStyle(.secondary)
                            if lesson.registry?.preferredTranscript == item.id { Text("Usata per gli appunti").font(.caption).foregroundStyle(.tint) }
                        }
                        Spacer()
                        Menu("Azioni") {
                            Button("Apri TXT") { model.openFile(item.path) }
                            Button("Usa per gli appunti") { Task {
                                await model.queueAction("lesson-edit", payload: ["id": lesson.id, "action": "prefer-transcript", "transcript": item.id])
                            } }
                            if lesson.registry?.revisionRequired == true {
                                Button("Verifica collegamenti con questo TXT") { Task {
                                    await model.queueAction("lesson-edit", payload: ["id": lesson.id, "action": "review-sources", "transcript": item.id])
                                } }
                            }
                            Button("Rinomina…") { sheet = .renameTranscript(item) }
                            Button("Mostra nel Finder") { model.revealFile(item.path) }
                            Button("Sposta nel Cestino…", role: .destructive) { trashTranscript = item.path }
                        }.fixedSize()
                    }.padding(.vertical, 8)
                }
                if let audio = lesson.selectedAudio {
                    let action = audio.actions?.first { ["enqueue", "retry", "restart", "recover"].contains($0) || $0 == "finish" && audio.archiveStatus == "PENDING" }
                    if let action {
                        HStack {
                            Text(lesson.transcriptionLabel).font(.callout).foregroundStyle(.secondary)
                            Spacer()
                            Button(action == "enqueue" ? "Trascrivi" : action == "finish" ? "Completa salvataggio" : "Riprova trascrizione") { Task { await model.recordingAction(action, item: audio) } }
                                .buttonStyle(.borderedProminent).disabled(model.queueBusy || model.busy || model.isPreview)
                        }
                    }
                    if !audio.detailMessages.isEmpty {
                        DisclosureGroup("Dettagli dell’audio") {
                            ForEach(audio.detailMessages, id: \.self) { Text($0).font(.callout).foregroundStyle(.secondary).textSelection(.enabled) }
                        }.font(.callout)
                    }
                    if ["QUEUED", "RUNNING", "CANCELLING"].contains(audio.transcriptionState) {
                        Label(lesson.transcriptionLabel + " · segui l’avanzamento in Attività", systemImage: "waveform.path").font(.callout).foregroundStyle(.secondary)
                    }
                }
                if !lesson.inCourseWord { notesSection }
                if let path = lesson.transcriptPath {
                    Divider()
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            Text("Trascrizione").font(.headline)
                            Spacer()
                            Button("Leggi e cerca…", systemImage: "text.magnifyingglass") { sheet = .transcript(path) }.controlSize(.small)
                            Menu {
                                Button("Apri completa") { model.openFile(path) }
                                Button("Mostra nel Finder") { model.revealFile(path) }
                                if let item = lesson.transcripts.first(where: { $0.path == path }) {
                                    Button("Rinomina trascrizione…") { sheet = .renameTranscript(item) }
                                    if lesson.registry != nil { Button("Sposta trascrizione nel Cestino…", role: .destructive) { trashTranscript = item.path } }
                                }
                            } label: { Label("Azioni trascrizione", systemImage: "ellipsis").labelStyle(.iconOnly) }.menuStyle(.borderlessButton).fixedSize().accessibilityLabel("Azioni trascrizione")
                        }
                        if let identifier = lesson.transcriptAudioID, let original = lesson.audio.first(where: { $0.id == identifier }) {
                            Text("Da: " + (original.originalName ?? URL(fileURLWithPath: original.path).lastPathComponent)).font(.caption).foregroundStyle(.secondary)
                            if let selected = lesson.selectedAudio, selected.id != identifier {
                                Label("Questa trascrizione appartiene all’audio precedente. La nuova sorgente non è ancora trascritta.", systemImage: "info.circle").font(.callout).foregroundStyle(.orange)
                            }
                        }
                        Text(transcript.isEmpty ? "Caricamento della trascrizione…" : transcript).font(.body).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .task(id: path) {
                        transcript = ""
                        let value = await Task.detached { () -> String in
                            guard let handle = FileHandle(forReadingAtPath: path) else { return "Il file non è disponibile. Usa Apri completa dal menu per verificarlo." }
                            defer { try? handle.close() }
                            let data = (try? handle.read(upToCount: 80_000)) ?? Data()
                            return String(decoding: data, as: UTF8.self)
                        }.value
                        if !Task.isCancelled { transcript = value.isEmpty ? "La trascrizione è vuota." : value }
                    }
                }
                let older = lesson.transcripts.filter { $0.path != lesson.transcriptPath }
                if !older.isEmpty {
                    DisclosureGroup("Altre trascrizioni (\(older.count))") {
                        ForEach(older) { item in
                            Button(item.title) { model.openFile(item.path) }.buttonStyle(.plain).foregroundStyle(.tint)
                                .contextMenu {
                                    Button("Rinomina…") { sheet = .renameTranscript(item) }
                                    Button("Mostra nel Finder") { model.revealFile(item.path) }
                                }.padding(.vertical, 6)
                        }
                    }
                }
                if let error = model.error { Text(error).font(.callout).foregroundStyle(.red).textSelection(.enabled) }
            }.padding(28).frame(maxWidth: .infinity, alignment: .leading)
        }.background(WorkspaceStyle.background)
        .fileImporter(isPresented: $showImporter, allowedContentTypes: [.audio], allowsMultipleSelection: true) { result in
            switch result { case .success(let urls): sheet = .files(urls); case .failure(let error): model.error = error.localizedDescription }
        }
        .dropDestination(for: URL.self) { urls, _ in guard !urls.isEmpty else { return false }; sheet = .files(urls); return true }
        .sheet(item: $sheet) { kind in
            switch kind {
            case .notes: NotesGenerateView(notes: notes, capture: model, writer: writer, course: lesson.courseCode, preselected: [lesson.id])
            case .transcript(let path):
                TranscriptReaderView(capture: model, title: lesson.name, path: path,
                                     audio: path == lesson.transcriptPath ? lesson.audio.first { $0.id == lesson.transcriptAudioID && $0.audioAvailable != false } : nil)
            case .metadata: LessonMetadataEditor(model: model, lessonID: lesson.id)
            case .linkAudio: LessonLinkEditor(model: model, lessonID: lesson.id, transcriptMode: false)
            case .linkText: LessonLinkEditor(model: model, lessonID: lesson.id, transcriptMode: true)
            case .renameTranscript(let transcript): WorkspaceTranscriptRenameView(model: model, transcript: transcript)
            case .manage: LibraryLessonEditor(model: model, lessonID: lesson.id)
            case .rename(let audio): WorkspaceAudioEditView(model: model, audio: audio, association: false)
            case .associate(let audio): WorkspaceAudioEditView(model: model, audio: audio, association: true)
            case .eventAssociation(let event): WorkspaceEventAssociationView(model: model, event: event)
            case .edit(let event): if let snapshot = model.snapshot { CaptureLessonForm(model: model, snapshot: snapshot, event: event, immediate: false) }
            case .files(let urls): WorkspaceAudioImportView(model: model, urls: urls, initialEventID: lesson.event?.id, initialCourse: lesson.courseCode, initialLectureID: lesson.registry.flatMap { row in row.course.flatMap { code in row.number.map { String(format: "%@-L%02d", code, $0) } } } ?? lesson.selectedAudio?.lectureID)
            }
        }
        .confirmationDialog("Spostare la trascrizione nel Cestino?", isPresented: Binding(get: { trashTranscript != nil }, set: { if !$0 { trashTranscript = nil } }), presenting: trashTranscript) { path in
            Button("Sposta nel Cestino", role: .destructive) { Task { await model.trashLessonFile(lesson.id, path: path) }; trashTranscript = nil }
        } message: { _ in Text("Verrà spostata solo questa trascrizione. Audio e altri file restano conservati.") }
        .confirmationDialog("Spostare l’audio nel Cestino?", isPresented: Binding(get: { trashCandidate != nil }, set: { if !$0 { trashCandidate = nil } }), presenting: trashCandidate) { audio in
            Button("Sposta nel Cestino", role: .destructive) { Task { await model.trashAudio(audio) }; trashCandidate = nil }
            Button("Annulla", role: .cancel) { trashCandidate = nil }
        } message: { audio in Text("Verrà spostato solo \(audio.originalName ?? audio.title). La trascrizione e gli altri audio restano conservati.") }
    }
    /// Notes need a transcript, a course and a number; without them the section says what is missing.
    /// Once they are in the course Word, the section moves to the top: opening it comes first, writing them again is a side road.
    @ViewBuilder private var notesSection: some View {
        let choice = lesson.courseCode.flatMap { NotesLessonChoice.all([lesson], course: $0).first }
        if lesson.inCourseWord || choice != nil {
            let ready = choice?.lecture != nil && choice?.transcriptPath != nil
            Divider()
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text("Appunti").font(.headline).accessibilityAddTraits(.isHeader)
                    Spacer()
                    if let run = notes.run, let lecture = choice?.lecture, run.lectures.contains(lecture) {
                        ProgressView().controlSize(.small).accessibilityHidden(true)
                        Button("Mostra avanzamento") { sheet = .notes }
                    } else if !lesson.inCourseWord {
                        Button("Genera appunti…", systemImage: "doc.text") { sheet = .notes }.disabled(!ready || model.isPreview)
                    } else if ready, lesson.courseWord != nil {
                        Button("Genera da capo…") { sheet = .notes }.controlSize(.small).disabled(model.isPreview)
                    }
                }
                if lesson.inCourseWord { courseWord }
                else {
                    Text(choice?.lecture == nil ? "Assegna un numero alla lezione da «Modifica lezione…» per generare gli appunti."
                         : !ready ? "Prima serve una trascrizione: trascrivi l’audio o collega un TXT."
                         : "Dalla trascrizione e dai materiali del corso al documento Word. Prima di partire vedi le fonti e confermi tu.")
                        .font(.callout).foregroundStyle(.secondary)
                }
            }
        }
    }
    @ViewBuilder private var courseWord: some View {
        if let path = lesson.courseWord {
            let updated = CaptureDates.read(lesson.registry?.notesUpdatedAt).map { ", aggiornati il " + CaptureDates.format($0, zone: displayTimeZone, pattern: "d MMMM yyyy 'alle' HH:mm") }
            Text("Sono nel Word del corso" + (updated ?? "") + ".").font(.callout)
            let file = URL(fileURLWithPath: path)
            Text("\(file.lastPathComponent) · cartella \(file.deletingLastPathComponent().lastPathComponent)").font(.callout).foregroundStyle(.secondary)
                .lineLimit(2).truncationMode(.middle).textSelection(.enabled).help((path as NSString).abbreviatingWithTildeInPath)
            HStack(spacing: 10) {
                Button("Apri Word") { model.openFile(path) }.buttonStyle(.borderedProminent)
                Button("Mostra nel Finder") { model.revealFile(path) }
            }.padding(.top, 4)
        } else {
            Label("Il Word del corso non è al suo posto.", systemImage: "exclamationmark.circle").font(.callout.weight(.medium)).foregroundStyle(.orange)
            Text("Gli appunti di questa lezione sono già stati scritti lì. Se hai spostato o rinominato il file, rimettilo dov’era. Se l’hai cancellato, cercalo nel Cestino oppure ripristina una versione da «Cronologia appunti», nella pagina del corso.")
                .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }
    @ViewBuilder private var audioSection: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack { Text("Audio").font(.headline); Spacer(); if !lesson.audio.isEmpty { Text("\(lesson.audio.count) \(lesson.audio.count == 1 ? "sorgente" : "sorgenti")").font(.caption).foregroundStyle(.secondary) } }
            if lesson.audio.isEmpty, lesson.inCourseWord {
                Text("Gli appunti ci sono già: l’audio non serve. Se hai la registrazione, puoi aggiungerla per riascoltarla.").font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Button("Importa audio…", systemImage: "square.and.arrow.down") { showImporter = true }.controlSize(.small)
            } else if lesson.audio.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Hai registrato la lezione con un altro dispositivo?").font(.callout).foregroundStyle(.secondary)
                    Button("Importa audio…", systemImage: "square.and.arrow.down") { showImporter = true }.buttonStyle(.borderedProminent)
                    Text("Puoi anche trascinare qui un file. L’originale viene conservato.").font(.caption).foregroundStyle(.secondary)
                }.padding(20).frame(maxWidth: .infinity, alignment: .leading).background(WorkspaceStyle.subtle, in: RoundedRectangle(cornerRadius: 10))
            } else {
                if let audio = lesson.selectedAudio {
                    audioRow(audio, selected: true)
                    if audio.audioAvailable != false { WorkspaceAudioPlayer(url: URL(fileURLWithPath: audio.path), duration: audio.duration ?? 0).id(audio.id) }
                } else {
                    Label(lesson.needsChoice ? "Scegli quale registrazione usare per questa lezione." : "Gli audio di questa lezione sono esclusi. Puoi ripristinarli qui sotto.", systemImage: "info.circle").font(.callout).foregroundStyle(.secondary)
                }
                let alternatives = lesson.audio.filter { $0.id != lesson.selectedAudio?.id }
                if !alternatives.isEmpty {
                    if lesson.selectedAudio == nil {
                        ForEach(alternatives) { audio in audioRow(audio, selected: false) }
                    } else {
                        DisclosureGroup("Audio alternativi (\(alternatives.count))", isExpanded: $showAlternatives) {
                            VStack(spacing: 16) { ForEach(alternatives) { audio in audioRow(audio, selected: false) } }.padding(.top, 12)
                        }.font(.callout)
                    }
                }
            }
        }
    }
    private func audioSubtitle(_ audio: CaptureRecording, selected: Bool) -> String {
        let duration: String
        if let seconds = audio.duration { duration = Duration.seconds(seconds).formatted(.time(pattern: .minuteSecond)) }
        else { duration = "Durata non disponibile" }
        let role = selected ? "In uso" : (audio.sourceExcluded == true ? "Escluso" : "Alternativo")
        let date = audio.recordedAt.map { CaptureDates.label($0, zone: displayTimeZone.identifier) } ?? "Data di registrazione sconosciuta"
        return [audio.origin ?? "Audio", duration, role, date].joined(separator: " · ")
    }
    private func audioMenu(_ audio: CaptureRecording) -> some View {
        Menu {
            Button("Ascolta con QuickTime") { model.openAudio(audio.path) }.disabled(audio.audioAvailable == false)
            Button("Mostra nel Finder") { model.revealFile(audio.path) }
            if audio.actions?.contains("finish") == true {
                Button(audio.archiveStatus == "PENDING" ? "Completa salvataggio" : "Ricrea copia TXT") { Task { await model.recordingAction("finish", item: audio) } }
            }
            Button("Rinomina…") { sheet = .rename(audio) }
            Button("Associa a corso e lezione…") { sheet = .associate(audio) }
            Button("Scollega dalla lezione") { Task {
                await model.queueAction("lesson-edit", payload: ["action": "move-audio", "recording": audio.id])
            } }
            if audio.actions?.contains("download") == true { Button("Scarica audio sul Mac") { Task { await model.recordingAction("download", item: audio) } } }
            Divider()
            Button(audio.sourceExcluded == true ? "Ripristina audio" : "Escludi dalla trascrizione") { Task { await model.queueAction(audio.sourceExcluded == true ? "restore-audio" : "exclude-audio", arguments: ["--recording", audio.id]) } }
            Button("Sposta nel Cestino…", role: .destructive) { trashCandidate = audio }
        } label: { Label("Azioni audio " + audio.title, systemImage: "ellipsis").labelStyle(.iconOnly) }.menuStyle(.borderlessButton).fixedSize().accessibilityLabel("Azioni audio " + audio.title)
    }
    private func audioRow(_ audio: CaptureRecording, selected: Bool) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                Image(systemName: selected ? "checkmark.circle.fill" : "waveform").foregroundStyle(selected ? Color.accentColor : Color.secondary)
                VStack(alignment: .leading, spacing: 5) {
                    Text(audio.originalName ?? URL(fileURLWithPath: audio.path).lastPathComponent).font(.callout.weight(.medium)).textSelection(.enabled)
                    Text(audioSubtitle(audio, selected: selected)).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                audioMenu(audio)
            }
            if !selected {
                HStack {
                    Button("Ascolta") { model.openAudio(audio.path) }.disabled(audio.audioAvailable == false)
                    Button("Usa per trascrivere") { Task { await model.queueAction("prefer-audio", arguments: ["--recording", audio.id]) } }.disabled(audio.audioAvailable == false)
                }.controlSize(.small)
            }
        }.padding(16).frame(maxWidth: .infinity, alignment: .leading).background(WorkspaceStyle.subtle, in: RoundedRectangle(cornerRadius: 10))
            .disabled(model.busy || model.queueBusy || model.isPreview)
    }
}

// Opening a lesson does not touch the audio file. Prepare only on Play, away
// from the main actor; a slow disk/cloud file cannot freeze navigation.
private final class PreparedAudio: @unchecked Sendable {
    let player: AVAudioPlayer
    init(url: URL) throws {
        player = try AVAudioPlayer(contentsOf: url)
        guard player.prepareToPlay() else { throw NSError(domain: "Audio", code: 1) }
    }
}
@MainActor private final class AudioPlayback: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published var playing = false
    @Published var loading = false
    @Published var position = 0.0
    @Published var failure: String?
    private let url: URL
    private let knownDuration: Double
    private var player: AVAudioPlayer?
    private var loadTask: Task<Void, Never>?
    private var generation = 0
    var duration: Double { player?.duration ?? knownDuration }
    init(url: URL, duration: Double) { self.url = url; self.knownDuration = duration; super.init() }
    func toggle() {
        if let player {
            if player.isPlaying { player.pause(); playing = false }
            else { if position >= duration { player.currentTime = 0 }; playing = play() }
            return
        }
        guard !loading else { return }
        loading = true; generation += 1
        let expected = generation, location = url
        loadTask = Task {
            do {
                let prepared = try await Task.detached(priority: .userInitiated) { try PreparedAudio(url: location) }.value
                guard !Task.isCancelled, generation == expected else { return }
                player = prepared.player; player?.delegate = self
                player?.currentTime = position; loading = false
                playing = play()
                if !playing { failure = "Impossibile riprodurre l’audio. Aprilo con QuickTime dal menu." }
            } catch {
                guard !Task.isCancelled, generation == expected else { return }
                loading = false; failure = "Anteprima non disponibile. Apri l’audio con QuickTime dal menu."
            }
        }
    }
    // The lesson page and the transcript reader each have a player: only one is heard.
    private static weak var audible: AudioPlayback?
    private func play() -> Bool {
        if Self.audible !== self { Self.audible?.stop() }
        Self.audible = self
        return player?.play() ?? false
    }
    func play(from value: Double) {
        // Some recordings have no known length until they are loaded.
        seek(duration > 0 ? min(value, max(0, duration - 0.1)) : value)
        if !playing { toggle() }
    }
    func seek(_ value: Double) { player?.currentTime = value; position = value }
    func tick() { position = player?.currentTime ?? 0; playing = player?.isPlaying == true }
    func stop() {
        generation += 1; loadTask?.cancel(); loadTask = nil; loading = false
        player?.pause(); playing = false
    }
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.playing = false; self.position = self.duration }
    }
}

/// A request to play from a moment; asking twice for the same moment is two requests.
struct AudioSeek: Equatable { let id = UUID(); let seconds: Double }

struct WorkspaceAudioPlayer: View {
    @StateObject private var playback: AudioPlayback
    private let seek: AudioSeek?
    private let timer = Timer.publish(every: 0.3, on: .main, in: .common).autoconnect()
    init(url: URL, duration: Double, seek: AudioSeek? = nil) { self.seek = seek; _playback = StateObject(wrappedValue: AudioPlayback(url: url, duration: duration)) }
    var body: some View {
        if let failure = playback.failure { Text(failure).font(.caption).foregroundStyle(.secondary) }
        else {
            HStack(spacing: 12) {
                Button { playback.toggle() } label: {
                    if playback.loading { ProgressView().controlSize(.small).frame(width: 28, height: 28) }
                    else { Image(systemName: playback.playing ? "pause.fill" : "play.fill").frame(width: 28, height: 28) }
                }.buttonStyle(.plain).disabled(playback.loading).accessibilityLabel(playback.loading ? "Caricamento audio" : playback.playing ? "Pausa audio" : "Ascolta audio")
                Text(Duration.seconds(playback.position).formatted(.time(pattern: .minuteSecond))).font(.caption.monospacedDigit())
                Slider(value: Binding(get: { playback.position }, set: { playback.seek($0) }), in: 0...max(1, playback.duration)).accessibilityLabel("Posizione audio")
                Text(Duration.seconds(playback.duration).formatted(.time(pattern: .minuteSecond))).font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }.onReceive(timer) { _ in if playback.playing { playback.tick() } }.onDisappear { playback.stop() }
                .onChange(of: seek) { _, value in if let value { playback.play(from: value.seconds) } }
        }
    }
}

private struct WorkspaceAudioEditView: View {
    @ObservedObject var model: CaptureModel
    let audio: CaptureRecording
    let association: Bool
    @Environment(\.dismiss) private var dismiss
    @CaptureViewState<String> private var title = ""
    @CaptureViewState<String> private var course = ""
    @CaptureViewState<Bool> private var hasNumber = false
    @CaptureViewState<Int> private var number = 1
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text(association ? "Associa audio" : "Rinomina audio").font(.title2.weight(.semibold))
            Form {
                if association {
                    Picker("Corso", selection: $course) { Text("Scegli un corso").tag(""); ForEach(model.snapshot?.courses ?? []) { Text($0.name).tag($0.code) } }
                    Toggle("Associa a una lezione", isOn: $hasNumber)
                    if hasNumber { Stepper("Lezione \(number)", value: $number, in: 1...999) }
                } else { TextField("Titolo", text: $title) }
            }
            if let error = model.error { Text(error).font(.callout).foregroundStyle(.red) }
            HStack {
                Button("Annulla") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                Button("Salva") { Task {
                    if association {
                        var payload: [String: Any] = ["course": course]
                        if hasNumber { payload["lesson"] = number }
                        await model.queueAction("associate-audio", arguments: ["--recording", audio.id], payload: payload)
                    } else { await model.queueAction("rename", arguments: ["--recording", audio.id, "--title", title]) }
                    if model.error == nil { dismiss() }
                } }.buttonStyle(.borderedProminent).disabled(model.queueBusy || (association ? course.isEmpty : title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
            }
        }.padding(28).frame(width: 460).onAppear {
            title = audio.title; course = audio.courseCode ?? ""; hasNumber = audio.lectureID != nil
            number = audio.lectureID?.components(separatedBy: "-L").last.flatMap(Int.init) ?? 1
        }
    }
}

private struct WorkspaceTranscriptRenameView: View {
    @ObservedObject var model: CaptureModel
    let transcript: CaptureTranscript
    @Environment(\.dismiss) private var dismiss
    @CaptureViewState<String> private var name = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("Rinomina trascrizione").font(.title2.weight(.semibold))
            TextField("Nome del file TXT", text: $name).textFieldStyle(.roundedBorder)
            if let error = model.error { Text(error).font(.callout).foregroundStyle(.red) }
            HStack {
                Button("Annulla") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                Button("Salva") { Task {
                    await model.queueAction("rename-transcript", arguments: ["--transcript", transcript.id, "--name", name])
                    if model.error == nil { dismiss() }
                } }.buttonStyle(.borderedProminent).disabled(name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.queueBusy || model.isPreview)
            }
        }.padding(28).frame(width: 460).onAppear { name = transcript.title }
    }
}

private struct WorkspaceEventAssociationView: View {
    @ObservedObject var model: CaptureModel
    let event: CaptureEvent
    @Environment(\.dismiss) private var dismiss
    @CaptureViewState<String> private var course = ""
    @CaptureViewState<Int> private var number = 1
    @CaptureViewState<Bool> private var hasNumber = true
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("Associa lezione").font(.title2.weight(.semibold))
            Text(event.title).foregroundStyle(.secondary)
            Form {
                Picker("Corso", selection: $course) { Text("Scegli un corso").tag(""); ForEach(model.snapshot?.courses ?? []) { Text($0.name).tag($0.code) } }
                Toggle("Indica il numero della lezione", isOn: $hasNumber)
                if hasNumber { Stepper("Lezione \(number)", value: $number, in: 1...999) }
            }
            if let error = model.error { Text(error).font(.callout).foregroundStyle(.red) }
            HStack {
                Button("Annulla") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                Button("Salva associazione") { Task {
                    let assignment: [String: Any] = ["eventID": event.id, "courseCode": course, "lessonNumber": hasNumber ? number as Any : NSNull()]
                    if await model.perform("assign", payload: ["assignments": [assignment]]) { dismiss() }
                } }.buttonStyle(.borderedProminent).disabled(course.isEmpty || model.busy || model.isPreview)
            }
        }.padding(28).frame(width: 460).onAppear { course = event.courseCode ?? ""; number = event.lessonNumber ?? 1; hasNumber = event.lessonNumber != nil }
    }
}
