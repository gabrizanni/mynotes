import SwiftUI

private enum NotesHistoryQuestion {
    case undo, restore(NotesVersion)
}

/// «Cronologia» of a course: earlier versions of its Word, undo and restore.
struct NotesHistoryView: View {
    @ObservedObject var history: NotesHistoryModel
    @ObservedObject var notes: NotesModel
    @ObservedObject var capture: CaptureModel
    let course: String
    @Environment(\.timeZone) private var timeZone
    @CaptureViewState private var question: NotesHistoryQuestion?
    private var blocked: Bool { history.busy || notes.run != nil || notes.phase == .starting || capture.isPreview }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Versioni del Word del corso").font(.headline).accessibilityAddTraits(.isHeader)
                        Text("Prima di ogni modifica MyNotes salva una copia del documento. Da qui puoi tornare indietro.").font(.callout).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                    if history.busy { ProgressView().controlSize(.small).accessibilityLabel("Modifica in corso") }
                    Button("Annulla l’ultimo aggiornamento…", systemImage: "arrow.uturn.backward") { question = .undo }.disabled(blocked || history.versions == nil)
                }
                if notes.run != nil { Label("È in corso un lavoro sugli appunti: attendi che finisca per cambiare versione.", systemImage: "info.circle").font(.callout).foregroundStyle(.secondary) }
                if let notice = history.notice {
                    HStack(spacing: 12) {
                        Label(notice, systemImage: "checkmark.circle").font(.callout)
                        Spacer(minLength: 0)
                        if let word = history.word { Button("Apri Word") { capture.openFile(word) } }
                    }.padding(16).background(WorkspaceStyle.subtle, in: RoundedRectangle(cornerRadius: WorkspaceStyle.radius))
                }
                if let error = history.error ?? capture.error {
                    Label(error, systemImage: "exclamationmark.triangle").font(.callout).foregroundStyle(.red).textSelection(.enabled)
                }
                if let versions = history.versions { list(versions) }
                else if history.error == nil { HStack(spacing: 10) { ProgressView().controlSize(.small); Text("Leggo le versioni salvate…").foregroundStyle(.secondary) } }
                else { Button("Riprova") { reload() } }
            }.padding(28).frame(maxWidth: 860, alignment: .leading).frame(maxWidth: .infinity, alignment: .leading)
        }
        .task(id: course) { history.error = nil; history.notice = nil; await history.load(course) }
        .onChange(of: notes.run != nil) { _, running in if !running { reload() } }
        .confirmationDialog(title, isPresented: Binding(get: { question != nil }, set: { if !$0 { question = nil } }), presenting: question) { value in
            switch value {
            case .undo: Button("Annulla aggiornamento", role: .destructive) { history.undo() }
            case .restore(let version): Button("Ripristina", role: .destructive) { history.restore(version) }
            }
            Button("Non modificare", role: .cancel) {}
        } message: { value in
            let safety = " La versione attuale viene prima salvata in questo elenco. Se il documento è aperto in Word, chiudilo."
            switch value {
            case .undo: Text("Il Word del corso torna com’era prima dell’ultimo aggiornamento di MyNotes." + safety)
            case .restore(let version): Text("Il Word del corso torna alla versione del \(version.label(timeZone))." + safety)
            }
        }
    }

    private var title: String {
        if case .restore = question { return "Ripristinare questa versione?" }
        return "Annullare l’ultimo aggiornamento?"
    }

    @ViewBuilder private func list(_ versions: [NotesVersion]) -> some View {
        if versions.isEmpty {
            Text("Nessuna versione precedente. La prima copia compare quando MyNotes aggiorna un Word che esiste già.").foregroundStyle(.secondary)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(versions) { version in
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(version.label(timeZone)).font(.body.weight(.medium))
                            Text(version.title).font(.callout).foregroundStyle(.secondary)
                            if !version.contents.isEmpty { Text(version.contents).font(.callout).foregroundStyle(.secondary) }
                        }.accessibilityElement(children: .combine)
                        Spacer(minLength: 0)
                        Button("Apri copia") { open(version) }.accessibilityLabel("Apri una copia della versione del " + version.label(timeZone))
                        Button("Ripristina…") { question = .restore(version) }.disabled(blocked).accessibilityLabel("Ripristina la versione del " + version.label(timeZone))
                    }.padding(.vertical, 12)
                    Divider()
                }
            }
        }
    }

    private func reload() { history.error = nil; Task { await history.load(course) } }
    private func open(_ version: NotesVersion) {
        do { capture.openFile(try NotesPreview.copy(version.path, named: "\(course) · \(version.label(timeZone))").path) }
        catch { history.error = "Questa copia non è leggibile. Le altre versioni restano disponibili." }
    }
}
