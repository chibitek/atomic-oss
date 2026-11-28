import XCTest
@testable import CompanionCore

final class PhoneStreamingTests: XCTestCase {
    private let messages = [LocalChatMessage(role: .user, text: "Hello")]

    private func body(_ request: URLRequest) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(request.httpBody)) as? [String: Any])
    }

    func testInstructionsUseEachProtocolsOwnField() throws {
        let claude = try body(PhoneAPIClient.request(providerID: "anthropic", model: "claude-opus-5-5", key: "k", messages: messages, system: "Rules", stream: true))
        XCTAssertEqual(claude["system"] as? String, "Rules")
        XCTAssertEqual(claude["stream"] as? Bool, true)
        XCTAssertEqual((claude["messages"] as? [[String: String]])?.count, 1)

        let responses = try body(PhoneAPIClient.request(providerID: "opencodeGo", model: "gpt-6", key: "k", messages: messages, system: "Rules"))
        XCTAssertEqual(responses["instructions"] as? String, "Rules")
        XCTAssertEqual(responses["stream"] as? Bool, false)

        let chat = try body(PhoneAPIClient.request(providerID: "openai", model: "gpt-6", key: "k", messages: messages, system: "Rules"))
        let wire = try XCTUnwrap(chat["messages"] as? [[String: String]])
        XCTAssertEqual(wire.first, ["role": "system", "content": "Rules"])
        XCTAssertEqual(wire.last, ["role": "user", "content": "Hello"])

        let none = try body(PhoneAPIClient.request(providerID: "openai", model: "gpt-6", key: "k", messages: messages, system: "  "))
        XCTAssertEqual((none["messages"] as? [[String: String]])?.count, 1)

        let ollama = PhoneAPIClient.ollamaMessages(messages, system: "Rules")
        XCTAssertEqual(ollama.last?.text, "Rules\n\nUser message: Hello")
    }

    func testStreamEventsSurfaceOnlyAnswerText() {
        func event(_ json: String, _ format: String) -> PhoneAPIClient.StreamEvent {
            PhoneAPIClient.streamEvent(Data(json.utf8), format: format)
        }
        XCTAssertEqual(event(#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}"#, "messages"), .text("Hi"))
        XCTAssertEqual(event(#"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"private"}}"#, "messages"), .ignored)
        XCTAssertEqual(event(#"{"type":"error","error":{"message":"secret detail"}}"#, "messages"), .failed)
        XCTAssertEqual(event(#"{"type":"response.output_text.delta","delta":"Hi"}"#, "responses"), .text("Hi"))
        XCTAssertEqual(event(#"{"type":"response.reasoning_summary_text.delta","delta":"private"}"#, "responses"), .ignored)
        XCTAssertEqual(event(#"{"type":"response.failed"}"#, "responses"), .failed)
        XCTAssertEqual(event(#"{"choices":[{"delta":{"content":"Hi"}}]}"#, "chat"), .text("Hi"))
        XCTAssertEqual(event(#"{"choices":[{"delta":{"reasoning_content":"private"}}]}"#, "chat"), .ignored)
        XCTAssertEqual(event(#"{"error":{"message":"secret detail"}}"#, "chat"), .failed)
        XCTAssertEqual(event("not json", "chat"), .ignored)
    }

    @MainActor func testServerSentEventsStreamThroughIsolatedTransport() async throws {
        PhoneSSEProtocol.mode = .stream
        let client = PhoneAPIClient(protocolClasses: [PhoneSSEProtocol.self])
        var seen: [String] = []
        let reply = try await client.reply(providerID: "openai", model: "gpt-6", key: "k", messages: messages, system: "Rules") { seen.append($0) }
        XCTAssertEqual(reply, "Hello there.")
        XCTAssertEqual(seen, ["Hello", "Hello there", "Hello there."])
        XCTAssertEqual(PhoneSSEProtocol.lastAccept, "text/event-stream")
    }

    @MainActor func testProviderThatIgnoresStreamingStillAnswers() async throws {
        PhoneSSEProtocol.mode = .json
        let client = PhoneAPIClient(protocolClasses: [PhoneSSEProtocol.self])
        var seen: [String] = []
        let reply = try await client.reply(providerID: "openai", model: "gpt-6", key: "k", messages: messages) { seen.append($0) }
        XCTAssertEqual(reply, "Whole answer")
        XCTAssertEqual(seen, ["Whole answer"])
    }

    @MainActor func testMidStreamFailureKeepsPartialTextAndHidesProviderBody() async throws {
        PhoneSSEProtocol.mode = .failAfterText
        let client = PhoneAPIClient(protocolClasses: [PhoneSSEProtocol.self])
        var seen: [String] = []
        do {
            _ = try await client.reply(providerID: "openai", model: "gpt-6", key: "k", messages: messages) { seen.append($0) }
            XCTFail("Expected interruption")
        } catch let failure as PhoneAPIClient.Failure {
            XCTAssertEqual(failure, .interrupted)
            XCTAssertFalse(failure.localizedDescription.contains("secret"))
        }
        XCTAssertEqual(seen, ["Partial"])
    }
}

private final class PhoneSSEProtocol: URLProtocol {
    enum Mode { case stream, json, failAfterText }
    nonisolated(unsafe) static var mode: Mode = .stream
    nonisolated(unsafe) static var lastAccept: String?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lastAccept = request.value(forHTTPHeaderField: "Accept")
        let sse = Self.mode != .json
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                       headerFields: ["Content-Type": sse ? "text/event-stream; charset=utf-8" : "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let lines: [String]
        switch Self.mode {
        case .json: lines = [#"{"choices":[{"message":{"content":"Whole answer"}}]}"#]
        case .stream: lines = [": keep-alive", "",
                               #"data: {"choices":[{"delta":{"role":"assistant","content":""}}]}"#, "",
                               #"data: {"choices":[{"delta":{"content":"Hello"}}]}"#, "",
                               #"data: {"choices":[{"delta":{"reasoning_content":"private"}}]}"#, "",
                               #"data: {"choices":[{"delta":{"content":" there"}}]}"#, "",
                               #"data: {"choices":[{"delta":{"content":"."}}]}"#, "",
                               "data: [DONE]", ""]
        case .failAfterText: lines = [#"data: {"choices":[{"delta":{"content":"Partial"}}]}"#, "",
                                      #"data: {"error":{"message":"secret detail"}}"#, ""]
        }
        for line in lines { client?.urlProtocol(self, didLoad: Data((line + "\n").utf8)) }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
