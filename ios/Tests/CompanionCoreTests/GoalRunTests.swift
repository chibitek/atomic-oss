import XCTest
@testable import CompanionCore

final class GoalRunTests: XCTestCase {
    private func receipt(_ id: String, _ status: String) throws -> Message {
        let json = """
        {"id":"\(id)","role":"bot","kind":"goal.run","at":1,"goalRun":{"runId":"\(id)","goal":"Ship the release","status":"\(status)","coordinatorBotId":"bot-1","coordinatorName":"Sprout","turnCount":2,"maxTurns":10,"detail":"Paused by you. Tokens: 500.","startedAt":0}}
        """
        return try JSONDecoder().decode(Message.self, from: Data(json.utf8))
    }

    func testDecodesTheComputersGoalReceipt() throws {
        let message = try receipt("a", "limit-reached")
        XCTAssertEqual(message.kind, .goalRun)
        XCTAssertEqual(message.goalRun?.status, .limitReached)
        XCTAssertEqual(message.goalRun?.maxTurns, 10)
    }

    func testPinsTheNewestOpenGoal() throws {
        XCTAssertEqual(GoalRun.open(in: [try receipt("a", "stopped"), try receipt("b", "paused")])?.runId, "b")
        XCTAssertNil(GoalRun.open(in: [try receipt("a", "working"), try receipt("b", "completed")]))
        XCTAssertNil(GoalRun.open(in: [try receipt("a", "some-future-status")]))
    }

    func testElapsedMatchesTheDesktopTimer() {
        XCTAssertEqual(GoalRun.elapsed(Double((2 * 24 + 21) * 3600 + 60 + 27)), "2d 21h 1m 27s")
        XCTAssertEqual(GoalRun.elapsed(65), "1m 5s")
        XCTAssertEqual(GoalRun.elapsed(-3), "0s")
    }
}
