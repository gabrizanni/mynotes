import SwiftUI

/// The whole transcript with timings and search; a timing plays the lesson audio from there.
struct TranscriptReaderView: View {
    @ObservedObject var capture: CaptureModel
    let title: String
    let path: String
    /// The recording this transcript was made from, when it is on this Mac.
    let audio: CaptureRecording?
    @Environment(\.dismiss) private var dismiss
    @CaptureViewState private var document: TranscriptDocument?
    @CaptureViewState private var failed = false
    @CaptureViewState private var query = ""
    @CaptureViewState private var matches: [Int] = []
    @CaptureViewState private var position = 0
    @CaptureViewState private var seek: AudioSeek?
    @FocusState private var searching: Bool
    private var current: Int? { matches.indices.contains(position) ? matches[position] : nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Trascrizione").font(.title2.weight(.semibold)).accessibilityAddTraits(.isHeader)
                Text(title).foregroundStyle(.secondary).lineLimit(1)
                search
            }.padding(.horizontal, 28).padding(.top, 28).padding(.bottom, 16)
            Divider()
            text.frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            if let audio { WorkspaceAudioPlayer(url: URL(fileURLWithPath: audio.path), duration: audio.duration ?? 0, seek: seek).padding(.horizontal, 28).padding(.top, 12) }
            HStack {
                Button("Chiudi") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                if let error = capture.error { Text(error).font(.caption).foregroundStyle(.red).lineLimit(2) }
                Button("Apri TXT", systemImage: "arrow.up.right") { capture.openFile(path) }
            }.padding(.horizontal, 28).padding(.vertical, 16)
        }
        .frame(minWidth: 560, idealWidth: 720, minHeight: 480, idealHeight: 680)
        .background(WorkspaceStyle.background)
        .task(id: path) {
            document = nil; failed = false
            let source = path
            let value = await Task.detached(priority: .userInitiated) { try? TranscriptDocument.load(source) }.value
            guard !Task.isCancelled else { return }
            document = value; failed = value == nil
        }
        .task(id: "\(document == nil) \(query)") {
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled else { return }
            let words = query, source = document
            let found = await Task.detached(priority: .userInitiated) { source?.matches(words) ?? [] }.value
            guard !Task.isCancelled else { return }
            matches = found; position = 0
        }
    }

    private var search: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
            TextField("Cerca nella trascrizione", text: $query).textFieldStyle(.roundedBorder).focused($searching).onSubmit { move(1); searching = true }
            if query.trimmingCharacters(in: .whitespaces).count >= TranscriptDocument.shortestQuery {
                Text(matches.isEmpty ? "Nessun risultato" : "\(position + 1) di \(matches.count)").font(.callout.monospacedDigit()).foregroundStyle(.secondary)
                Button { move(-1) } label: { Image(systemName: "chevron.up") }.disabled(matches.isEmpty).keyboardShortcut("g", modifiers: [.command, .shift]).accessibilityLabel("Risultato precedente")
                Button { move(1) } label: { Image(systemName: "chevron.down") }.disabled(matches.isEmpty).keyboardShortcut("g", modifiers: .command).accessibilityLabel("Risultato successivo")
            }
        }
        // ⌘F from anywhere in the sheet.
        .background { Button("Cerca") { searching = true }.keyboardShortcut("f", modifiers: .command).opacity(0).accessibilityHidden(true) }
    }

    @ViewBuilder private var text: some View {
        if failed {
            ContentUnavailableView("Trascrizione non leggibile", systemImage: "doc.questionmark", description: Text("Il file potrebbe essere stato spostato o non essere sul Mac. L’audio e gli altri file non sono stati toccati."))
        } else if let document, document.lines.isEmpty {
            ContentUnavailableView("La trascrizione è vuota", systemImage: "doc")
        } else if let document {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 4) {
                        ForEach(document.lines) { line in row(line, timed: document.hasTimings).id(line.id) }
                        if document.truncated { Text("Il file è molto lungo: qui ne vedi la prima parte. Usa «Apri TXT» per il testo completo.").font(.callout).foregroundStyle(.secondary).padding(.top, 12) }
                    }.padding(.horizontal, 28).padding(.vertical, 16).frame(maxWidth: .infinity, alignment: .leading)
                }
                .onChange(of: current) { _, line in if let line { proxy.scrollTo(line, anchor: .center) } }
            }
        } else { ProgressView().controlSize(.small).accessibilityLabel("Caricamento della trascrizione") }
    }

    private func row(_ line: TranscriptDocument.Line, timed: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            if timed { stamp(line).frame(width: 64, alignment: .trailing) }
            VStack(alignment: .leading, spacing: 2) {
                if line.speaker != nil || line.uncertain {
                    HStack(spacing: 8) {
                        if let voice = line.voice { Text(voice).foregroundStyle(.secondary) }
                        if line.uncertain { Label("Passaggio incerto", systemImage: "questionmark.circle").foregroundStyle(.orange) }
                    }.font(.caption)
                }
                Text(highlighted(line.text)).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
            }
        }.padding(.vertical, 4).padding(.horizontal, 6)
            .background(line.id == current ? Color.accentColor.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 6))
    }

    @ViewBuilder private func stamp(_ line: TranscriptDocument.Line) -> some View {
        if let value = line.stamp, let seconds = line.seconds {
            if audio != nil {
                Button(value) { seek = AudioSeek(seconds: seconds) }.buttonStyle(.link).font(.caption.monospacedDigit())
                    .help("Ascolta da qui").accessibilityLabel("Ascolta da " + value)
            } else { Text(value).font(.caption.monospacedDigit()).foregroundStyle(.secondary) }
        } else { Text("") }
    }

    private func highlighted(_ text: String) -> AttributedString {
        var value = AttributedString(text)
        for range in TranscriptDocument.ranges(of: query, in: text) {
            if let marked = Range(range, in: value) { value[marked].backgroundColor = .yellow.opacity(0.4) }
        }
        return value
    }

    private func move(_ step: Int) {
        guard !matches.isEmpty else { return }
        position = (position + step + matches.count) % matches.count
    }
}
