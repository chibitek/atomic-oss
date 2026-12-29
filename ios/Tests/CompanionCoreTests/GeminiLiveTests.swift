import XCTest
@testable import CompanionCore

final class GeminiLiveTests: XCTestCase {
    func testDecodesStatusAndSession() throws {
        let statusData = Data(#"{"configured":true,"defaultModel":"gemini-live-duplex-1","models":["gemini-live-duplex-1","gemini-live-1"]}"#.utf8)
        let status = try JSONDecoder().decode(GeminiLiveStatus.self, from: statusData)
        XCTAssertTrue(status.configured)
        XCTAssertEqual(status.defaultModel, "gemini-live-duplex-1")
        XCTAssertEqual(status.models.count, 2)

        let sessionData = Data(#"{"interactionId":"int-1","authToken":"auth_tokens/tok-1","expiresAt":"2026-12-20T00:00:00Z","model":"gemini-live-duplex-1","webrtcUrl":"https://generativelanguage.googleapis.com/v1beta/interactions/int-1:webrtc","dataChannelLabel":"events","audioOnly":true,"store":false,"groundingEnabled":false}"#.utf8)
        let session = try JSONDecoder().decode(GeminiLiveSession.self, from: sessionData)
        XCTAssertEqual(session.interactionId, "int-1")
        XCTAssertEqual(session.authToken, "auth_tokens/tok-1")
        XCTAssertTrue(session.audioOnly)
        XCTAssertFalse(session.store)
    }

    func testDecodesDelegationAndControl() throws {
        let delegationData = Data(#"{"id":"del-1","botId":"bot-1","status":"completed","summary":"Done"}"#.utf8)
        let delegation = try JSONDecoder().decode(GeminiLiveDelegation.self, from: delegationData)
        XCTAssertEqual(delegation.id, "del-1")
        XCTAssertEqual(delegation.status, "completed")
        XCTAssertEqual(delegation.summary, "Done")

        let controlData = Data(#"{"ok":true,"action":"stop","interrupted":true}"#.utf8)
        let control = try JSONDecoder().decode(GeminiLiveControlResponse.self, from: controlData)
        XCTAssertTrue(control.ok)
        XCTAssertEqual(control.action, "stop")
        XCTAssertEqual(control.interrupted, true)
        XCTAssertEqual(DuplexVoiceProviderID.geminiLiveDuplex1.rawValue, "gemini-live-duplex-1")
        XCTAssertEqual(DuplexVoiceProviderID.fishAudioLive3.rawValue, "fish-audio-live-3")
    }
}
