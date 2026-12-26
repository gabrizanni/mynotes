@preconcurrency import AVFoundation
import Foundation
import Darwin

@MainActor
class SegmentedRecorder: NSObject, AVAudioRecorderDelegate {
    private var recorder: AVAudioRecorder?
    private var timer: Timer?
    private var keeper: Timer?
    private let directory: URL
    private let segmentSeconds: TimeInterval
    var segments: [URL] = []
    var onSegment: (([URL]) -> Void)?
    var onError: ((Error) -> Void)?
    var isRecording: Bool { recorder?.isRecording == true }

    init(directory: URL, segmentSeconds: TimeInterval = 300, initialSegments: [URL] = []) {
        self.directory = directory
        self.segmentSeconds = segmentSeconds
        self.segments = initialSegments
    }
    func start() throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try startSegment()
        timer = Timer.scheduledTimer(withTimeInterval: segmentSeconds, repeats: true) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.recorder?.stop()
                self.recorder = nil
                self.segments.last.map(Self.putOnDisk)
                do { try self.startSegment() }
                catch { self.timer?.invalidate(); self.onError?(error) }
            }
        }
        keeper = Timer.scheduledTimer(withTimeInterval: 10, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.segments.last.map(Self.putOnDisk) }
        }
    }
    /// macOS keeps what is written in memory for up to half a minute, and a power cut takes it away.
    private nonisolated static func putOnDisk(_ segment: URL) {
        DispatchQueue.global(qos: .utility).async {
            let file = open(segment.path, O_RDONLY)
            guard file >= 0 else { return }
            _ = fcntl(file, F_FULLFSYNC)
            close(file)
        }
    }
    /// Every packet of an .aac says how long it is: what was written before a power cut can still be heard. An .m4a has its
    /// index at the end, and without it nothing of it can. A Mac that does not write the first gets the second.
    private func startSegment(kind: String = "aac") throws {
        let url = try Self.reserveSegment(in: directory, startingAt: segments.count + 1, kind: kind)
        let next: AVAudioRecorder
        do {
            next = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44_100,
                AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 128_000,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
            ])
            next.delegate = self
            guard next.prepareToRecord(), next.record(), next.isRecording else {
                throw CaptureFailure.message("The microphone recorder did not start")
            }
        } catch {
            guard kind == "aac" else { throw error }
            try? FileManager.default.removeItem(at: url)
            return try startSegment(kind: "m4a")
        }
        recorder = next
        segments.append(url)
        onSegment?(segments)
    }
    static func reserveSegment(in directory: URL, startingAt number: Int, kind: String = "aac") throws -> URL {
        var index = max(1, number)
        while true {
            let url = directory.appendingPathComponent(String(format: "segment-%03d.", index) + kind)
            let other = url.deletingPathExtension().appendingPathExtension(kind == "aac" ? "m4a" : "aac")
            if FileManager.default.fileExists(atPath: other.path) { index += 1; continue }
            let descriptor = open(url.path, O_CREAT | O_EXCL | O_WRONLY, 0o600)
            if descriptor >= 0 { close(descriptor); return url }
            guard errno == EEXIST else {
                throw CaptureFailure.message("Cannot reserve audio segment: \(String(cString: strerror(errno)))")
            }
            index += 1
        }
    }
    /// Listed segments, then those on disk that a crash or a full disk kept out of the session file.
    static func staged(in directory: String, listed: [String]) -> [String] {
        guard !directory.isEmpty else { return listed }
        let known = Set(listed.map { URL(fileURLWithPath: $0).lastPathComponent })
        let files = (try? FileManager.default.contentsOfDirectory(atPath: directory)) ?? []
        return listed + files.filter { $0.hasPrefix("segment-") && ($0.hasSuffix(".aac") || $0.hasSuffix(".m4a")) && !known.contains($0) }
            .sorted().map { URL(fileURLWithPath: directory).appendingPathComponent($0).path }
    }
    func stop() -> [URL] {
        timer?.invalidate(); timer = nil
        keeper?.invalidate(); keeper = nil
        recorder?.stop(); recorder = nil
        return segments
    }
    nonisolated func audioRecorderEncodeErrorDidOccur(_ recorder: AVAudioRecorder, error: Error?) {
        Task { @MainActor [weak self] in
            guard let self, self.recorder === recorder else { return }
            self.onError?(error ?? CaptureFailure.message("Audio encoding failed"))
        }
    }
    nonisolated func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        Task { @MainActor [weak self] in
            guard let self, self.recorder === recorder else { return }
            self.onError?(CaptureFailure.message(flag ? "The recorder stopped unexpectedly" : "Audio recording failed"))
        }
    }
}

@MainActor
enum SegmentAssembler {
    /// Also what macOS frees by itself when it is needed. Nil when the disk does not say.
    nonisolated static func freeSpace(at folder: URL) -> Int64? {
        var place = folder
        while place.path != "/" && !FileManager.default.fileExists(atPath: place.path) { place.deleteLastPathComponent() }
        guard let values = try? place.resourceValues(forKeys: [.volumeAvailableCapacityKey, .volumeAvailableCapacityForImportantUsageKey]) else { return nil }
        return [values.volumeAvailableCapacity.map(Int64.init), values.volumeAvailableCapacityForImportantUsage].compactMap { $0 }.max()
    }

    /// A power cut leaves an open .m4a without its index. `keepGoing` is for
    /// attempts already marked partial: what cannot be read stays in staging and
    /// the rest of the lesson is still delivered.
    static func assemble(_ segments: [URL], to destination: URL, keepGoing: Bool = false) async throws -> Double {
        guard !FileManager.default.fileExists(atPath: destination.path) else {
            throw CaptureFailure.message("Existing recording retained")
        }
        guard !segments.isEmpty else { throw CaptureFailure.message("No recorded segments") }
        let composition = AVMutableComposition()
        guard let target = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid) else {
            throw CaptureFailure.message("Could not create output track")
        }
        var cursor = CMTime.zero
        for url in segments {
            do {
                // An .aac does not say how long it is: its packets are counted.
                let asset = AVURLAsset(url: url, options: [AVURLAssetPreferPreciseDurationAndTimingKey: true])
                let tracks = try await asset.loadTracks(withMediaType: .audio)
                let duration = try await asset.load(.duration)
                guard let track = tracks.first, duration.isNumeric, duration.seconds > 0 else {
                    throw CaptureFailure.message("Missing or unreadable segment: \(url.lastPathComponent)")
                }
                try target.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: track, at: cursor)
                cursor = cursor + duration
            } catch {
                guard keepGoing else { throw error }
            }
        }
        guard cursor > .zero else { throw CaptureFailure.message("No readable segments") }
        try FileManager.default.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        let temporary = destination.deletingLastPathComponent().appendingPathComponent(".\(UUID().uuidString).partial.m4a")
        defer { try? FileManager.default.removeItem(at: temporary) }
        guard let exporter = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetAppleM4A) else {
            throw CaptureFailure.message("Could not initialize audio export")
        }
        exporter.outputURL = temporary
        exporter.outputFileType = .m4a
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            exporter.exportAsynchronously {
                if exporter.status == .completed { continuation.resume() }
                else { continuation.resume(throwing: exporter.error ?? CaptureFailure.message("Audio export failed")) }
            }
        }
        let duration = try await AVURLAsset(url: temporary).load(.duration).seconds
        guard duration.isFinite, duration > 0, abs(duration - cursor.seconds) < 1 else {
            throw CaptureFailure.message("Exported audio duration did not match its segments")
        }
        // An exclusive same-filesystem rename publishes the complete file without
        // a check-then-overwrite race, including when another writer creates it.
        if renameatx_np(AT_FDCWD, temporary.path, AT_FDCWD, destination.path, UInt32(RENAME_EXCL)) != 0 {
            throw CaptureFailure.message("Cannot publish audio without overwriting: \(String(cString: strerror(errno)))")
        }
        return duration
    }
}
