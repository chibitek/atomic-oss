import XCTest
@testable import CompanionCore

final class EngineKeyRulesTests: XCTestCase {
    func testMatchesTheDesktopsChecks() {
        XCTAssertEqual(EngineKeyRules.validate("  Bearer sk-abc123456  "), .success("sk-abc123456"))
        XCTAssertEqual(EngineKeyRules.validate("bearer   olk_0123456789"), .success("olk_0123456789"))
        XCTAssertEqual(EngineKeyRules.validate("   "), .failure(.empty))
        XCTAssertEqual(EngineKeyRules.validate("sk abc 123456"), .failure(.spaces))
        XCTAssertEqual(EngineKeyRules.validate("short"), .failure(.short))
        XCTAssertEqual(EngineKeyRules.validate(String(repeating: "k", count: 513)), .failure(.long))
    }

    func testOnlyApiKeyTargetsAreChecked() {
        XCTAssertTrue(EngineKeyRules.appliesTo(target: "ollamaCloudApiKey"))
        XCTAssertTrue(EngineKeyRules.appliesTo(target: "xaiApiKey"))
        XCTAssertFalse(EngineKeyRules.appliesTo(target: "githubToken"))
        XCTAssertFalse(EngineKeyRules.appliesTo(target: nil))
    }

    func testTeamAndPersonalEntriesStaySeparate() {
        XCTAssertEqual(EngineKeyRules.scope(target: "ollamaCloudApiKey"), "team")
        XCTAssertEqual(EngineKeyRules.scope(target: "mistralApiKey"), "team")
        XCTAssertEqual(EngineKeyRules.scope(target: "instanceKeys.ollama-cloud-personal"), "personal")
        XCTAssertNil(EngineKeyRules.scope(target: "xaiApiKey"))
    }

    func testGetAKeyLinksMatchTheDesktopCard() {
        XCTAssertEqual(EngineKeyRules.keyURL(target: "ollamaCloudApiKey")?.absoluteString, "https://ollama.com/settings/keys")
        XCTAssertEqual(EngineKeyRules.keyURL(target: "mistralApiKey")?.absoluteString, "https://console.mistral.ai/api-keys")
        XCTAssertNil(EngineKeyRules.keyURL(target: "openaiCompatApiKey"))
        XCTAssertNil(EngineKeyRules.keyURL(target: nil))
    }
}
