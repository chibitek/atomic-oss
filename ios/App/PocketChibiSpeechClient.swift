// The two ElevenLabs connections of a Pocket Chibi turn. Neither logs or
// stores audio, text or the key, and neither follows a redirect with the key.
import CompanionCore
import Foundation

struct PocketChibiSpeechError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

enum PocketChibiSpeechClient {
    static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.urlCache = nil
        return URLSession(configuration: configuration, delegate: PhoneMCPRedirectPolicy(), delegateQueue: nil)
    }()

    /// Speech for one piece of the answer, in 100 ms parts as it is made.
    static func speech(_ request: URLRequest) -> AsyncThrowingStream<Data, Error> {
        AsyncThrowingStream { continuation in
            let task = Task.detached {
                do {
                    let (bytes, response) = try await session.bytes(for: request)
                    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                    var part = Data()
                    guard status == 200 else {
                        for try await byte in bytes { part.append(byte); if part.count >= 64 * 1024 { break } }
                        throw PocketChibiSpeechError(message: ElevenLabs.errorMessage(status: status, body: part))
                    }
                    for try await byte in bytes {
                        part.append(byte)
                        if part.count == PocketChibi.downlinkRate / 10 * 2 { continuation.yield(part); part = Data() }
                    }
                    if !part.isEmpty { continuation.yield(part) }
                    continuation.finish()
                } catch { continuation.finish(throwing: error) }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

/// Transcribes one press while it is still being spoken.
@MainActor final class PocketChibiTranscriber {
    private let socket: URLSessionWebSocketTask
    private var scribe: ScribeSession
    private var onResult: ((Result<String, PocketChibiSpeechError>) -> Void)?
    private var listening: Task<Void, Never>?
    private var timeout: Task<Void, Never>?
    private var words = ""
    /// The words so far changed.
    var onWords: ((String) -> Void)?

    init(key: String, language: String?, eager: Bool, onResult: @escaping (Result<String, PocketChibiSpeechError>) -> Void) {
        socket = PocketChibiSpeechClient.session.webSocketTask(with: ScribeRealtime.request(key: key, language: language))
        scribe = ScribeSession(context: ScribeRealtime.context(language: language), eager: eager)
        self.onResult = onResult
        socket.resume()
        listening = Task { [weak self, socket] in
            while !Task.isCancelled {
                do {
                    guard case let .string(text) = try await socket.receive() else { continue }
                    self?.handle(ScribeRealtime.ServerEvent.decode(text))
                } catch {
                    let refused = [401, 403].contains((socket.response as? HTTPURLResponse)?.statusCode)
                    self?.fail(refused ? ScribeRealtime.message(for: "auth_error") : String(localized: "Couldn't reach ElevenLabs. Check the iPhone's connection."))
                    return
                }
            }
        }
    }

    func hear(_ pcm: Data) { scribe.add(pcm).forEach(send) }

    func finish() {
        scribe.finish().forEach(send)
        if let transcript = scribe.transcript { finish(.success(transcript)); return }
        timeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(15))
            guard !Task.isCancelled else { return }
            self?.fail(String(localized: "ElevenLabs took too long. Try again."))
        }
    }

    func cancel() {
        onResult = nil; onWords = nil
        listening?.cancel(); timeout?.cancel()
        socket.cancel(with: .normalClosure, reason: nil)
    }

    /// Sends keep their order. A failed one also ends `receive`, which reports it.
    private func send(_ text: String) { socket.send(.string(text)) { _ in } }

    private func handle(_ event: ScribeRealtime.ServerEvent) {
        switch event {
        case let .partial(text):
            guard !text.isEmpty, text != words else { return }
            words = text
            onWords?(text)
        case let .committed(text): if let whole = scribe.committed(text) { finish(.success(whole)) }
        case .failed(code: "insufficient_audio_activity"): finish(.success(""))
        case let .failed(code): fail(ScribeRealtime.message(for: code))
        case .other: break
        }
    }
    private func fail(_ message: String) { finish(.failure(.init(message: message))) }
    private func finish(_ result: Result<String, PocketChibiSpeechError>) {
        let report = onResult
        cancel()
        report?(result)
    }
}
