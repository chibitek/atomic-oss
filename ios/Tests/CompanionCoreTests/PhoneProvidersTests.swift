import XCTest
@testable import CompanionCore

final class PhoneProvidersTests: XCTestCase {
    func testCatalogAndProtocolRequests() throws {
        XCTAssertEqual(PhoneProviderCatalog.bundled.providers.count, 20)
        let messages = [LocalChatMessage(role: .user, text: "Hello")]
        let minimax = try PhoneAPIClient.request(providerID: "minimaxPlan", model: "MiniMax-M3.1-Flash", key: "test-credential", messages: messages)
        XCTAssertEqual(minimax.url?.absoluteString, "https://api.minimax.io/v1/chat/completions")
        let meta = try PhoneAPIClient.request(providerID: "meta", model: "muse-wonder-1.0", key: "test-credential", messages: messages)
        XCTAssertEqual(meta.url?.absoluteString, "https://api.meta.ai/v1/chat/completions")
        XCTAssertEqual(meta.value(forHTTPHeaderField: "Authorization"), "Bearer test-credential")
        let claude = try PhoneAPIClient.request(providerID: "anthropic", model: "claude-opus-5-5", key: "test-credential", messages: messages)
        XCTAssertEqual(claude.url?.path, "/v1/messages")
        XCTAssertNil(claude.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(claude.value(forHTTPHeaderField: "x-api-key"), "test-credential")
        for (model, path) in [("gpt-6", "/responses"), ("qwen3.7", "/messages"), ("kimi-k3", "/chat/completions")] {
            let request = try PhoneAPIClient.request(providerID: "opencodeGo", model: model, key: "test-credential", messages: messages)
            XCTAssertTrue(request.url!.path.hasSuffix(path))
        }
        XCTAssertThrowsError(try PhoneAPIClient.request(providerID: "https://untrusted.example", model: "m", key: "test-credential", messages: messages))
        XCTAssertThrowsError(try PhoneAPIClient.request(providerID: "meta", model: "m", key: "bad\r\nheader", messages: messages))
        XCTAssertThrowsError(try PhoneAPIClient.request(providerID: "meta", model: "m", key: "test-credential", messages: [.init(role: .user, text: String(repeating: "x", count: 140_000))]))
    }

    func testTextProtocolsDoNotExposeReasoningOrErrorBodies() throws {
        for (format, body) in [
            ("chat", #"{"choices":[{"message":{"content":"Answer","reasoning_content":"private"}}]}"#),
            ("messages", #"{"content":[{"type":"thinking","thinking":"private"},{"type":"text","text":"Answer"}]}"#),
            ("responses", #"{"output":[{"type":"reasoning","content":[{"type":"output_text","text":"private"}]},{"type":"message","content":[{"type":"output_text","text":"Answer"}]}]}"#)
        ] {
            XCTAssertEqual(try PhoneAPIClient.text(from: Data(body.utf8), format: format), "Answer")
        }
        XCTAssertThrowsError(try PhoneAPIClient.text(from: Data(#"{"error":"credential"}"#.utf8), format: "chat"))
    }

    func testSwitchingProvidersKeepsThreadButRequiresBothAccounts() throws {
        var workspace = PhoneWorkspace()
        let thread = workspace.create()
        workspace.append(.init(role: .user, text: "Keep this history"), to: thread.id, account: nil)
        XCTAssertTrue(workspace.chooseModel("first", cloud: true, threadID: thread.id, account: "a", authorizedAccounts: ["a", "b"], providerID: "anthropic", cloudAccountID: "first"))
        XCTAssertTrue(workspace.chooseModel("second", cloud: true, threadID: thread.id, account: "b", authorizedAccounts: ["a", "b"], providerID: "meta", cloudAccountID: "second"))
        let restored = try JSONDecoder().decode(PhoneWorkspace.self, from: JSONEncoder().encode(workspace))
        XCTAssertEqual(restored.threads.count, 1)
        XCTAssertEqual(restored.thread(thread.id, account: nil, authorizedAccounts: ["a", "b"])?.log.messages.first?.text, "Keep this history")
        XCTAssertNil(restored.thread(thread.id, account: "a"))
        XCTAssertNil(restored.thread(thread.id, account: "b"))
        XCTAssertFalse(workspace.append(.init(role: .assistant, text: "Late response"), to: thread.id, account: "b"))
    }
}
