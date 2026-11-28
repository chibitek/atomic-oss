import XCTest
@testable import CompanionCore

/// The phone's half of src/components/ProviderLogoAvatar.test.ts: which logo
/// each subscription bot wears, the monogram fallback, and the ring's states.
final class SubscriptionLogoTests: XCTestCase {
    private func bot(_ extra: String) throws -> Bot {
        let json = """
        {"id":"b1","threadId":"t1","name":"Claude (Personal)","title":"","description":"","notifications":true,
         "color":"orange","unread":false,"modelSelection":{"instanceId":"","model":""},"createdAt":1786742441013\(extra)}
        """
        return try JSONDecoder().decode(Bot.self, from: Data(json.utf8))
    }

    func testEachProviderMapsToItsOfficialLogo() {
        XCTAssertEqual(subscriptionProviderLogo("claude"), .official(asset: "ProviderLogoClaude"))
        XCTAssertEqual(subscriptionProviderLogo("chatgpt"), .official(asset: "ProviderLogoOpenAI"))
        XCTAssertEqual(subscriptionProviderLogo("gemini"), .official(asset: "ProviderLogoGemini"))
        XCTAssertEqual(subscriptionProviderLogo("grok"), .official(asset: "ProviderLogoGrok"))
        XCTAssertEqual(subscriptionProviderLogo("qwen"), .official(asset: "ProviderLogoQwen"))
        XCTAssertEqual(subscriptionProviderLogo("cursor"), .official(asset: "ProviderLogoCursor"))
        XCTAssertEqual(subscriptionProviderLogo("mistral"), .official(asset: "ProviderLogoMistral"))
    }

    func testKimiAndUnknownProvidersFallBackToAMonogram() {
        // Moonshot licenses the Kimi logo for editorial, non-commercial use only
        XCTAssertEqual(subscriptionProviderLogo("kimi"), .monogram("K"))
        // MiniMax and Z.ai publish no brand kit or logo terms
        XCTAssertEqual(subscriptionProviderLogo("minimax"), .monogram("M"))
        XCTAssertEqual(subscriptionProviderLogo("zai"), .monogram("Z"))
        XCTAssertEqual(subscriptionProviderLogo("perplexity"), .monogram("P"))
        XCTAssertEqual(subscriptionProviderLogo(""), .monogram("?"))
        XCTAssertEqual(subscriptionProviderLogo(nil), .monogram("?"))
    }

    func testRingActivityFollowsTheMascotState() {
        XCTAssertEqual(providerAvatarActivity(nil), .idle)
        XCTAssertEqual(providerAvatarActivity("happy"), .idle)
        XCTAssertEqual(providerAvatarActivity("working"), .thinking)
        XCTAssertEqual(providerAvatarActivity("thinking"), .thinking)
        XCTAssertEqual(providerAvatarActivity("sending"), .speaking)
        XCTAssertEqual(providerAvatarActivity("writing"), .speaking)
        XCTAssertEqual(ProviderAvatarActivity.thinking.period, 1.8)
    }

    func testDecodesTheSubscriptionAndPicksTheLogoOnlyWithoutAPictureOrMascot() throws {
        let plain = try bot(#","subscription":{"instanceId":"i1","provider":"claude","owner":"personal"}"#)
        XCTAssertEqual(plain.subscription?.owner, "personal")
        XCTAssertEqual(plain.subscriptionLogoProvider, "claude")

        let mascot = try bot(#","mascotBody":"cursor","subscription":{"instanceId":"i1","provider":"claude","owner":"company"}"#)
        XCTAssertNil(mascot.subscriptionLogoProvider)

        let picture = try bot(#","avatarUrl":"/api/attachments/a.png","subscription":{"provider":"grok"}"#)
        XCTAssertNil(picture.subscriptionLogoProvider)

        XCTAssertNil(try bot("").subscriptionLogoProvider)
        // a newer harness's shape never drops the bot
        XCTAssertNil(try bot(#","subscription":{"kind":"future"}"#).subscriptionLogoProvider)
    }
}
