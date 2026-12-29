// Chibitek-hosted chat on This iPhone.
//
// The default way to chat once signed in with Chibitek: the conversation goes
// to Stiki's governed broker (POST /api/broker/ai/surface-stream) with the
// person's Stiki token. Stiki picks the model from its Suite LLM registry,
// holds the provider key, and meters usage on the house ledger. The phone
// never holds a provider key for this path.
//
// Fail closed: one request to one broker. A refused token is renewed once and
// the request retried; anything else ends the turn with its error. There is
// no fallback to another provider, a saved key or an on-device model.
import Foundation

public enum HostedChat {
    public static let providerID = "chibitek"
    public static let accountID = "chibitek-hosted"
    /// The thread's model name. The real model is chosen by Stiki's registry.
    public static let model = "chibi"
    public static let label = "Chibitek"
    public static let platform = "atomic"
    public static let surfaceKey = "iphone-chat"
    public static let path = "api/broker/ai/surface-stream"
    /// Mirrors Stiki's SURFACE_STREAM_MAX_MESSAGES and _MAX_CHARS.
    public static let maxMessages = 200
    public static let maxCharacters = 200_000
    static let maxEventBytes = 256 * 1024
    static let timeout: TimeInterval = 300
}

public enum HostedChatError: Error, Equatable, Sendable, LocalizedError {
    case signedOut
    case notEntitled
    case unavailable
    case rateLimited
    case provider
    case tooLarge
    case invalidResponse
    case network

    public var errorDescription: String? {
        switch self {
        case .signedOut: "Sign in with chieOS again to keep chatting on this iPhone."
        case .notEntitled: "Your organization doesn't have Chibitek-hosted chat on Atomic yet. Ask your organization's Administrator, or choose your own account or an on-device model."
        case .unavailable: "Chibitek-hosted chat is turned off right now. Try again later, or choose your own account or an on-device model."
        case .rateLimited: "Chibitek-hosted chat is busy for your organization. Wait a minute and try again."
        case .provider: "Chibitek-hosted chat couldn't answer. Nothing was sent anywhere else. Try again."
        case .tooLarge: "This conversation is too long for Chibitek-hosted chat. Start a new thread."
        case .invalidResponse: "Chibitek-hosted chat sent a reply this iPhone couldn't read. Try again."
        case .network: "Chibitek couldn't be reached. Check your connection and try again."
        }
    }

    /// Stiki's surfaceErrorResponse error_code, before the stream starts.
    public static func fromStatus(_ status: Int, code: String?) -> HostedChatError {
        switch (status, code) {
        case (401, _): .signedOut
        case (403, "SURFACE_DISABLED"), (404, _): .unavailable
        case (403, _): .notEntitled
        case (429, _): .rateLimited
        case (400, _): .tooLarge
        default: .provider
        }
    }
}

public struct HostedChatUsage: Equatable, Sendable {
    public let provider: String
    public let model: String
    public let tokensIn: Int
    public let tokensOut: Int
}

public struct HostedChatReply: Equatable, Sendable {
    public let text: String
    public let usage: HostedChatUsage?
}

/// Incremental parser for the broker's text/event-stream. Bytes in, events
/// out; a blank line ends an event. Reads raw bytes, never AsyncBytes.lines,
/// which folds the blank line away.
public struct HostedChatEventParser: Sendable {
    public enum Event: Equatable, Sendable {
        case delta(String)
        case done(HostedChatUsage?)
        case failed(HostedChatError)
    }

    private var line: [UInt8] = []
    private var name = ""
    private var data = ""
    public init() {}

    public mutating func consume(_ byte: UInt8) throws -> Event? {
        if byte == UInt8(ascii: "\r") { return nil }
        guard byte == UInt8(ascii: "\n") else {
            line.append(byte)
            guard line.count + data.utf8.count <= HostedChat.maxEventBytes else { throw HostedChatError.invalidResponse }
            return nil
        }
        defer { line.removeAll(keepingCapacity: true) }
        if line.isEmpty { return try dispatch() }
        let text = String(decoding: line, as: UTF8.self)
        if text.hasPrefix(":") { return nil }
        let field: Substring, value: Substring
        if let colon = text.firstIndex(of: ":") {
            field = text[..<colon]
            var rest = text[text.index(after: colon)...]
            if rest.first == " " { rest = rest.dropFirst() }
            value = rest
        } else { field = Substring(text); value = "" }
        switch field {
        case "event": name = String(value)
        case "data": data += data.isEmpty ? String(value) : "\n" + value
        default: break
        }
        return nil
    }

    private mutating func dispatch() throws -> Event? {
        defer { name = ""; data = "" }
        guard !data.isEmpty || !name.isEmpty else { return nil }
        let object = (try? JSONSerialization.jsonObject(with: Data(data.utf8))) as? [String: Any]
        switch name {
        case "delta":
            guard let text = object?["text"] as? String else { throw HostedChatError.invalidResponse }
            return .delta(text)
        case "done":
            guard let object else { return .done(nil) }
            let usage = (object["provider"] as? String).map { provider in
                HostedChatUsage(provider: provider, model: object["resolved_model"] as? String ?? "",
                                tokensIn: (object["tokens_input"] as? NSNumber)?.intValue ?? 0,
                                tokensOut: (object["tokens_output"] as? NSNumber)?.intValue ?? 0)
            }
            return .done(usage)
        case "error":
            return .failed((object?["error_code"] as? String) == "RATE_LIMIT" ? .rateLimited : .provider)
        default:
            return nil
        }
    }
}

public final class HostedChatClient: @unchecked Sendable {
    /// One client for the whole app, so questions share a connection.
    public static let shared = HostedChatClient()
    private let origin: URL
    private let session: URLSession

    public init(origin: URL = Stiki.origin, protocolClasses: [AnyClass]? = nil) {
        self.origin = origin
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.timeoutIntervalForRequest = 60
        configuration.timeoutIntervalForResource = HostedChat.timeout
        if let protocolClasses { configuration.protocolClasses = protocolClasses }
        session = URLSession(configuration: configuration, delegate: RedirectRefusal(), delegateQueue: nil)
    }

    private final class RedirectRefusal: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
    }

    /// Makes the next request open a new connection. iOS closes the kept one while the app is
    /// suspended, and a question sent on it would fail; it is not sent twice.
    public func dropConnections() async { await session.flush() }

    /// The request body: the most recent turns that fit Stiki's limits.
    public static func body(messages: [LocalChatMessage], system: String?) throws -> [String: Any] {
        let system = system ?? ""
        var budget = HostedChat.maxCharacters - system.count
        var kept: [[String: String]] = []
        for message in messages.reversed() where !message.modelText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            guard kept.count < HostedChat.maxMessages, message.modelText.count <= budget else { break }
            budget -= message.modelText.count
            kept.insert(["role": message.role == .user ? "user" : "assistant", "content": message.modelText], at: 0)
        }
        // A conversation must open and end on the person's turn.
        while kept.first?["role"] == "assistant" { kept.removeFirst() }
        guard let last = kept.last, last["role"] == "user" else { throw HostedChatError.tooLarge }
        return ["platform": HostedChat.platform, "surface_key": HostedChat.surfaceKey,
                "system_prompt": system, "messages": kept]
    }

    func request(token: String, body: [String: Any]) throws -> URLRequest {
        var request = URLRequest(url: origin.appendingPathComponent(HostedChat.path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return request
    }

    /// One streamed reply. The token closure is asked again with refresh true
    /// once when Stiki refuses the token. onText receives the reply so far.
    public func reply(messages: [LocalChatMessage], system: String?,
                      token: @escaping @Sendable (_ refresh: Bool) async -> String?,
                      onText: (@MainActor (String) -> Void)? = nil) async throws -> HostedChatReply {
        let body = try Self.body(messages: messages, system: system)
        for attempt in 0..<2 {
            guard let bearer = await token(attempt > 0) else { throw HostedChatError.signedOut }
            do {
                return try await stream(request(token: bearer, body: body), onText: onText)
            } catch HostedChatError.signedOut where attempt == 0 {
                continue
            }
        }
        throw HostedChatError.signedOut
    }

    private func stream(_ request: URLRequest, onText: (@MainActor (String) -> Void)?) async throws -> HostedChatReply {
        let bytes: URLSession.AsyncBytes, response: URLResponse
        do { (bytes, response) = try await session.bytes(for: request) } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { throw CancellationError() }
            throw HostedChatError.network
        }
        guard let http = response as? HTTPURLResponse else { throw HostedChatError.invalidResponse }
        guard http.statusCode == 200 else {
            var data = Data()
            for try await byte in bytes { data.append(byte); if data.count > 64 * 1024 { break } }
            let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            throw HostedChatError.fromStatus(http.statusCode, code: object?["error_code"] as? String)
        }
        var parser = HostedChatEventParser()
        var text = ""
        do {
            for try await byte in bytes {
                guard let event = try parser.consume(byte) else { continue }
                switch event {
                case .delta(let piece):
                    text += piece
                    await onText?(text)
                case .done(let usage):
                    return HostedChatReply(text: text, usage: usage)
                case .failed(let error):
                    throw error
                }
            }
        } catch let error as HostedChatError {
            throw error
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { throw CancellationError() }
            throw HostedChatError.network
        }
        // The stream ended without a done event: the turn did not finish.
        throw HostedChatError.provider
    }
}
