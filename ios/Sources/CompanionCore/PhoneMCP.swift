import Foundation

public typealias PhoneToolJSON = SubscriptionChatClient.JSONValue

public struct PhoneMCPTool: Decodable, Sendable {
    public let name: String
    public let description: String?
    public let inputSchema: PhoneToolJSON
}

final class PhoneMCPRedirectPolicy: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

/// One direct phone-to-server Streamable HTTP session. Credentials never follow redirects.
public actor PhoneMCPClient {
    public enum Failure: Error, LocalizedError {
        case address, authentication, response, limit, server(Int)
        public var errorDescription: String? {
            switch self {
            case .address: "Choose an HTTPS MCP server address without embedded credentials."
            case .authentication: "This MCP server needs sign-in or a valid access token in Settings."
            case .response: "The MCP server returned an unsupported or invalid response."
            case .limit: "The MCP response exceeds this phone's limits."
            case .server(let code): "The MCP server could not complete the request (HTTP \(code))."
            }
        }
    }
    private let endpoint: URL
    private let token: String?
    private let protocolClasses: [AnyClass]?
    private var sessionID: String?
    private var version = "2025-06-18"
    private var initialized = false

    public init(endpoint: URL, token: String? = nil) throws {
        try Self.validate(endpoint: endpoint, token: token)
        self.endpoint = endpoint; self.token = token; protocolClasses = nil
    }
    init(endpoint: URL, token: String? = nil, protocolClasses: [AnyClass]) throws {
        try Self.validate(endpoint: endpoint, token: token)
        self.endpoint = endpoint; self.token = token; self.protocolClasses = protocolClasses
    }
    public static func validate(endpoint: URL, token: String?) throws {
        guard endpoint.scheme == "https", let host = endpoint.host, !host.isEmpty,
              endpoint.user == nil, endpoint.password == nil, endpoint.fragment == nil,
              endpoint.query == nil, endpoint.absoluteString.utf8.count < 4096,
              token?.utf8.count ?? 0 <= 8192,
              !(token?.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) ?? false) else { throw Failure.address }
    }
    private func connect() async throws {
        guard !initialized else { return }
        let result = try await rpc("initialize", params: [
            "protocolVersion": .string(version), "capabilities": .object([:]),
            "clientInfo": .object(["name": .string("Atomic iOS"), "version": .string("1.0")])
        ])
        guard case let .string(negotiated)? = result["protocolVersion"],
              ["2025-03-26", "2025-06-18", "2025-11-25"].contains(negotiated) else { throw Failure.response }
        version = negotiated
        _ = try await rpc("notifications/initialized", params: [:], notification: true)
        initialized = true
    }
    public func tools() async throws -> [PhoneMCPTool] {
        try await connect()
        var tools: [PhoneMCPTool] = [], cursor: String?
        for _ in 0..<8 {
            let result = try await rpc("tools/list", params: cursor.map { ["cursor": .string($0)] } ?? [:])
            guard let value = result["tools"] else { throw Failure.response }
            let page = try JSONDecoder().decode([PhoneMCPTool].self, from: JSONEncoder().encode(value))
            tools += page
            guard tools.count <= 128 else { throw Failure.limit }
            cursor = result["nextCursor"]?.stringValue
            if cursor == nil { return tools }
        }
        throw Failure.limit
    }
    public func call(_ name: String, arguments: [String: PhoneToolJSON]) async throws -> String {
        try Task.checkCancellation()
        try await connect()
        let result = try await rpc("tools/call", params: ["name": .string(name), "arguments": .object(arguments)])
        // Text and structured content only; do not put large image/audio data into model context.
        var readable: [String: PhoneToolJSON] = [:]
        if case let .array(content)? = result["content"] {
            readable["content"] = .array(content.compactMap {
                guard case let .object(item) = $0, item["type"]?.stringValue == "text" else { return nil }
                return .object(["type": .string("text"), "text": item["text"] ?? .string("")])
            })
        }
        readable["structuredContent"] = result["structuredContent"]
        readable["isError"] = result["isError"]
        let data = try JSONEncoder().encode(readable)
        guard data.count <= 48 * 1024 else { throw Failure.limit }
        return String(decoding: data, as: UTF8.self)
    }
    private func rpc(_ method: String, params: [String: PhoneToolJSON], notification: Bool = false) async throws -> [String: PhoneToolJSON] {
        let id = UUID().uuidString
        var body: [String: PhoneToolJSON] = ["jsonrpc": .string("2.0"), "method": .string(method), "params": .object(params)]
        if !notification { body["id"] = .string(id) }
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"; request.timeoutInterval = 60
        request.httpBody = try JSONEncoder().encode(body)
        guard request.httpBody!.count <= 128 * 1024 else { throw Failure.limit }
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json, text/event-stream", forHTTPHeaderField: "Accept")
        request.setValue(version, forHTTPHeaderField: "MCP-Protocol-Version")
        if let token, !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let sessionID { request.setValue(sessionID, forHTTPHeaderField: "Mcp-Session-Id") }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = protocolClasses; config.httpCookieStorage = nil; config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 90
        let session = URLSession(configuration: config, delegate: PhoneMCPRedirectPolicy(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        let (bytes, response) = try await session.bytes(for: request)
        guard let http = response as? HTTPURLResponse else { throw Failure.response }
        if [401, 403].contains(http.statusCode) { throw Failure.authentication }
        if http.statusCode == 404 { initialized = false; sessionID = nil }
        guard (200..<300).contains(http.statusCode) else { throw Failure.server(http.statusCode) }
        if let sid = http.value(forHTTPHeaderField: "Mcp-Session-Id") {
            guard (method == "initialize" || sid == sessionID), !sid.isEmpty, sid.utf8.count <= 4096,
                  sid.unicodeScalars.allSatisfy({ $0.value >= 0x21 && $0.value <= 0x7e }) else { throw Failure.response }
            sessionID = sid
        }
        if notification { return [:] }
        let stream = http.value(forHTTPHeaderField: "Content-Type")?.lowercased().contains("text/event-stream") == true
        var data = Data(), line = Data(), event = ""
        for try await byte in bytes {
            try Task.checkCancellation()
            guard data.count < 1024 * 1024 else { throw Failure.limit }
            data.append(byte)
            if stream {
                if byte == 10 {
                    let text = String(decoding: line, as: UTF8.self).trimmingCharacters(in: .newlines)
                    line.removeAll(keepingCapacity: true)
                    if text.isEmpty {
                        if let result = try Self.result(Data(event.utf8), id: id) { return result }
                        event = ""
                    } else if text.hasPrefix("data:") { event += String(text.dropFirst(5)).trimmingCharacters(in: .whitespaces) + "\n" }
                } else { line.append(byte) }
            }
        }
        if stream, !line.isEmpty {
            let text = String(decoding: line, as: UTF8.self)
            if text.hasPrefix("data:") { event += String(text.dropFirst(5)).trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        guard let result = try Self.result(stream ? Data(event.utf8) : data, id: id) else { throw Failure.response }
        return result
    }
    static func result(_ data: Data, id: String) throws -> [String: PhoneToolJSON]? {
        guard !data.isEmpty else { return nil }
        let object = try JSONDecoder().decode([String: PhoneToolJSON].self, from: data)
        guard object["jsonrpc"]?.stringValue == "2.0" else { throw Failure.response }
        guard object["id"]?.stringValue == id else { return nil }
        guard object["error"] == nil, case let .object(result)? = object["result"] else { throw Failure.response }
        return result
    }
}
