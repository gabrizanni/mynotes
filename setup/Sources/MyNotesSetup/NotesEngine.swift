import Foundation

/// What the engine, or the attempt to reach it, reported. `message` is shown as received.
struct NotesEngineError: LocalizedError, Equatable {
    static let unreachable = -1
    static let jobNotFound = -32004
    let code: Int
    let message: String
    var errorDescription: String? { message }
}

/// A request to `mynotes`: one short-lived process per call, no connection to keep alive.
///
/// Notes jobs started through `serve` run in their own session and record their
/// outcome in the workspace, so closing the app never stops or loses paid work;
/// a later call finds the same job again. See docs/SERVE.md.
struct NotesEngine: Sendable {
    let launcher: URL
    let workspace: String

    init(context: CaptureContext = CaptureContext()) { launcher = context.launcher; workspace = context.workspace }

    /// Sends one JSON-RPC request; `onEvent` receives the notifications that precede the answer.
    /// `first` is sent just before it on the same connection, which stays open until the main answer.
    func call<Value: Decodable & Sendable>(_ method: String, _ parameters: [String: Any] = [:], as type: Value.Type = Value.self, timeout: Double = 120,
                                           first: (method: String, parameters: [String: Any])? = nil,
                                           onEvent: (@Sendable (NotesEvent) -> Void)? = nil) async throws -> Value {
        var request = Data()
        if let first { request += try Self.line(0, first.method, first.parameters) }
        request += try Self.line(1, method, parameters)
        let output = try await run(["serve", "--stdio", "--workspace", workspace], input: request, timeout: timeout) { line in
            guard let header = try? JSONDecoder().decode(NotesMessageHeader.self, from: line) else { return false }
            if header.id == 1 { return true }
            if header.method != nil, let event = try? JSONDecoder().decode(NotesEvent.self, from: line) { onEvent?(event) }
            return false
        }
        guard let answer = output.answer else { throw output.failure }
        let reply = try JSONDecoder().decode(NotesReply<Value>.self, from: answer)
        if let error = reply.error { throw NotesEngineError(code: error.code, message: error.message) }
        guard let result = reply.result else { throw output.failure }
        return result
    }

    private static func line(_ id: Int, _ method: String, _ parameters: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: ["jsonrpc": "2.0", "id": id, "method": method, "params": parameters]) + Data([0x0A])
    }

    /// A one-shot command that is not part of `serve`; returns its standard output.
    func command(_ arguments: [String], timeout: Double) async throws -> Data {
        let output = try await run(arguments, input: nil, timeout: timeout) { _ in false }
        guard output.status == 0 else { throw output.failure }
        return output.text
    }

    private func run(_ arguments: [String], input: Data?, timeout: Double, isAnswer: @escaping @Sendable (Data) -> Bool) async throws -> NotesOutput {
        let exchange = NotesExchange(launcher: launcher, arguments: arguments, input: input, timeout: timeout, isAnswer: isAnswer)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                // A job can be followed for minutes: never hold a cooperative thread.
                DispatchQueue.global(qos: .userInitiated).async { continuation.resume(with: Result { try exchange.run() }) }
            }
        } onCancel: { exchange.stop(.cancelled) }
    }
}

struct NotesEvent: Decodable, Sendable {
    struct Parameters: Decodable, Sendable { var jobId: String?; var stage: String? }
    var method: String
    var params: Parameters
}

private struct NotesMessageHeader: Decodable { var id: Int?; var method: String? }
private struct NotesReply<Value: Decodable>: Decodable {
    struct Failure: Decodable { var code: Int; var message: String }
    var result: Value?
    var error: Failure?
}

private struct NotesOutput: Sendable {
    var status: Int32
    var answer: Data?
    var text: Data
    var diagnostic: String
    var failure: NotesEngineError {
        let printed = String(decoding: text, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
        let message = [diagnostic, printed].first { !$0.isEmpty } ?? "MyNotes si è chiuso senza rispondere."
        return NotesEngineError(code: NotesEngineError.unreachable, message: String(message.suffix(1500)))
    }
}

/// Owns one child process. Standard input stays open until the answer arrives:
/// `serve` drops queued requests when it closes.
private final class NotesExchange: @unchecked Sendable {
    enum Stop { case cancelled, timeout }
    private let launcher: URL, arguments: [String], input: Data?, timeout: Double
    private let isAnswer: @Sendable (Data) -> Bool
    private let lock = NSLock()
    private var process: Process?
    private var stopped: Stop?

    init(launcher: URL, arguments: [String], input: Data?, timeout: Double, isAnswer: @escaping @Sendable (Data) -> Bool) {
        self.launcher = launcher; self.arguments = arguments; self.input = input; self.timeout = timeout; self.isAnswer = isAnswer
    }

    func stop(_ reason: Stop) {
        lock.lock(); defer { lock.unlock() }
        if stopped == nil { stopped = reason }
        if let process, process.isRunning { process.terminate() }
    }

    private func start(_ value: Process) throws {
        lock.lock(); defer { lock.unlock() }
        if stopped != nil { throw CancellationError() }
        try value.run()
        process = value
    }

    func run() throws -> NotesOutput {
        let child = Process(), stdin = Pipe(), stdout = Pipe(), stderr = Pipe()
        child.executableURL = launcher; child.arguments = arguments
        child.standardInput = stdin; child.standardOutput = stdout; child.standardError = stderr
        // A child that exits early must produce an error, not a SIGPIPE in the app.
        _ = fcntl(stdin.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        do { try start(child) } catch {
            if error is CancellationError { throw error }
            throw NotesEngineError(code: NotesEngineError.unreachable, message: "MyNotes non è installato o non è raggiungibile in \(launcher.path).")
        }
        let errors = NotesBytes(), reading = DispatchGroup()
        reading.enter()
        DispatchQueue.global().async { errors.drain(stderr.fileHandleForReading.fileDescriptor); reading.leave() }
        let expiry = DispatchWorkItem { [weak self] in self?.stop(.timeout) }
        DispatchQueue.global().asyncAfter(deadline: .now() + timeout, execute: expiry)
        if let input { try? stdin.fileHandleForWriting.write(contentsOf: input) } else { try? stdin.fileHandleForWriting.close() }

        var answer: Data?, pending = Data(), text = Data()
        let descriptor = stdout.fileHandleForReading.fileDescriptor
        while let chunk = NotesBytes.next(descriptor) {
            guard answer == nil else { continue }
            guard input != nil else { text.append(chunk); continue }
            pending.append(chunk)
            while let end = pending.firstIndex(of: 0x0A) {
                let line = Data(pending[pending.startIndex..<end])
                pending = Data(pending[pending.index(after: end)...])
                if isAnswer(line) {
                    answer = line
                    try? stdin.fileHandleForWriting.close()
                    DispatchQueue.global().asyncAfter(deadline: .now() + 5) { [weak self] in self?.stop(.timeout) }
                    break
                }
            }
        }
        child.waitUntilExit(); reading.wait(); expiry.cancel()
        if answer == nil {
            lock.lock(); let reason = stopped; lock.unlock()
            if reason == .cancelled { throw CancellationError() }
            if reason == .timeout { throw NotesEngineError(code: NotesEngineError.unreachable, message: "MyNotes non ha risposto in tempo.") }
        }
        return NotesOutput(status: child.terminationStatus, answer: answer, text: text, diagnostic: errors.tail)
    }
}

private final class NotesBytes: @unchecked Sendable {
    private var data = Data()
    var tail: String { String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines) }
    func drain(_ descriptor: Int32) {
        while let chunk = Self.next(descriptor) { data.append(chunk); if data.count > 64_000 { data = Data(data.suffix(16_000)) } }
    }
    /// The bytes available now, or nil at the end of the stream.
    static func next(_ descriptor: Int32) -> Data? {
        var buffer = [UInt8](repeating: 0, count: 65_536)
        while true {
            let count = read(descriptor, &buffer, buffer.count)
            if count > 0 { return Data(buffer[0..<count]) }
            if count < 0 && errno == EINTR { continue }
            return nil
        }
    }
}
