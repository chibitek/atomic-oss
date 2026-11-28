import XCTest
@testable import CompanionCore

final class HomeRosterTests: XCTestCase {
    // MARK: - Ordering and pinned exclusion

    func testListIsNewestActivityFirstAcrossEachChatsThreads() {
        // Alpha's current thread is old, but a sibling moved most recently.
        let alpha = bot("a", "Alpha", "a0", tasks: [task("a0", "Old", stamp: 10), task("a1", "Fresh", stamp: 500)])
        let beta = bot("b", "Beta", "b0", tasks: [task("b0", "Middle", stamp: 300)])
        var state = CompanionState()
        state.bots = [beta, alpha]
        state.rooms = [room("r", "Launch", createdAt: 400)]

        let roster = state.homeRoster()
        XCTAssertEqual(roster.list.map(\.id), ["a", "r", "b"])
        XCTAssertEqual(roster.list.first?.lastActivity, 500)
    }

    func testChibiLeadsThePinnedRowThenPinsByPinTimeAndNeverRepeatInTheList() {
        var chibi = bot("chibi", "Chibi", "c0", tasks: [task("c0", "Plan", stamp: 1)])
        chibi.chiefOfStaff = true
        var early = bot("early", "Zed", "e0", tasks: [task("e0", "x", stamp: 900)])
        early.pinned = true
        early.pinnedAt = 100
        var late = bot("late", "Ann", "l0", tasks: [task("l0", "x", stamp: 5)])
        late.pinned = true
        late.pinnedAt = 200
        var pinnedRoom = room("room", "Crew", createdAt: 1)
        pinnedRoom.pinned = true
        pinnedRoom.pinnedAt = 150
        let plain = bot("plain", "Plain", "p0", tasks: [task("p0", "x", stamp: 50)])
        var state = CompanionState()
        state.bots = [late, plain, early, chibi]
        state.rooms = [pinnedRoom]

        let roster = state.homeRoster()
        XCTAssertEqual(roster.pinned.map(\.id), ["chibi", "early", "room", "late"])
        XCTAssertEqual(roster.list.map(\.id), ["plain"])
        XCTAssertTrue(Set(roster.pinned.map(\.id)).isDisjoint(with: roster.list.map(\.id)))
    }

    func testBuiltinChibiOutranksAnotherChiefOfStaff() {
        var chief = bot("chief", "Chief", "c0")
        chief.chiefOfStaff = true
        var chibi = bot("chibi", "Chibi", "k0")
        chibi.chiefOfStaff = true
        chibi.builtin = "chibi"
        chibi.section = "Ops"
        var state = CompanionState()
        state.bots = [chief, chibi]

        let roster = state.homeRoster()
        XCTAssertEqual(roster.pinned.map(\.id), ["chibi"])
        XCTAssertEqual(roster.list.map(\.id), ["chief"])
    }

    func testHiddenBotsAndRoutineRunsStayOut() {
        var hidden = bot("h", "Hidden", "h0", tasks: [task("h0", "x", stamp: 9)])
        hidden.hidden = true
        var run = task("a1", "Routine", stamp: 999, busy: true)
        run.routineRunId = "run-1"
        let alpha = bot("a", "Alpha", "a0", tasks: [task("a0", "Main", stamp: 10), run])
        var state = CompanionState()
        state.bots = [hidden, alpha]

        let roster = state.homeRoster()
        XCTAssertEqual(roster.all.map(\.id), ["a"])
        let entry = roster.list[0]
        XCTAssertEqual(entry.lastActivity, 10)
        XCTAssertEqual(entry.latestThreadId, "a0")
        XCTAssertFalse(entry.working)
    }

    // MARK: - Opening on the latest thread

    func testTapOpensTheBotOnTheConversationUsedMostRecently() {
        var used = task("a0", "Used", stamp: 10)
        used.createdAt = 1
        used.usedAt = 15
        var fresh = task("a1", "Fresh", stamp: 20)
        fresh.createdAt = 2
        let alpha = bot("a", "Alpha", "a1", tasks: [fresh, used])
        var state = CompanionState()
        state.bots = [alpha]

        let entry = state.homeRoster().list[0]
        XCTAssertEqual(entry.latestThreadId, "a1")
        XCTAssertEqual(entry.chat.threadId, "a0")
        XCTAssertEqual(entry.chat.id, "a")
    }

    func testUsedAtDecodesTolerantlyAndAMainThreadIdIsIgnored() throws {
        var used = task("a0", "Used", stamp: 10)
        used.usedAt = 30
        let alpha = bot("a", "Alpha", "a0", tasks: [task("a1", "Fresh", stamp: 20), used])
        let encoded = try JSONEncoder().encode(alpha)
        XCTAssertEqual(try JSONDecoder().decode(Bot.self, from: encoded).openingThreadId, "a0")

        var wire = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        wire["mainThreadId"] = "a0"
        var tasks = try XCTUnwrap(wire["tasks"] as? [[String: Any]])
        for index in tasks.indices { tasks[index].removeValue(forKey: "usedAt") }
        wire["tasks"] = tasks
        let older = try JSONDecoder().decode(Bot.self, from: JSONSerialization.data(withJSONObject: wire))
        XCTAssertNil(older.tasks?.first?.usedAt)
        XCTAssertEqual(older.openingThreadId, "a1")
    }

    func testLoadedMessagesCanMakeAThreadTheNewest() {
        let alpha = bot("a", "Alpha", "a0", tasks: [task("a0", "Old", stamp: 10), task("a1", "Fresh", stamp: 20)])
        var state = CompanionState()
        state.bots = [alpha]
        state.messages["a0"] = [text("m", "just now", at: 30)]

        let entry = state.homeRoster().list[0]
        XCTAssertEqual(entry.latestThreadId, "a0")
        XCTAssertEqual(entry.lastActivity, 30)
    }

    func testClosedAndArchivedThreadsCountOnlyWhileTheyNeedThePerson() {
        var archived = task("a1", "Archived", stamp: 500)
        archived.archivedAt = 1
        var closed = task("a2", "Closed", stamp: 400)
        closed.closedBy = ThreadCloser(botId: "b", name: "Beta", at: 400)
        let alpha = bot("a", "Alpha", "a0", tasks: [task("a0", "Main", stamp: 10), archived, closed])
        var state = CompanionState()
        state.bots = [alpha]
        XCTAssertEqual(state.homeRoster().list[0].latestThreadId, "a0")

        state.bots[0].tasks?[1].unread = true
        let entry = state.homeRoster().list[0]
        XCTAssertEqual(entry.latestThreadId, "a1")
        XCTAssertTrue(entry.unread)
    }

    // MARK: - Preview

    func testPreviewIsTheNewestMessageOfTheLatestThread() {
        let alpha = bot("a", "Alpha", "a0", tasks: [task("a0", "Old", stamp: 10), task("a1", "Fresh", stamp: 20)])
        var state = CompanionState()
        state.bots = [alpha]
        state.messages["a0"] = [text("m0", "older thread", at: 5)]
        state.messages["a1"] = [text("m1", "first", at: 15), text("m2", "latest reply", at: 20)]

        XCTAssertEqual(state.homeRoster().list[0].preview, "latest reply")
    }

    func testPreviewFallsBackToTheThreadTitleWhenItsTranscriptIsNotLoaded() {
        let alpha = bot("a", "Alpha", "a0", tasks: [task("a0", "Old", stamp: 10), task("a1", "Ship the site", stamp: 20)])
        var state = CompanionState()
        state.bots = [alpha]
        state.messages["a0"] = [text("m0", "older thread", at: 5)]

        XCTAssertEqual(state.homeRoster().list[0].preview, "Ship the site")
    }

    // MARK: - Unread, working, waiting

    func testUnreadWorkingAndWaitingAggregateAcrossThreads() {
        let alpha = bot("a", "Alpha", "a0", tasks: [
            task("a0", "Main", stamp: 30),
            task("a1", "Reply", stamp: 20, unread: true),
            task("a2", "Build", stamp: 10, busy: true, activity: "working"),
            task("a3", "Approve", stamp: 5, activity: "waiting-on-you"),
        ])
        let beta = bot("b", "Beta", "b0", tasks: [task("b0", "Quiet", stamp: 1)])
        var state = CompanionState()
        state.bots = [alpha, beta]

        let roster = state.homeRoster()
        let a = roster.list.first { $0.id == "a" }!
        let b = roster.list.first { $0.id == "b" }!
        XCTAssertTrue(a.unread)
        XCTAssertTrue(a.working)
        XCTAssertTrue(a.waiting)
        XCTAssertFalse(b.unread || b.working || b.waiting)
        XCTAssertEqual(roster.workingCount, 1)
    }

    func testAPendingApprovalInASiblingThreadIsWaiting() {
        let alpha = bot("a", "Alpha", "a0", tasks: [task("a0", "Main", stamp: 30), task("a1", "Side", stamp: 1)])
        var state = CompanionState()
        state.bots = [alpha]
        var approval = Message(id: "ask", role: .bot, kind: .options, at: 1)
        approval.card = OptionCard(title: "Approve?", subtitle: "", options: ["Allow", "Deny"], requestId: "req")
        state.messages["a1"] = [approval]

        XCTAssertTrue(state.homeRoster().list[0].waiting)
    }

    func testTeammateWaitIsNotWork() {
        var wait = task("a0", "Main", stamp: 1, busy: true, activity: "working")
        wait.waitingOnTeammate = true
        var state = CompanionState()
        state.bots = [bot("a", "Alpha", "a0", tasks: [wait])]
        XCTAssertFalse(state.homeRoster().list[0].working)
    }

    func testLegacyBotWithoutTasksUsesItsOwnFlags() {
        var legacy = bot("a", "Alpha", "a0", unread: true)
        legacy.busy = true
        var state = CompanionState()
        state.bots = [legacy]

        let entry = state.homeRoster().list[0]
        XCTAssertTrue(entry.unread)
        XCTAssertTrue(entry.working)
        XCTAssertEqual(entry.latestThreadId, "a0")
    }

    func testLegacyTaskListWithoutUnreadFlagsFallsBackToTheBotsFlag() {
        var alpha = bot("a", "Alpha", "a0", tasks: [task("a0", "Main", stamp: 1, unread: nil)], unread: true)
        var state = CompanionState()
        state.bots = [alpha]
        XCTAssertTrue(state.homeRoster().list[0].unread)
        alpha.unread = false
        state.bots = [alpha]
        XCTAssertFalse(state.homeRoster().list[0].unread)
    }

    func testRoomAggregatesItsThreads() {
        var crew = room("r", "Crew", createdAt: 1)
        crew.busyBotId = "a"
        crew.tasks = [task("r-thread", "Main", stamp: 5), task("r1", "Other", stamp: 40, unread: true)]
        var state = CompanionState()
        state.rooms = [crew]
        state.messages["r1"] = [text("m", "room news", at: 40)]

        let entry = state.homeRoster().list[0]
        XCTAssertTrue(entry.working)
        XCTAssertTrue(entry.unread)
        XCTAssertEqual(entry.lastActivity, 40)
        XCTAssertEqual(entry.preview, "room news")
        XCTAssertEqual(entry.latestThreadId, "r1")
    }

    func testLargeUnloadedRosterKeepsOrderingAndTitles() {
        var state = CompanionState()
        state.bots = (0..<80).map { index in
            let tasks = (0..<40).map { number in
                task("thread-\(index)-\(number)", "Conversation \(number)", stamp: Double(number))
            }
            return bot("sample-\(index)", "Sample Bot \(index)", tasks[0].threadId, tasks: tasks)
        }
        let start = Date()
        for _ in 0..<5 {
            let roster = state.homeRoster()
            XCTAssertEqual(roster.all.count, 80)
            XCTAssertTrue(roster.all.allSatisfy { $0.preview == "Conversation 39" })
            XCTAssertTrue(state.pendingApprovals.isEmpty)
        }
        let milliseconds = Date().timeIntervalSince(start) * 1000 / 5
        print("ROSTER_BENCH_MS \(milliseconds)")
        // Generous regression budget: the previous quadratic scan took over 2 seconds.
        XCTAssertLessThan(milliseconds, 500)
        XCTAssertEqual(state.visibleTranscript(forThread: "thread-0-0"), [])
        state.activeLeafIds["thread-0-0"] = "unloaded-leaf"
        XCTAssertEqual(state.visibleTranscript(forThread: "thread-0-0"), [])
    }

    // MARK: - Fixtures

    private func text(_ id: String, _ body: String, at: Double) -> Message {
        var message = Message(id: id, role: .bot, kind: .text, at: at)
        message.text = body
        return message
    }

    private func task(
        _ id: String, _ title: String, stamp: Double = 0,
        busy: Bool? = false, activity: String? = nil, unread: Bool? = false
    ) -> BotTask {
        var task = BotTask(threadId: id, title: title, createdAt: 0)
        task.busy = busy
        task.activity = activity
        task.unread = unread
        task.updatedAt = stamp
        return task
    }

    private func bot(
        _ id: String, _ name: String, _ threadId: String,
        tasks: [BotTask]? = nil, unread: Bool = false
    ) -> Bot {
        Bot(
            id: id, threadId: threadId, name: name, title: name,
            description: "", notifications: true, color: "green", unread: unread,
            modelSelection: ModelSelection(instanceId: "engine", model: "default"),
            createdAt: 0, tasks: tasks
        )
    }

    private func room(_ id: String, _ name: String, createdAt: Double) -> Room {
        Room(
            id: id, threadId: "\(id)-thread", name: name, memberIds: [],
            defaultResponder: GroupResponder(kind: "all"), bulletin: "", unread: false, createdAt: createdAt
        )
    }
}
