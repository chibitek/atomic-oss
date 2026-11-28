import XCTest

@testable import CompanionCore

/// Where opening a bot lands, pinned against `shared/opening-thread.ts`
/// through one fixture both suites read (Fixtures/opening-thread.json). If
/// the phone and the Mac would open a bot on different conversations, this
/// is the test that says so.
final class OpeningThreadTests: XCTestCase {
    private struct Case: Decodable {
        let name: String
        let tasks: [BotTask]
        let expected: String?
    }

    private struct Fixture: Decodable {
        let cases: [Case]
    }

    func testEveryCaseAgreesWithTheDesktop() throws {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "opening-thread", withExtension: "json", subdirectory: "Fixtures"))
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        XCTAssertGreaterThanOrEqual(fixture.cases.count, 10)
        for testCase in fixture.cases {
            XCTAssertEqual(bot(testCase.tasks).openingThreadId, testCase.expected, testCase.name)
        }
    }

    func testABotWithoutATaskListOpensAsItStands() {
        var legacy = bot([])
        legacy.tasks = nil
        XCTAssertNil(legacy.openingThreadId)
    }

    func testTheHomeRowOpensTheConversationUsedMostRecently() {
        var used = BotTask(threadId: "used", title: "Used", createdAt: 1)
        used.updatedAt = 10
        used.usedAt = 50
        var busy = BotTask(threadId: "busy", title: "Busy", createdAt: 2)
        busy.updatedAt = 90
        var state = CompanionState()
        state.bots = [bot([busy, used], selected: "busy")]
        let entry = state.homeRoster().list[0]
        XCTAssertEqual(entry.latestThreadId, "busy")
        XCTAssertEqual(entry.chat.threadId, "used")
    }

    private func bot(_ tasks: [BotTask], selected: String = "selected") -> Bot {
        Bot(
            id: "a", threadId: selected, name: "Alpha", title: "Alpha",
            description: "", notifications: true, color: "green", unread: false,
            modelSelection: ModelSelection(instanceId: "engine", model: "default"),
            createdAt: 0, tasks: tasks
        )
    }
}
