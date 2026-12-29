import Foundation

public struct PhoneAPIProvider: Codable, Identifiable, Sendable {
    public let id: String
    public let label: String
    public let billing: String
    public let keyURL: String
    public let signupURL: String?
    public let driver: String
    public let baseURL: String
    public let format: String
    public let model: String

    public func format(for model: String) -> String {
        guard id == "opencodeGo" else { return format }
        if model.hasPrefix("gpt-") || model.hasPrefix("grok-") || model.hasPrefix("muse-") { return "responses" }
        if model.hasPrefix("minimax-") || model.hasPrefix("qwen") { return "messages" }
        return "chat"
    }
}

public struct PhoneSubscription: Codable, Identifiable, Sendable {
    public let id: String
    public let label: String
    public let plansURL: String?
    public let apiProviderID: String?
}

public struct PhoneProviderCatalog: Decodable, Sendable {
    public let providers: [PhoneAPIProvider]
    public let subscriptions: [PhoneSubscription]
    public static let bundled: PhoneProviderCatalog = {
        guard let url = Bundle.module.url(forResource: "phone-providers", withExtension: "json"),
              let data = try? Data(contentsOf: url), let catalog = try? JSONDecoder().decode(Self.self, from: data) else {
            return Self(providers: [], subscriptions: [])
        }
        return catalog
    }()
    public static func provider(_ id: String) -> PhoneAPIProvider? { bundled.providers.first { $0.id == id } }
}

/// Direct provider calls use only the generated catalog's fixed HTTPS origins.
/// Redirects are refused; provider error bodies and credentials never reach UI text.
public final class PhoneAPIClient: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    public enum Failure: Error, LocalizedError {
        case invalidInput, tooLarge, signIn, limit, refused, unavailable, invalidResponse, interrupted
        public var errorDescription: String? {
            switch self {
            case .invalidInput: "Choose a provider and model, and enter its API or plan key."
            case .tooLarge: "This conversation exceeds the provider request limit. Your messages are still saved."
            case .signIn: "The provider rejected this credential. Check this account in Settings."
            case .limit: "This account has reached a usage or request limit."
            case .refused: "The provider refused this request. Choose another model and try again."
            case .unavailable: "The provider could not complete the request. Try again later."
            case .invalidResponse: "The provider returned no readable reply."
            case .interrupted: "The provider stopped partway through this reply. What arrived is kept; ask again to continue."
            }
        }
    }
    private let protocolClasses: [AnyClass]?
    public override init() { protocolClasses = nil; super.init() }
    init(protocolClasses: [AnyClass]) { self.protocolClasses = protocolClasses; super.init() }

    static func authorized(_ providerID: String, path: String, key: String, format: String) throws -> URLRequest {
        guard let provider = PhoneProviderCatalog.provider(providerID),
              let url = URL(string: provider.baseURL + path), url.scheme == "https", url.user == nil, url.password == nil,
              !key.isEmpty, key.utf8.count <= 4096,
              !key.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { throw Failure.invalidInput }
        var request = URLRequest(url: url)
        request.timeoutInterval = 120
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        if format == "messages", providerID == "anthropic" {
            request.setValue(key, forHTTPHeaderField: "x-api-key")
        } else { request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization") }
        if format == "messages" { request.setValue("2023-06-01", forHTTPHeaderField: "anthropic-version") }
        return request
    }

    /// `system` carries standing instructions in each protocol's own field, so they are
    /// never stored as, or mistaken for, something the person typed.
    public static func request(providerID: String, model: String, key: String, messages: [LocalChatMessage],
                               system: String? = nil, stream: Bool = false) throws -> URLRequest {
        guard let provider = PhoneProviderCatalog.provider(providerID), !messages.isEmpty,
              !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, model.utf8.count <= 256,
              !model.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { throw Failure.invalidInput }
        let system = system?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        if provider.format == "ollama" {
            return try SubscriptionChatClient.request(model: model, key: key, messages: ollamaMessages(messages, system: system))
        }
        let format = provider.format(for: model)
        var wire: [[String: Any]] = messages.map { ["role": $0.role.rawValue, "content": content($0, format: format)] }
        var body: [String: Any] = ["model": model, "stream": stream]
        let path: String
        switch format {
        case "messages":
            path = "/messages"; body["messages"] = wire; body["max_tokens"] = 8192
            if let system { body["system"] = system }
        case "responses":
            path = "/responses"; body["input"] = wire; body["store"] = false
            if let system { body["instructions"] = system }
        default:
            path = "/chat/completions"
            if let system { wire.insert(["role": "system", "content": system], at: 0) }
            body["messages"] = wire
        }
        var request = try authorized(providerID, path: path, key: key, format: format)
        request.httpMethod = "POST"
        if stream { request.setValue("text/event-stream", forHTTPHeaderField: "Accept") }
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        guard (request.httpBody?.count ?? 0) <= 128 * 1024 + allowance(messages) else { throw Failure.tooLarge }
        return request
    }

    /// Room for photos and files, which have their own limits, on top of the conversation's.
    static func allowance(_ messages: [LocalChatMessage]) -> Int { messages.reduce(0) { $0 + ($1.extras?.allowance ?? 0) } }

    /// Plain text, or the pictures ahead of it in each protocol's own form.
    private static func content(_ message: LocalChatMessage, format: String) -> Any {
        guard let pictures = message.extras?.pictures, !pictures.isEmpty else { return message.modelText }
        let parts: [[String: Any]] = pictures.map { picture in
            let data = picture.base64EncodedString()
            switch format {
            case "messages": return ["type": "image", "source": ["type": "base64", "media_type": "image/jpeg", "data": data]]
            case "responses": return ["type": "input_image", "image_url": "data:image/jpeg;base64," + data]
            default: return ["type": "image_url", "image_url": ["url": "data:image/jpeg;base64," + data]]
            }
        }
        return parts + [["type": format == "responses" ? "input_text" : "text", "text": message.modelText]]
    }

    /// Whether the request itself was turned down, as a model that cannot see does with a picture.
    public static func isRefusal(_ error: Error) -> Bool {
        if case Failure.refused = error { return true }
        if case SubscriptionChatClient.Failure.refused = error { return true }
        return false
    }

    private func withResponse<T>(_ request: URLRequest,
                                 _ body: (URLSession.AsyncBytes, HTTPURLResponse) async throws -> T) async throws -> T {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = protocolClasses
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw Failure.invalidResponse }
        switch http.statusCode {
        case 200: break
        case 401, 403: throw Failure.signIn
        case 402, 429: throw Failure.limit
        case 400, 413, 415, 422: throw Failure.refused
        default: throw Failure.unavailable
        }
        return try await body(bytes, http)
    }

    private static func collect(_ bytes: URLSession.AsyncBytes) async throws -> Data {
        var data = Data()
        for try await byte in bytes {
            try Task.checkCancellation()
            guard data.count < 2 * 1024 * 1024 else { throw Failure.tooLarge }
            data.append(byte)
        }
        return data
    }

    private func data(for request: URLRequest) async throws -> Data {
        try await withResponse(request) { bytes, _ in try await Self.collect(bytes) }
    }

    enum StreamEvent: Equatable { case text(String), failed, ignored }

    /// One server-sent event's JSON payload. Only visible answer text is surfaced:
    /// reasoning, tool and bookkeeping events are ignored, and error events end the turn
    /// without showing the provider's error body.
    static func streamEvent(_ data: Data, format: String) -> StreamEvent {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return .ignored }
        let type = object["type"] as? String
        if object["error"] != nil || type == "error" || type == "response.failed" { return .failed }
        switch format {
        case "messages":
            guard type == "content_block_delta", let delta = object["delta"] as? [String: Any],
                  delta["type"] as? String == "text_delta", let text = delta["text"] as? String else { return .ignored }
            return .text(text)
        case "responses":
            guard type == "response.output_text.delta", let text = object["delta"] as? String else { return .ignored }
            return .text(text)
        default:
            guard let delta = (object["choices"] as? [[String: Any]])?.first?["delta"] as? [String: Any],
                  let text = delta["content"] as? String else { return .ignored }
            return .text(text)
        }
    }

    /// Streams when the provider answers with server-sent events; a provider that
    /// ignores `stream` and returns one JSON reply is still read in full.
    private func streamedReply(_ request: URLRequest, format: String,
                               onText: (@MainActor (String) -> Void)?) async throws -> String {
        try await withResponse(request) { bytes, http in
            let type = http.value(forHTTPHeaderField: "Content-Type")?.lowercased() ?? ""
            guard type.contains("text/event-stream") else {
                let reply = try Self.text(from: await Self.collect(bytes), format: format)
                await onText?(reply)
                return reply
            }
            var reply = ""
            var received = 0
            for try await line in bytes.lines {
                try Task.checkCancellation()
                received += line.utf8.count
                guard received < 4 * 1024 * 1024 else { throw Failure.tooLarge }
                guard line.hasPrefix("data:") else { continue }
                let payload = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                if payload == "[DONE]" { break }
                switch Self.streamEvent(Data(payload.utf8), format: format) {
                case .text(let piece) where !piece.isEmpty:
                    reply += piece
                    await onText?(reply)
                case .failed:
                    if reply.isEmpty { throw Failure.unavailable }
                    throw Failure.interrupted
                default: continue
                }
            }
            guard !reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw Failure.invalidResponse }
            return reply
        }
    }

    static func text(from data: Data, format: String) throws -> String {
        guard let object = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Failure.invalidResponse }
        let text: String
        if format == "messages" {
            text = (object["content"] as? [[String: Any]] ?? []).filter { $0["type"] as? String == "text" }.compactMap { $0["text"] as? String }.joined()
        } else if format == "responses" {
            text = (object["output"] as? [[String: Any]] ?? []).filter { $0["type"] as? String == "message" }
                .flatMap { $0["content"] as? [[String: Any]] ?? [] }
                .filter { $0["type"] as? String == "output_text" }.compactMap { $0["text"] as? String }.joined()
        } else {
            let message = (object["choices"] as? [[String: Any]])?.first?["message"] as? [String: Any]
            text = message?["content"] as? String ?? ""
        }
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw Failure.invalidResponse }
        return text
    }

    /// `onText` receives the reply so far after each streamed piece.
    public func reply(providerID: String, model: String, key: String, messages: [LocalChatMessage], system: String? = nil,
                      onText: (@MainActor (String) -> Void)? = nil) async throws -> String {
        guard let provider = PhoneProviderCatalog.provider(providerID) else { throw Failure.invalidInput }
        if provider.format == "ollama" {
            return try await SubscriptionChatClient().reply(model: model, key: key,
                                                             messages: Self.ollamaMessages(messages, system: system), onText: onText)
        }
        let request = try Self.request(providerID: providerID, model: model, key: key, messages: messages, system: system, stream: true)
        return try await streamedReply(request, format: provider.format(for: model), onText: onText)
    }
    /// The Ollama client has no system field; the instructions lead the latest message, as before.
    static func ollamaMessages(_ messages: [LocalChatMessage], system: String?) -> [LocalChatMessage] {
        guard let system = system?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty, var last = messages.last else { return messages }
        last.text = "\(system)\n\nUser message: \(last.text)"
        return messages.dropLast() + [last]
    }

    public func models(providerID: String, key: String) async throws -> [String] {
        guard let provider = PhoneProviderCatalog.provider(providerID) else { throw Failure.invalidInput }
        if provider.format == "ollama" { return try await SubscriptionChatClient().models() }
        let request = try Self.authorized(providerID, path: "/models", key: key, format: provider.format)
        let object = try JSONSerialization.jsonObject(with: await data(for: request)) as? [String: Any]
        let models = (object?["data"] as? [[String: Any]] ?? []).compactMap { $0["id"] as? String }
            .filter { !$0.isEmpty && $0.utf8.count <= 256 && !$0.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) }
        guard !models.isEmpty else { throw Failure.invalidResponse }
        return Array(Set(models)).sorted()
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                           newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

/// Non-secret account metadata; the credential lives in a separate Keychain item.
public struct PhoneProviderAccount: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let providerID: String
    public let label: String
    public let scope: String
    public let defaultModel: String
    public init(id: String, providerID: String, label: String, scope: String, defaultModel: String) {
        self.id = id; self.providerID = providerID; self.label = label; self.scope = scope; self.defaultModel = defaultModel
    }
    public var credentialID: String { id == "ollama-legacy" ? "standalone-subscription:ollama" : "phone-provider:\(id)" }
}

extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
