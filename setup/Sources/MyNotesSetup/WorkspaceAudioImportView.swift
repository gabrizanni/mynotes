import SwiftUI
import Foundation

private struct AudioDestination {
    var target = ""
    var course = ""
    var number = ""
    var confirmDate = false
    var recordedAt = Date()
    var moveDuplicate = false
}

struct WorkspaceAudioImportView: View {
    @ObservedObject var model: CaptureModel
    let urls: [URL]
    let initialEventID: String?
    var initialCourse: String? = nil
    var initialLectureID: String? = nil
    @Environment(\.dismiss) private var dismiss
    @CaptureViewState private var files: [CaptureAudioInspection] = []
    @CaptureViewState private var destinations: [String: AudioDestination] = [:]
    @CaptureViewState private var inspecting = true
    @CaptureViewState private var importing = false
    @CaptureViewState private var failure: String?
    @CaptureViewState private var scoped: [URL] = []
    private func binding(_ path: String) -> Binding<AudioDestination> {
        Binding(get: { destinations[path] ?? AudioDestination() }, set: { destinations[path] = $0 })
    }
    /// Why the files cannot be imported as described, in one line; nil when they can.
    private var missing: String? {
        for file in files {
            let choice = destinations[file.path] ?? AudioDestination()
            guard choice.target.isEmpty, !choice.number.isEmpty else { continue }
            let subject = files.count == 1 ? "" : "«\(file.name)»: "
            if Int(choice.number).map({ (1...999).contains($0) }) != true { return subject + "il numero della lezione va da 1 a 999." }
            if choice.course.isEmpty { return subject + "hai scritto il numero della lezione, ora scegli anche il corso." }
        }
        return nil
    }
    private func inspect() async {
        inspecting = true; failure = nil; model.error = nil
        do {
            files = try await model.inspectAudio(urls)
            let target = model.libraryLessons.first { lesson in
                initialEventID.map { lesson.eventIDs.contains($0) } == true
                    || initialLectureID.map { raw in lesson.course == initialCourse && lesson.number == Int(raw.components(separatedBy: "-L").last ?? "") } == true
            }
            for file in files { destinations[file.path] = AudioDestination(target: target?.id ?? "", course: initialCourse ?? target?.course ?? "", number: "") }
        } catch { failure = error.localizedDescription }
        inspecting = false
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Text("Importa audio").font(.title2.weight(.semibold))
            Text("Scegli la destinazione di ogni file. Gli originali esterni restano conservati.").font(.callout).foregroundStyle(.secondary)
            // The sheet keeps the size it opens with: leave room for the first file while it is being read.
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if inspecting {
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            ProgressView().controlSize(.small).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Verifica dei file…")
                                Text("Se un file è stato appena salvato, MyNotes aspetta che sia completo: può volerci una decina di secondi.").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    if let failure {
                        HStack(alignment: .firstTextBaseline, spacing: 12) {
                            Text(failure).foregroundStyle(.red).font(.callout).textSelection(.enabled)
                            Spacer(minLength: 0)
                            Button("Riprova") { Task { await inspect() } }
                        }
                    }
                    ForEach(files) { file in
                        VStack(alignment: .leading, spacing: 10) {
                            Label(file.name, systemImage: "waveform").font(.headline)
                            Text((file.duration.map { Duration.seconds($0).formatted(.time(pattern: .minuteSecond)) } ?? "Durata non disponibile") + " · " + ByteCountFormatter.string(fromByteCount: file.size, countStyle: .file)).font(.caption).foregroundStyle(.secondary)
                            if file.duplicate == true { Label("Già presente: non verrà creata una copia o modificata l’associazione.", systemImage: "doc.on.doc").font(.caption) }
                            if file.nameCollision == true { Text("Nome già presente: i contenuti diversi saranno conservati separatamente.").font(.caption).foregroundStyle(.secondary) }
                            Picker("Destinazione", selection: binding(file.path).target) {
                                Text("Assegna corso e numero…").tag("")
                                ForEach(model.libraryLessons.filter { !$0.hidden && ($0.course == (destinations[file.path]?.course ?? "") || (destinations[file.path]?.course ?? "").isEmpty) }) { lesson in
                                    Text("\(lesson.course ?? "Da associare") · \(lesson.number.map { "Lezione \($0)" } ?? lesson.title) · \(CaptureDates.label(lesson.date))").tag(lesson.id)
                                }
                            }
                            if (destinations[file.path]?.target ?? "").isEmpty {
                                HStack {
                                    Picker("Corso", selection: binding(file.path).course) {
                                        Text("Da associare").tag("")
                                        ForEach(model.snapshot?.courses ?? []) { Text($0.name).tag($0.code) }
                                    }
                                    TextField("Numero (facoltativo)", text: binding(file.path).number).textFieldStyle(.roundedBorder).frame(width: 180)
                                }
                                Text("Senza un numero confermato l’audio resta da assegnare; non viene aggiunto un numero progressivo.").font(.caption).foregroundStyle(.secondary)
                            } else {
                                Text("Se ci sono più audio, sceglierai quale trascrivere nel dettaglio della lezione.").font(.caption).foregroundStyle(.secondary)
                            }
                            if file.duplicate == true {
                                Toggle("Sposta il file già presente nella destinazione scelta", isOn: binding(file.path).moveDuplicate)
                            } else {
                                Toggle("Confermo la data originale di registrazione", isOn: binding(file.path).confirmDate)
                                if destinations[file.path]?.confirmDate == true {
                                    DatePicker("Registrata il", selection: binding(file.path).recordedAt)
                                } else {
                                    Text(file.recordedAt.map { "Data originale · " + CaptureDates.label($0) } ?? "Data di registrazione sconosciuta").font(.caption).foregroundStyle(.secondary)
                                }
                            }
                        }
                        Divider()
                    }
                }
            }.frame(height: urls.count == 1 ? 270 : 430)
            if let error = model.error { Text(error).foregroundStyle(.red).font(.callout).textSelection(.enabled) }
            if let missing { Label(missing.prefix(1).uppercased() + missing.dropFirst(), systemImage: "info.circle").font(.callout) }
            HStack {
                Button("Annulla") { dismiss() }.keyboardShortcut(.cancelAction).disabled(importing)
                Spacer()
                if importing { ProgressView().controlSize(.small).accessibilityHidden(true); Text("Importo nella raccolta…").font(.callout).foregroundStyle(.secondary) }
                Button("Importa nella raccolta") { Task {
                    let items: [[String: Any]] = files.map { file in
                        let destination = destinations[file.path] ?? AudioDestination()
                        var item: [String: Any] = ["path": file.path]
                        item["move_duplicate"] = destination.moveDuplicate
                        if destination.confirmDate { item["recorded_at"] = CaptureDates.write(destination.recordedAt) }
                        if !destination.target.isEmpty { item["target"] = destination.target }
                        else if !destination.course.isEmpty {
                            item["course"] = destination.course
                            if let number = Int(destination.number) { item["lesson"] = number }
                        }
                        return item
                    }
                    importing = true
                    await model.queueAction("import-audio", payload: ["items": items])
                    importing = false
                    if model.error == nil { dismiss() }
                } }.buttonStyle(.borderedProminent).disabled(inspecting || failure != nil || files.count != urls.count || missing != nil || importing || model.queueBusy || model.isPreview)
            }
        }.padding(28).frame(width: 680)
            .task {
                scoped = urls.filter { $0.startAccessingSecurityScopedResource() }
                await inspect()
            }
            .onDisappear { scoped.forEach { $0.stopAccessingSecurityScopedResource() } }
    }
}
