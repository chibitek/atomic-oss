import Foundation
import XCTest
@testable import CompanionCore

/// Serves the broker's real wire format (text/event-stream or a JSON error)
/// in small pieces, so the parser sees events split across reads.
private final class BrokerStub: URLProtocol {
    struct Seen { let path: String; let body: [String: Any]?; let authorization: String?; let accept: String? }
    nonisolated(unsafe) static var replies: [(Int, String)] = []
    nonisolated(unsafe) static var seen: [Seen] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                data.append(buffer, count: count)
            }
        }
        Self.seen.append(Seen(path: request.url!.path, body: (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                              authorization: request.value(forHTTPHeaderField: "Authorization"),
                              accept: request.value(forHTTPHeaderField: "Accept")))
        let (status, body) = Self.replies.isEmpty ? (500, "") : Self.replies.removeFirst()
        let type = status == 200 ? "text/event-stream" : "application/json"
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: "HTTP/1.1",
                                                              headerFields: ["Content-Type": type])!, cacheStoragePolicy: .notAllowed)
        let bytes = Array(body.utf8)
        var index = 0
        while index < bytes.count {
            let end = min(index + 7, bytes.count)
            client?.urlProtocol(self, didLoad: Data(bytes[index..<end]))
            index = end
        }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private actor Tokens {
    var asked: [Bool] = []
    let values: [String?]
    init(_ values: [String?]) { self.values = values }
    func next(_ refresh: Bool) -> String? {
        asked.append(refresh)
        return asked.count <= values.count ? values[asked.count - 1] : nil
    }
}

@MainActor private final class Seen { var texts: [String] = [] }

private func event(_ name: String, _ object: [String: Any]) -> String {
    let json = String(decoding: try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), as: UTF8.self)
    return "event: \(name)\ndata: \(json)\n\n"
}

private let done = event("done", ["provider": "ollama", "resolved_model": "kimi-k2", "tokens_input": 12, "tokens_output": 5, "latency_ms": 900])

final class HostedChatTests: XCTestCase {
    override func setUp() {
        super.setUp()
        BrokerStub.replies = []
        BrokerStub.seen = []
    }

    private var client: HostedChatClient { HostedChatClient(protocolClasses: [BrokerStub.self]) }
    private let turns = [LocalChatMessage(role: .user, text: "Hi"), LocalChatMessage(role: .assistant, text: "Hello!"),
                         LocalChatMessage(role: .user, text: "What's on today?")]

    func testStreamsTheReplyAndReportsUnitsOnly() async throws {
        BrokerStub.replies = [(200, ": open\n\n" + event("delta", ["text": "Two "]) + event("delta", ["text": "meetings."]) + done)]
        let tokens = Tokens(["token-1"])
        let seen = await Seen()
        let reply = try await client.reply(messages: turns, system: "Be brief.", token: { await tokens.next($0) }) { text in seen.texts.append(text) }
        XCTAssertEqual(reply.text, "Two meetings.")
        XCTAssertEqual(reply.usage, HostedChatUsage(provider: "ollama", model: "kimi-k2", tokensIn: 12, tokensOut: 5))
        let texts = await seen.texts
        XCTAssertEqual(texts, ["Two ", "Two meetings."])

        let request = try XCTUnwrap(BrokerStub.seen.first)
        XCTAssertEqual(request.path, "/api/broker/ai/surface-stream")
        XCTAssertEqual(request.authorization, "Bearer token-1")
        XCTAssertEqual(request.accept, "text/event-stream")
        XCTAssertEqual(request.body?["platform"] as? String, "atomic")
        XCTAssertEqual(request.body?["surface_key"] as? String, "iphone-chat")
        XCTAssertEqual(request.body?["system_prompt"] as? String, "Be brief.")
        let messages = try XCTUnwrap(request.body?["messages"] as? [[String: String]])
        XCTAssertEqual(messages.map { $0["role"] }, ["user", "assistant", "user"])
        XCTAssertEqual(messages.last?["content"], "What's on today?")
        XCTAssertNil(request.body?["model"], "Stiki's registry picks the model, never the phone")
        let asked = await tokens.asked
        XCTAssertEqual(asked, [false])
    }

    func testARefusedTokenIsRenewedOnceThenRetried() async throws {
        BrokerStub.replies = [(401, #"{"error":"unauthorized"}"#), (200, event("delta", ["text": "OK"]) + done)]
        let tokens = Tokens(["old", "new"])
        let reply = try await client.reply(messages: turns, system: nil, token: { await tokens.next($0) })
        XCTAssertEqual(reply.text, "OK")
        XCTAssertEqual(BrokerStub.seen.map(\.authorization), ["Bearer old", "Bearer new"])
        let asked = await tokens.asked
        XCTAssertEqual(asked, [false, true])
    }

    func testTwoRefusalsSignOutWithoutAThirdTry() async {
        BrokerStub.replies = [(401, "{}"), (401, "{}"), (200, done)]
        let tokens = Tokens(["old", "new"])
        await assertFails(.signedOut, tokens: tokens)
        XCTAssertEqual(BrokerStub.seen.count, 2)
    }

    func testNoTokenMeansSignedOutAndNothingIsSent() async {
        await assertFails(.signedOut, tokens: Tokens([nil]))
        XCTAssertTrue(BrokerStub.seen.isEmpty)
    }

    func testBrokerRefusalsFailClosedWithOneRequest() async {
        let cases: [(Int, String, HostedChatError)] = [
            (403, #"{"error":"Platform 'atomic' not in your entitlements","error_code":"PLATFORM_NOT_ENTITLED"}"#, .notEntitled),
            (403, #"{"error":"Surface is disabled","error_code":"SURFACE_DISABLED"}"#, .unavailable),
            (404, #"{"error":"No registry entry","error_code":"SURFACE_NOT_FOUND"}"#, .unavailable),
            (429, #"{"error":"Rate limit exceeded","error_code":"RATE_LIMITED"}"#, .rateLimited),
            (400, #"{"error":"Too long","error_code":"INVALID_REQUEST"}"#, .tooLarge),
            (502, #"{"error":"Provider not supported","error_code":"PROVIDER_ERROR"}"#, .provider),
            (500, "", .provider),
        ]
        for (status, body, expected) in cases {
            BrokerStub.replies = [(status, body), (200, done)]
            BrokerStub.seen = []
            await assertFails(expected, tokens: Tokens(["token"]))
            XCTAssertEqual(BrokerStub.seen.count, 1, "status \(status) must not be retried or rerouted")
        }
    }

    func testAnErrorEventEndsTheTurnAfterWhatWasSaid() async {
        BrokerStub.replies = [(200, event("delta", ["text": "Partial"]) + event("error", ["error_code": "PROVIDER_ERROR", "is_retryable": true]))]
        let seen = await Seen()
        do {
            _ = try await client.reply(messages: turns, system: nil, token: { _ in "token" }) { text in seen.texts.append(text) }
            XCTFail("expected a failure")
        } catch { XCTAssertEqual(error as? HostedChatError, .provider) }
        let texts = await seen.texts
        XCTAssertEqual(texts, ["Partial"], "the person keeps what was already shown")
        XCTAssertEqual(BrokerStub.seen.count, 1)
    }

    func testRateLimitEventAndAStreamWithoutDoneBothFail() async {
        BrokerStub.replies = [(200, event("error", ["error_code": "RATE_LIMIT", "is_retryable": true]))]
        await assertFails(.rateLimited, tokens: Tokens(["token"]))
        BrokerStub.replies = [(200, event("delta", ["text": "cut off"]))]
        await assertFails(.provider, tokens: Tokens(["token"]))
    }

    func testParserHandlesCRLFCommentsAndMultilineData() throws {
        var parser = HostedChatEventParser()
        var events: [HostedChatEventParser.Event] = []
        let wire = ": keep-alive\r\n\r\nevent: delta\r\ndata: {\"text\":\r\ndata: \"a\\nb\"}\r\n\r\n" + done
        for byte in wire.utf8 { if let event = try parser.consume(byte) { events.append(event) } }
        XCTAssertEqual(events, [.delta("a\nb"), .done(HostedChatUsage(provider: "ollama", model: "kimi-k2", tokensIn: 12, tokensOut: 5))])
    }

    func testParserRejectsAMalformedDeltaAndAnOversizedEvent() {
        var parser = HostedChatEventParser()
        XCTAssertThrowsError(try "event: delta\ndata: {}\n\n".utf8.forEach { _ = try parser.consume($0) })
        var big = HostedChatEventParser()
        XCTAssertThrowsError(try ("data: " + String(repeating: "x", count: HostedChat.maxEventBytes + 1)).utf8.forEach { _ = try big.consume($0) })
    }

    func testBodyKeepsTheNewestTurnsWithinStikisLimits() throws {
        let many = (0..<(HostedChat.maxMessages + 11)).map { LocalChatMessage(role: $0 % 2 == 0 ? .user : .assistant, text: "turn \($0)") }
        let body = try HostedChatClient.body(messages: many, system: nil)
        let messages = try XCTUnwrap(body["messages"] as? [[String: String]])
        XCTAssertLessThanOrEqual(messages.count, HostedChat.maxMessages)
        XCTAssertEqual(messages.first?["role"], "user", "opens on the person's turn")
        XCTAssertEqual(messages.last?["content"], "turn \(HostedChat.maxMessages + 10)")

        let long = [LocalChatMessage(role: .user, text: "old"), LocalChatMessage(role: .assistant, text: String(repeating: "y", count: HostedChat.maxCharacters - 10)),
                    LocalChatMessage(role: .user, text: "newest question")]
        let trimmed = try XCTUnwrap(HostedChatClient.body(messages: long, system: nil)["messages"] as? [[String: String]])
        XCTAssertEqual(trimmed.map { $0["content"] }, ["newest question"])

        XCTAssertThrowsError(try HostedChatClient.body(messages: [LocalChatMessage(role: .assistant, text: "only me")], system: nil))
        XCTAssertThrowsError(try HostedChatClient.body(messages: [LocalChatMessage(role: .user, text: String(repeating: "z", count: HostedChat.maxCharacters + 1))], system: nil))
    }

    func testEveryErrorExplainsItselfInPlainEnglish() {
        let all: [HostedChatError] = [.signedOut, .notEntitled, .unavailable, .rateLimited, .provider, .tooLarge, .invalidResponse, .network]
        for error in all {
            let text = error.errorDescription ?? ""
            XCTAssertFalse(text.isEmpty)
            XCTAssertFalse(text.contains("Admin "), "say Administrator")
        }
        XCTAssertTrue(HostedChatError.notEntitled.errorDescription!.contains("Administrator"))
        XCTAssertTrue(HostedChatError.provider.errorDescription!.contains("Nothing was sent anywhere else"))
    }

    private func assertFails(_ expected: HostedChatError, tokens: Tokens, file: StaticString = #filePath, line: UInt = #line) async {
        do {
            _ = try await client.reply(messages: turns, system: nil, token: { await tokens.next($0) })
            XCTFail("expected \(expected)", file: file, line: line)
        } catch {
            XCTAssertEqual(error as? HostedChatError, expected, file: file, line: line)
        }
    }
}
