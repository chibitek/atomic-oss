import XCTest
@testable import CompanionCore

final class ReadyQueue30DayTests: XCTestCase {
    private let now: Double = 1_800_000_000_000
    private let day: Double = 86_400_000

    private func task(_ id: String, activity: String? = nil, ageDays: Double = 1, ready: Bool = false,
                      archived: Bool = false) -> BotTask {
        var t = BotTask(threadId: id, title: id, createdAt: now - 200 * day)
        t.activity = activity
        t.updatedAt = now - ageDays * day
        if ready { t.readyResult = ReadyResult(id: "r-\(id)", at: now - ageDays * day) }
        if archived { t.archivedAt = now }
        return t
    }
    private func bot() -> Bot { Bot(id: "b", threadId: "t", name: "Bot", title: "", description: "", notifications: true, color: "green",
                unread: false, modelSelection: ModelSelection(instanceId: "engine", model: "default"), createdAt: 1) }
    private func rows(_ tasks: [BotTask]) -> [(Bot, BotTask)] { tasks.map { (bot(), $0) } }

    func testBadgeTextCapsAtTen() {
        XCTAssertEqual(BadgeCount.text(0), "0")
        XCTAssertEqual(BadgeCount.text(10), "10")
        XCTAssertEqual(BadgeCount.text(11), "10+")
        XCTAssertEqual(BadgeCount.text(804), "10+")
        XCTAssertEqual(BadgeCount.text(-2), "0")
    }

    func testDispositions() {
        XCTAssertEqual(ReadyQueue30Day.disposition(of: task("a", ageDays: 30, ready: true), nowMillis: now), .keep)
        XCTAssertEqual(ReadyQueue30Day.disposition(of: task("b", ageDays: 31, ready: true), nowMillis: now), .autoClose)
        XCTAssertEqual(ReadyQueue30Day.disposition(of: task("c", activity: "waiting-on-you", ageDays: 45), nowMillis: now), .rollUp)
        XCTAssertEqual(ReadyQueue30Day.disposition(of: task("d", ageDays: 90), nowMillis: now), .keep)
        XCTAssertEqual(ReadyQueue30Day.disposition(of: task("e", ageDays: 90, ready: true, archived: true), nowMillis: now), .keep)
    }

    func testBadgeCountsWaitingAndReadyOnlyAndFoldsOlderIntoOne() {
        let all = rows([
            task("ready1", ageDays: 2, ready: true), task("ready2", ageDays: 9, ready: true),
            task("wait", activity: "waiting-on-you", ageDays: 1),
            task("idle"), task("archived", ageDays: 3, ready: true, archived: true),
            task("stale", ageDays: 40, ready: true),
            task("old1", activity: "waiting-on-you", ageDays: 40), task("old2", activity: "waiting-on-you", ageDays: 70),
        ])
        XCTAssertEqual(ReadyQueue30Day.badgeCount(all, nowMillis: now), 4)
        XCTAssertEqual(ReadyQueue30Day.queue(all, nowMillis: now).older.count, 2)
    }
}
