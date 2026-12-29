import XCTest
@testable import CompanionCore

final class BotWorkModeTests: XCTestCase {
    func testPendingConfirmationDoesNotChangeDisplayedMode() throws {
        let response = Data(#"{"current":"ask","available":["ask","full"],"confirmation":{"nonce":"test-nonce","botId":"sample","mode":"full","expiresAt":999999}}"#.utf8)
        let status = try JSONDecoder().decode(BotWorkModeStatus.self, from: response)
        XCTAssertEqual(status.current, "ask")
        XCTAssertEqual(status.confirmation?.mode, "full")
        XCTAssertEqual(BotWorkModeOption.label(nil), "Mode unavailable")
        XCTAssertEqual(BotWorkModeOption.label("full"), "Full access")
        XCTAssertTrue(BotWorkModeOption.isFullAccess(workMode: "full", approvalMode: "ask"))
        XCTAssertFalse(BotWorkModeOption.isFullAccess(workMode: "ask", approvalMode: "full"))
        XCTAssertFalse(BotWorkModeOption.isFullAccess(workMode: "full", approvalMode: "full", phoneWorkspace: true))
    }

    func testSessionGodModeFollowsTheThreadNotTheWorkspaceSwitch() {
        // Effective full from the server: on for this session.
        XCTAssertTrue(SessionGodMode.isOn(workMode: "full", approvalMode: "ask"))
        // Workspace GOD MODE on but this bot is not covered (server sends its own level).
        XCTAssertFalse(SessionGodMode.isOn(workMode: "ask", approvalMode: "full"))
        XCTAssertFalse(SessionGodMode.isOn(workMode: "plan", approvalMode: "ask"))
        // Older server without workMode: the thread's own level, never a workspace flag.
        XCTAssertTrue(SessionGodMode.isOn(workMode: nil, approvalMode: "full"))
        XCTAssertFalse(SessionGodMode.isOn(workMode: nil, approvalMode: "ask"))
        XCTAssertFalse(SessionGodMode.isOn(workMode: nil, approvalMode: nil))
        // On This iPhone, GOD MODE never runs.
        XCTAssertFalse(SessionGodMode.isOn(workMode: "full", approvalMode: "full", phoneWorkspace: true))
        XCTAssertEqual(SessionGodMode.label(isOn: true), "GOD MODE: On")
        XCTAssertEqual(SessionGodMode.label(isOn: false), "GOD MODE: Off")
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
        XCTAssertTrue(messages[1].contains("desktop app"))
        XCTAssertTrue(messages[2].contains("Update"))
        XCTAssertFalse(messages.joined().contains(secret))
        let decode = BotWorkModeState.message(for: APIError.transport("The computer sent something this app couldn't read."))
        XCTAssertTrue(decode.contains("Update Atomic on both devices"))
        XCTAssertNotEqual(decode, BotWorkModeState.message(for: URLError(.notConnectedToInternet)))
        // One short line each: a menu row truncates anything longer.
        for message in messages + [decode, BotWorkModeState.message(for: URLError(.notConnectedToInternet))] {
            XCTAssertLessThanOrEqual(message.count, 48, message)
            XCTAssertFalse(message.contains("\n"))
        }
    }
}
