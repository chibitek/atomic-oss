import XCTest
@testable import CompanionCore

final class BotWorkModeTests: XCTestCase {
    func testPendingConfirmationDoesNotChangeDisplayedMode() throws {
        let response = Data(#"{"current":"ask","available":["ask","full"],"confirmation":{"nonce":"test-nonce","botId":"sample","mode":"full","expiresAt":999999}}"#.utf8)
        let status = try JSONDecoder().decode(BotWorkModeStatus.self, from: response)
        XCTAssertEqual(status.current, "ask")
        XCTAssertEqual(status.confirmation?.mode, "full")
        XCTAssertEqual(BotWorkModeOption.label(nil), "Mode unavailable")
        XCTAssertEqual(BotWorkModeOption.label("full"), "God Mode")
    }

    private func status(_ mode: String = "ask") throws -> BotWorkModeStatus {
        try JSONDecoder().decode(BotWorkModeStatus.self,
            from: Data("{\"current\":\"\(mode)\",\"available\":[\"ask\",\"full\"]}".utf8))
    }

    @MainActor
    func testFailedStatusCanRecoverOnNextRefresh() async throws {
        let state = BotWorkModeState()
        await state.refresh { throw URLError(.notConnectedToInternet) }
        XCTAssertNil(state.status)
        XCTAssertNotNil(state.error)
        let expected = try status()
        await state.refresh { expected }
        XCTAssertEqual(state.status?.available, ["ask", "full"])
        XCTAssertNil(state.error)
    }

    @MainActor
    func testOldResponseCannotReplaceAcceptedModeOrResetChat() async throws {
        let state = BotWorkModeState()
        let old = try status(), newer = try status("full")
        await state.refresh {
            state.accept(newer)
            return old
        }
        XCTAssertEqual(state.status?.current, "full")
        await state.refresh {
            state.reset()
            throw URLError(.timedOut)
        }
        XCTAssertNil(state.status)
        XCTAssertNil(state.error)
    }

    @MainActor
    func testCancellationDoesNotBecomeAnUnavailableMessage() async {
        let state = BotWorkModeState()
        await state.refresh { throw CancellationError() }
        XCTAssertNil(state.error)
        await state.refresh { throw URLError(.cancelled) }
        XCTAssertNil(state.error)
    }

    @MainActor
    func testFailuresHaveActionableCategoriesWithoutReflectingServerText() {
        let secret = "sensitive server detail"
        let codes = [401, 403, 404, 500]
        let messages = codes.map { BotWorkModeState.message(for: APIError.status(code: $0, message: secret)) }
        XCTAssertEqual(Set(messages).count, codes.count)
        XCTAssertTrue(messages[0].contains("Pair"))
        XCTAssertTrue(messages[1].contains("Administrator"))
        XCTAssertTrue(messages[2].contains("Update"))
        XCTAssertFalse(messages.joined().contains(secret))
        let decode = BotWorkModeState.message(for: APIError.transport("The computer sent something this app couldn't read."))
        XCTAssertTrue(decode.contains("unreadable"))
        XCTAssertNotEqual(decode, BotWorkModeState.message(for: URLError(.notConnectedToInternet)))
    }
}
