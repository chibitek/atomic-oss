import Foundation
import XCTest
@testable import CompanionCore

final class EmojiCatalogTests: XCTestCase {
    func testSharedCatalogAndSkinToneFamilies() {
        XCTAssertEqual(EmojiCatalog.entries.count, 3963)
        XCTAssertEqual(EmojiCatalog.skinTones("👍").count, 6)
        XCTAssertEqual(EmojiCatalog.skinTones("👍🏽").count, 6)
        XCTAssertEqual(EmojiCatalog.skinTones("😂").count, 1)
        XCTAssertTrue(EmojiCatalog.contains("👨‍👩‍👧‍👦"))
        XCTAssertTrue(EmojiCatalog.contains("🧑🏽‍🚀"))
        XCTAssertFalse(EmojiCatalog.contains("hello"))
        XCTAssertFalse(EmojiCatalog.contains("👍👎"))
        XCTAssertTrue(EmojiCatalog.search("astronaut medium skin tone").contains { $0.emoji == "🧑🏽‍🚀" })
    }
    func testPhoneReactionsPersistAndRespectAccountScope() throws {
        var workspace = PhoneWorkspace()
        let thread = workspace.create(account: "alex@example.com")
        let message = LocalChatMessage(role: .user, text: "A real reaction test")
        workspace.append(message, to: thread.id, account: "alex@example.com")
        XCTAssertFalse(workspace.toggleReaction(threadID: thread.id, messageID: message.id, emoji: "👍🏽", account: nil))
        XCTAssertFalse(workspace.toggleReaction(threadID: thread.id, messageID: "missing", emoji: "👍🏽", account: "alex@example.com"))
        XCTAssertTrue(workspace.toggleReaction(threadID: thread.id, messageID: message.id, emoji: "👍🏽", account: "alex@example.com"))
        var restored = try JSONDecoder().decode(PhoneWorkspace.self, from: JSONEncoder().encode(workspace))
        XCTAssertEqual(restored.state(account: "alex@example.com").messages[thread.id]?.first?.reactions?.first?.emoji, "👍🏽")
        XCTAssertTrue(restored.toggleReaction(threadID: thread.id, messageID: message.id, emoji: "👍🏽", account: "alex@example.com"))
        XCTAssertNil(restored.state(account: "alex@example.com").messages[thread.id]?.first?.reactions)
    }
}
