import Foundation

/// Direct Ollama account access. The fixed origin and redirect refusal prevent
/// account credentials or conversation content from reaching another server.
public final class SubscriptionChatClient: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    public enum Failure: LocalizedError {
        case invalidInput, tooLarge, signIn, limit, unavailable, invalidResponse, refused
        public var errorDescription: String? {
            switch self {
            case .invalidInput: return "Choose a model and enter your Ollama account key."
            case .tooLarge: return "This conversation is too long. Shorten your message or start a new conversation."
            case .signIn: return "Ollama rejected this account key. Check it in your account settings."
            case .limit: return "Your Ollama account has reached a usage or request limit."
            case .refused: return "Ollama refused this request. Choose another model and try again."
            case .unavailable: return "Ollama is unavailable. Try again later."
            case .invalidResponse: return "Ollama returned an unreadable response."
            }
        }
    }

    private let protocolClasses: [AnyClass]?
    public override init() { protocolClasses = nil; super.init() }
    // Test transport only; the production initializer always uses HTTPS.
    init(protocolClasses: [AnyClass]) { self.protocolClasses = protocolClasses; super.init() }

    /// Chat wire message. Tool calls and tool results only exist for the
    /// duration of one reply; the saved transcript keeps user/assistant text.
    struct WireMessage: Codable {
        struct ToolCall: Codable {
            struct Function: Codable { let name: String; let arguments: [String: JSONValue] }
            let function: Function
        }
        var role: String
        var content: String
        var tool_calls: [ToolCall]? = nil
        var tool_name: String? = nil
        /// Base64, the way Ollama takes pictures.
        var images: [String]? = nil
        init(_ message: LocalChatMessage) {
            self.init(role: message.role.rawValue, content: message.modelText)
            if let pictures = message.extras?.pictures, !pictures.isEmpty { images = pictures.map { $0.base64EncodedString() } }
        }
        init(role: String, content: String, tool_calls: [ToolCall]? = nil, tool_name: String? = nil) {
            self.role = role; self.content = content; self.tool_calls = tool_calls; self.tool_name = tool_name
        }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            role = try c.decodeIfPresent(String.self, forKey: .role) ?? "assistant"
            content = try c.decodeIfPresent(String.self, forKey: .content) ?? ""
            tool_calls = try c.decodeIfPresent([ToolCall].self, forKey: .tool_calls)
            tool_name = try c.decodeIfPresent(String.self, forKey: .tool_name)
        }
    }

    public enum JSONValue: Equatable, Codable, Sendable {
        case string(String), number(Double), bool(Bool), null
        case array([JSONValue]), object([String: JSONValue])
        public init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if c.decodeNil() { self = .null }
            else if let v = try? c.decode(Bool.self) { self = .bool(v) }
            else if let v = try? c.decode(Double.self) { self = .number(v) }
            else if let v = try? c.decode(String.self) { self = .string(v) }
            else if let v = try? c.decode([JSONValue].self) { self = .array(v) }
            else { self = .object(try c.decode([String: JSONValue].self)) }
        }
        public func encode(to encoder: Encoder) throws {
            var c = encoder.singleValueContainer()
            switch self {
            case .string(let v): try c.encode(v)
            case .number(let v): try c.encode(v)
            case .bool(let v): try c.encode(v)
            case .null: try c.encodeNil()
            case .array(let v): try c.encode(v)
            case .object(let v): try c.encode(v)
            }
        }
        public var stringValue: String? { if case .string(let v) = self { return v } else { return nil } }
    }

    /// Ollama's own web search and page fetch, billed to the same account key.
    static let webTools: [[String: JSONValue]] = [
        tool("web_search", "Search the web for current information.",
             ["query": .object(["type": .string("string"), "description": .string("Search query")])], required: ["query"]),
        tool("web_fetch", "Fetch the readable text of a web page by URL.",
             ["url": .object(["type": .string("string"), "description": .string("Absolute http or https URL")])], required: ["url"]),
    ]

    private static func tool(_ name: String, _ description: String, _ properties: [String: JSONValue], required: [String]) -> [String: JSONValue] {
        ["type": .string("function"), "function": .object([
            "name": .string(name), "description": .string(description),
            "parameters": .object(["type": .string("object"), "properties": .object(properties),
                                   "required": .array(required.map(JSONValue.string))]),
        ])]
    }

    public static func request(model: String, key: String, messages: [LocalChatMessage]) throws -> URLRequest {
        try request(model: model, key: key, wire: messages.map(WireMessage.init), allowance: PhoneAPIClient.allowance(messages))
    }

    static func request(model: String, key: String, wire: [WireMessage], allowance: Int = 0) throws -> URLRequest {
        guard !model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              model.utf8.count <= 256, !wire.isEmpty else { throw Failure.invalidInput }
        struct Body: Encodable { let model: String; let messages: [WireMessage]; let tools: [[String: JSONValue]]; let stream = true }
        var request = try authorized("https://ollama.com/api/chat", key: key)
        request.httpBody = try JSONEncoder().encode(Body(model: model, messages: wire, tools: webTools))
        guard (request.httpBody?.count ?? 0) <= 128 * 1024 + allowance else { throw Failure.tooLarge }
        return request
    }

    static func authorized(_ url: String, key: String) throws -> URLRequest {
        guard !key.isEmpty, key.utf8.count <= 4096,
              !key.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }) else { throw Failure.invalidInput }
        var request = URLRequest(url: URL(string: url)!)
        request.httpMethod = "POST"
        request.timeoutInterval = 120
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        return request
    }

    public static func checkStatus(_ code: Int) throws {
        switch code {
        case 200: break
        case 401, 403: throw Failure.signIn
        case 402, 429: throw Failure.limit
        case 400, 413, 415, 422: throw Failure.refused
        default: throw Failure.unavailable
        }
    }

    /// Keep an explicit selection, otherwise choose an actual advertised model.
    public static func selectedModel(current: String, available: [String]) -> String {
        available.contains(current) ? current : (available.first ?? "")
    }

    public func models() async throws -> [String] {
        struct Models: Decodable {
            struct Model: Decodable { let name: String }
            let models: [Model]
        }
        let data = try await fetch(URLRequest(url: URL(string: "https://ollama.com/api/tags")!))
        return try JSONDecoder().decode(Models.self, from: data).models.map(\.name).sorted()
    }

    /// `onText` receives the reply so far after each streamed piece, so the
    /// screen fills while the model is still writing.
    public func reply(model: String, key: String, messages: [LocalChatMessage],
                      onText: (@MainActor (String) -> Void)? = nil) async throws -> String {
        struct Chunk: Decodable { let message: WireMessage? }
        var wire = messages.map(WireMessage.init)
        let allowance = PhoneAPIClient.allowance(messages)
        // ponytail: fixed tool-round cap; make it a setting if models need deeper research.
        for _ in 0..<6 {
            var reply = WireMessage(role: "assistant", content: "")
            var calls: [WireMessage.ToolCall] = []
            // One JSON object per line; the last one carries done=true.
            _ = try await fetch(Self.request(model: model, key: key, wire: wire, allowance: allowance)) { line in
                guard let chunk = try? JSONDecoder().decode(Chunk.self, from: line) else { throw Failure.invalidResponse }
                guard let message = chunk.message else { return }
                reply.content += message.content
                calls += message.tool_calls ?? []
                if !message.content.isEmpty { await onText?(reply.content) }
            }
            guard !calls.isEmpty else {
                guard !reply.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw Failure.invalidResponse }
                return reply.content
            }
            reply.tool_calls = calls
            wire.append(reply)
            for call in calls {
                try Task.checkCancellation()
                let result = await webTool(call.function, key: key)
                wire.append(WireMessage(role: "tool", content: result, tool_name: call.function.name))
            }
        }
        throw Failure.invalidResponse
    }

    /// Runs one web tool through Ollama; errors are returned as text so the
    /// model can explain them instead of the whole turn failing.
    private func webTool(_ call: WireMessage.ToolCall.Function, key: String) async -> String {
        do {
            let body: [String: JSONValue]
            switch call.name {
            case "web_search":
                guard let query = call.arguments["query"]?.stringValue, !query.isEmpty else { return "error: missing query" }
                body = ["query": .string(query), "max_results": .number(5)]
            case "web_fetch":
                guard let url = call.arguments["url"]?.stringValue, let parsed = URL(string: url),
                      ["http", "https"].contains(parsed.scheme ?? "") else { return "error: invalid url" }
                body = ["url": .string(url)]
            default:
                return "error: unknown tool \(call.name)"
            }
            var request = try Self.authorized("https://ollama.com/api/\(call.name)", key: key)
            request.httpBody = try JSONEncoder().encode(body)
            let data = try await fetch(request)
            return String(decoding: data.prefix(24 * 1024), as: UTF8.self)
        } catch is CancellationError {
            return "error: cancelled"
        } catch {
            return "error: \(error.localizedDescription)"
        }
    }

    /// Reads the whole body; with `onLine`, also hands over each complete
    /// non-blank line as it arrives (and the unterminated last one).
    private func fetch(_ request: URLRequest, onLine: ((Data) async throws -> Void)? = nil) async throws -> Data {
        let config = URLSessionConfiguration.ephemeral
        if let protocolClasses { config.protocolClasses = protocolClasses }
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        // Streaming keeps the connection busy for the whole answer, including
        // tool rounds; the per-request 120s is the idle limit between pieces.
        config.timeoutIntervalForResource = 600
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        guard let response = response as? HTTPURLResponse else { throw Failure.invalidResponse }
        try Self.checkStatus(response.statusCode)
        var data = Data()
        var line = Data()
        for try await byte in bytes {
            try Task.checkCancellation()
            guard data.count < 1024 * 1024 else { throw Failure.invalidResponse }
            data.append(byte)
            guard let onLine else { continue }
            if byte == UInt8(ascii: "\n") {
                if !line.allSatisfy({ $0 == UInt8(ascii: " ") || $0 == UInt8(ascii: "\r") }) { try await onLine(line) }
                line.removeAll(keepingCapacity: true)
            } else {
                line.append(byte)
            }
        }
        if let onLine, !line.allSatisfy({ $0 == UInt8(ascii: " ") || $0 == UInt8(ascii: "\r") }) { try await onLine(line) }
        return data
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask,
                           willPerformHTTPRedirection response: HTTPURLResponse,
                           newRequest request: URLRequest,
                           completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
