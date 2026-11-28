import XCTest
@testable import CompanionCore

final class SubscriptionChatTests: XCTestCase {
    func testModelSelectionEnablesFirstUseAndPreservesExplicitChoice() {
        XCTAssertEqual(SubscriptionChatClient.selectedModel(current: "", available: ["first", "second"]), "first")
        XCTAssertEqual(SubscriptionChatClient.selectedModel(current: "second", available: ["first", "second"]), "second")
        XCTAssertEqual(SubscriptionChatClient.selectedModel(current: "removed", available: ["first"]), "first")
        XCTAssertEqual(SubscriptionChatClient.selectedModel(current: "removed", available: []), "")
    }

    func testDirectRequestUsesFixedOriginAndOnlyExplicitCloudHistory() throws {
        let local = LocalChatLog(messages: [.init(role: .user, text: "private local text")])
        let cloud = LocalChatLog(messages: [.init(role: .user, text: "cloud question")])
        let request = try SubscriptionChatClient.request(model: "example-model", key: "test-key", messages: cloud.messages)
        XCTAssertEqual(request.url?.absoluteString, "https://ollama.com/api/chat")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer test-key")
        let body = String(decoding: try XCTUnwrap(request.httpBody), as: UTF8.self)
        XCTAssertTrue(body.contains("cloud question"))
        XCTAssertFalse(body.contains(local.messages[0].text))
        XCTAssertFalse(body.contains("test-key"))
    }

    func testInvalidCredentialsAndOversizedPromptsAreRejected() {
        let messages: [LocalChatMessage] = [.init(role: .user, text: "question")]
        for key in ["", "abc\r\nInjected: true", String(repeating: "x", count: 4097)] {
            XCTAssertThrowsError(try SubscriptionChatClient.request(model: "example", key: key, messages: messages))
        }
        XCTAssertThrowsError(try SubscriptionChatClient.request(model: "example", key: "key", messages: [.init(role: .user, text: String(repeating: "x", count: 131073))])) { error in
            guard case SubscriptionChatClient.Failure.tooLarge = error else {
                return XCTFail("An oversized conversation must explain how to recover")
            }
        }
    }

    func testProviderErrorsDoNotExposeResponseBodies() throws {
        try SubscriptionChatClient.checkStatus(200)
        for code in [302, 401, 403, 402, 429, 500] {
            XCTAssertThrowsError(try SubscriptionChatClient.checkStatus(code))
        }
    }

    func testCredentialBearingRedirectIsRefused() {
        let client = SubscriptionChatClient()
        let url = URL(string: "https://ollama.com/api/chat")!
        client.urlSession(.shared, task: URLSession.shared.dataTask(with: url),
                          willPerformHTTPRedirection: HTTPURLResponse(url: url, statusCode: 307, httpVersion: nil, headerFields: nil)!,
                          newRequest: URLRequest(url: URL(string: "https://example.com")!)) {
            XCTAssertNil($0)
        }
    }
}

private final class SubscriptionResponseProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let body = request.url!.path == "/api/tags"
            ? #"{"models":[{"name":"example-model"}]}"#
            : #"{"message":{"content":"Fixture answer"}}"#
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

extension SubscriptionChatTests {
    func testResponseParsingThroughIsolatedTransport() async throws {
        let client = SubscriptionChatClient(protocolClasses: [SubscriptionResponseProtocol.self])
        let models = try await client.models()
        XCTAssertEqual(models, ["example-model"])
        let answer = try await client.reply(model: models[0], key: "test-key",
                                           messages: [.init(role: .user, text: "question")])
        XCTAssertEqual(answer, "Fixture answer")
    }

    @MainActor func testStreamedLinesAreJoinedAndReportedAsTheyArrive() async throws {
        let client = SubscriptionChatClient(protocolClasses: [SubscriptionStreamProtocol.self])
        var seen: [String] = []
        let answer = try await client.reply(model: "example-model", key: "test-key",
                                           messages: [.init(role: .user, text: "question")]) { seen.append($0) }
        XCTAssertEqual(answer, "Hello there, world.")
        XCTAssertEqual(seen, ["Hello", "Hello there,", "Hello there, world."])
    }

    func testCancelledRequestNeverReturnsAReply() async {
        let started = expectation(description: "transport started")
        let stopped = expectation(description: "transport cancelled")
        let center = NotificationCenter.default
        let startObserver = center.addObserver(forName: SubscriptionWaitingProtocol.started, object: nil, queue: nil) { _ in
            started.fulfill()
        }
        let stopObserver = center.addObserver(forName: SubscriptionWaitingProtocol.stopped, object: nil, queue: nil) { _ in
            stopped.fulfill()
        }
        defer {
            center.removeObserver(startObserver)
            center.removeObserver(stopObserver)
        }
        let client = SubscriptionChatClient(protocolClasses: [SubscriptionWaitingProtocol.self])
        let task = Task {
            try await client.reply(model: "example-model", key: "test-key",
                                   messages: [.init(role: .user, text: "question")])
        }
        await fulfillment(of: [started], timeout: 3)
        task.cancel()
        do { _ = try await task.value; XCTFail("Cancelled request returned a reply") }
        catch {
            XCTAssertTrue(error is CancellationError || (error as? URLError)?.code == .cancelled)
        }
        await fulfillment(of: [stopped], timeout: 3)
    }
}

/// Ollama's streaming shape: one JSON object per line, done=true last.
private final class SubscriptionStreamProtocol: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/x-ndjson"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        for line in [#"{"message":{"role":"assistant","content":"Hello"},"done":false}"#,
                     #"{"message":{"role":"assistant","content":" there,"},"done":false}"#,
                     "",
                     #"{"message":{"role":"assistant","content":" world."},"done":false}"#,
                     #"{"message":{"role":"assistant","content":""},"done_reason":"stop","done":true}"#] {
            client?.urlProtocol(self, didLoad: Data((line + "\n").utf8))
        }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class SubscriptionWaitingProtocol: URLProtocol {
    static let started = Notification.Name("SubscriptionWaitingProtocol.started")
    static let stopped = Notification.Name("SubscriptionWaitingProtocol.stopped")
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        NotificationCenter.default.post(name: Self.started, object: nil)
    }
    override func stopLoading() {
        NotificationCenter.default.post(name: Self.stopped, object: nil)
    }
}

/// One web_search round: chat asks for a search, the search runs against
/// Ollama with the same key, and the second chat call sees the result.
private final class SubscriptionToolRoundProtocol: URLProtocol {
    nonisolated(unsafe) static var requests: [(path: String, auth: String?, body: String)] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = Data()
        if let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let read = stream.read(&buffer, maxLength: buffer.count)
                if read <= 0 { break }
                body.append(buffer, count: read)
            }
            stream.close()
        } else if let data = request.httpBody { body = data }
        let text = String(decoding: body, as: UTF8.self)
        Self.requests.append((request.url!.path, request.value(forHTTPHeaderField: "Authorization"), text))
        let reply: String
        switch request.url!.path {
        case "/api/web_search":
            reply = #"{"results":[{"title":"Atomic","url":"https://example.com/atomic","content":"Fixture page text"}]}"#
        case "/api/chat" where text.contains(#""role":"tool""#):
            reply = #"{"message":{"role":"assistant","content":"Answer from fixture page"}}"#
        default:
            reply = #"{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"web_search","arguments":{"query":"atomic app"}}}]}}"#
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                                              headerFields: ["Content-Type": "application/json"])!,
                            cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(reply.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

extension SubscriptionChatTests {
    func testWebSearchToolCallRunsThroughOllamaAndFeedsTheModel() async throws {
        SubscriptionToolRoundProtocol.requests = []
        let client = SubscriptionChatClient(protocolClasses: [SubscriptionToolRoundProtocol.self])
        let answer = try await client.reply(model: "example-model", key: "test-key",
                                           messages: [.init(role: .user, text: "what is atomic?")])
        XCTAssertEqual(answer, "Answer from fixture page")
        let requests = SubscriptionToolRoundProtocol.requests
        XCTAssertEqual(requests.map(\.path), ["/api/chat", "/api/web_search", "/api/chat"])
        XCTAssertTrue(requests.allSatisfy { $0.auth == "Bearer test-key" })
        XCTAssertTrue(requests[0].body.contains(#""name":"web_search""#), "chat must advertise the web tools")
        XCTAssertTrue(requests[1].body.contains(#""query":"atomic app""#))
        XCTAssertTrue(requests[2].body.contains("Fixture page text"), "search result must reach the model")
        XCTAssertTrue(requests[2].body.contains(#""tool_name":"web_search""#))
    }
}
