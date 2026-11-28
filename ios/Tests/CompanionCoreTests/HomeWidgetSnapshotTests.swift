import XCTest
@testable import CompanionCore

final class HomeWidgetSnapshotTests: XCTestCase {
    // MARK: - Encode / decode

    func testRoundTripsThroughTheAppGroupEncoding() throws {
        let original = sample()
        let decoded = HomeWidgetSnapshot.decode(try original.encoded())
        XCTAssertEqual(decoded, original)
        XCTAssertEqual(decoded.pendingCount, 2)
        XCTAssertEqual(decoded.workingCount, 1)
        XCTAssertEqual(decoded.needsYouCount, 1)
        XCTAssertEqual(decoded.idleCount, 1)
    }

    func testDatesAreStoredAsEpochMilliseconds() throws {
        let json = try JSONSerialization.jsonObject(with: sample().encoded()) as? [String: Any]
        XCTAssertEqual(json?["generatedAt"] as? Double, 1_700_000_000_000)
        XCTAssertEqual(json?["version"] as? Int, HomeWidgetSnapshot.currentVersion)
    }

    func testMissingCorruptOrFutureSnapshotReadsAsUnpaired() throws {
        XCTAssertEqual(HomeWidgetSnapshot.decode(nil), .unpaired)
        XCTAssertEqual(HomeWidgetSnapshot.decode(Data("not json".utf8)), .unpaired)
        var future = try JSONSerialization.jsonObject(with: sample().encoded()) as! [String: Any]
        future["version"] = HomeWidgetSnapshot.currentVersion + 1
        XCTAssertEqual(HomeWidgetSnapshot.decode(try JSONSerialization.data(withJSONObject: future)), .unpaired)
        XCTAssertFalse(HomeWidgetSnapshot.unpaired.paired)
    }

    // MARK: - Approval guard

    func testAButtonOnlyAnswersTheExactRequestAndOptionItWasDrawnFor() {
        let snapshot = sample()
        XCTAssertTrue(snapshot.canAnswer(threadId: "t1", requestId: "r1", choice: "Allow", isPermission: true))
        XCTAssertFalse(snapshot.canAnswer(threadId: "t2", requestId: "r1", choice: "Allow", isPermission: true), "other thread")
        XCTAssertFalse(snapshot.canAnswer(threadId: "t1", requestId: "r9", choice: "Allow", isPermission: true), "stale request")
        XCTAssertFalse(snapshot.canAnswer(threadId: "t1", requestId: "r1", choice: "Always allow", isPermission: true), "option not offered")
        XCTAssertFalse(snapshot.canAnswer(threadId: "t1", requestId: "r1", choice: "Allow", isPermission: false), "kind changed")
        XCTAssertFalse(snapshot.canAnswer(threadId: "t2", requestId: "r2", choice: "main", isPermission: false), "open-chat-only card")
    }

    func testOnlyShortClosedChoicesBecomeButtons() {
        let allowDeny = OptionCard(title: "Run?", subtitle: "", options: ["Allow", "Deny"], requestId: "r", tool: "shell")
        XCTAssertEqual(HomeWidgetSnapshot.Approval.quickOptions(for: allowDeny), ["Allow", "Deny"])
        let many = OptionCard(title: "Pick", subtitle: "", options: ["A", "B", "C"], requestId: "r")
        XCTAssertEqual(HomeWidgetSnapshot.Approval.quickOptions(for: many), [])
        var answered = allowDeny
        answered.answered = "Allow"
        XCTAssertEqual(HomeWidgetSnapshot.Approval.quickOptions(for: answered), [])
    }

    // MARK: - Family / layout selection

    func testFamilyNamesMapOntoSizesWithoutLookingAtTheDevice() {
        XCTAssertEqual(HomeWidgetSize(familyName: "systemSmall"), .small)
        XCTAssertEqual(HomeWidgetSize(familyName: "systemMedium"), .medium)
        XCTAssertEqual(HomeWidgetSize(familyName: "systemLarge"), .large)
        XCTAssertEqual(HomeWidgetSize(familyName: "systemExtraLargePortrait"), .extraLargePortrait)
        XCTAssertEqual(HomeWidgetSize(familyName: "systemExtraLarge"), .unsupported)
        XCTAssertEqual(HomeWidgetSize(familyName: "accessoryCircular"), .unsupported)
    }

    func testSmallIsOneNumberWithNoButtons() {
        for layout in [HomeWidgetLayout.approvals(.small), .bots(.small), .approvals(.unsupported)] {
            XCTAssertEqual(layout.style, .count)
            XCTAssertFalse(layout.showsButtons)
            XCTAssertEqual(layout.maxApprovalRows + layout.maxBotRows, 0)
        }
    }

    func testRowsGrowWithSizeAndOnlyTheDashboardMixesBoth() {
        let approvals = HomeWidgetSize.allCases.filter { $0 != .unsupported }.map(HomeWidgetLayout.approvals)
        XCTAssertEqual(approvals.map(\.style), [.count, .row, .modules, .dashboard])
        XCTAssertEqual(approvals.map(\.maxApprovalRows), [0, 1, 3, 4])
        XCTAssertEqual(approvals.map(\.maxBotRows), [0, 0, 0, 6])
        let bots = HomeWidgetSize.allCases.filter { $0 != .unsupported }.map(HomeWidgetLayout.bots)
        XCTAssertEqual(bots.map(\.maxBotRows), [0, 3, 6, 10])
        XCTAssertEqual(bots.map(\.maxApprovalRows), [0, 0, 0, 3])
        XCTAssertTrue(HomeWidgetLayout.bots(.extraLargePortrait).showsButtons)
        XCTAssertEqual(HomeWidgetLayout.overflow(total: 7, shown: 3), 4)
        XCTAssertEqual(HomeWidgetLayout.overflow(total: 2, shown: 3), 0)
    }

    // MARK: - Deep links

    func testWidgetLinksOpenTheChatThroughTheNotificationTarget() {
        let url = HomeWidgetLink.url(botId: "pepper", threadId: "t 1")
        XCTAssertTrue(HomeWidgetLink.isWidgetLink(url))
        XCTAssertEqual(HomeWidgetLink.target(from: url), NotificationTarget(botId: "pepper", threadId: "t 1"))
        XCTAssertNil(HomeWidgetLink.target(from: HomeWidgetLink.url()))
        XCTAssertTrue(HomeWidgetLink.isWidgetLink(HomeWidgetLink.url()))
        XCTAssertFalse(HomeWidgetLink.isWidgetLink(URL(string: "chibi://pair?address=x")!), "pairing is untouched")
    }

    // MARK: - Fold from state

    func testFoldListsPendingApprovalsAndBotStatusFromRealState() {
        var pepper = bot("p", "Pepper", "p0")
        pepper.busy = false
        var scout = bot("s", "Scout", "s0")
        scout.busy = true
        var hidden = bot("h", "Hidden", "h0")
        hidden.hidden = true
        let idle = bot("q", "Quill", "q0")
        var state = CompanionState()
        state.bots = [idle, scout, pepper, hidden]
        var ask = Message(id: "ask", role: .bot, kind: .options, at: 2_000)
        ask.card = OptionCard(title: "Run shell?", subtitle: "ls", options: ["Allow", "Deny"], requestId: "r1", tool: "shell")
        var hiddenAsk = Message(id: "h", role: .bot, kind: .options, at: 3_000)
        hiddenAsk.card = OptionCard(title: "Hidden?", subtitle: "", options: ["Allow", "Deny"], requestId: "r2", tool: "shell")
        state.messages["p0"] = [ask]
        state.messages["h0"] = [hiddenAsk]

        let snapshot = state.homeWidgetSnapshot(paired: true, now: Date(timeIntervalSince1970: 10))
        XCTAssertEqual(snapshot.approvals.map(\.requestId), ["r1"])
        XCTAssertEqual(snapshot.approvals.first?.chatName, "Pepper")
        XCTAssertEqual(snapshot.approvals.first?.quickOptions, ["Allow", "Deny"])
        XCTAssertTrue(snapshot.approvals.first?.isPermission == true)
        XCTAssertEqual(snapshot.bots.map(\.id), ["p", "s", "q"], "needs you, working, idle; hidden left out")
        XCTAssertEqual(snapshot.bots.map(\.status), [.needsYou, .working, .idle])

        let unpaired = state.homeWidgetSnapshot(paired: false)
        XCTAssertFalse(unpaired.paired)
        XCTAssertTrue(unpaired.approvals.isEmpty && unpaired.bots.isEmpty)
        XCTAssertFalse(unpaired.hasWorkspace)
    }

    func testThisIPhoneShowsItsChatsWithoutAComputer() throws {
        var state = CompanionState()
        state.bots = [bot("iphone-chibi", "Chibi", "t1")]
        let snapshot = state.homeWidgetSnapshot(paired: false, onPhone: true, now: Date(timeIntervalSince1970: 1_763_000_000))
        XCTAssertFalse(snapshot.paired)
        XCTAssertTrue(snapshot.hasWorkspace, "This iPhone needs no computer")
        XCTAssertEqual(snapshot.bots.map(\.id), ["iphone-chibi"])
        XCTAssertEqual(HomeWidgetSnapshot.decode(try snapshot.encoded()), snapshot)

        // A snapshot from an older build has no onPhone field and still decodes.
        let legacy = try JSONSerialization.jsonObject(with: try sample().encoded()) as! [String: Any]
        XCTAssertNil(legacy["onPhone"])
        XCTAssertTrue(HomeWidgetSnapshot.decode(try sample().encoded()).paired)
    }

    // MARK: - Helpers

    private func sample() -> HomeWidgetSnapshot {
        HomeWidgetSnapshot(
            generatedAt: Date(timeIntervalSince1970: 1_700_000_000), paired: true,
            approvals: [
                .init(botId: "p", chatName: "Pepper", color: "purple", threadId: "t1", requestId: "r1",
                      title: "Run shell?", subtitle: "ls", quickOptions: ["Allow", "Deny"], isPermission: true,
                      at: Date(timeIntervalSince1970: 1_700_000_000)),
                .init(botId: "s", chatName: "Scout", color: "green", threadId: "t2", requestId: "r2",
                      title: "Which branch?", subtitle: "", quickOptions: [], isPermission: false,
                      at: Date(timeIntervalSince1970: 1_699_999_000)),
            ],
            bots: [
                .init(id: "p", threadId: "t1", name: "Pepper", color: "purple", status: .needsYou, line: "Waiting on you"),
                .init(id: "s", threadId: "t2", name: "Scout", color: "green", status: .working, line: "Reading"),
                .init(id: "q", threadId: "t3", name: "Quill", color: "pink", status: .idle, line: ""),
            ]
        )
    }

    private func bot(_ id: String, _ name: String, _ threadId: String) -> Bot {
        Bot(
            id: id, threadId: threadId, name: name, title: name,
            description: "", notifications: true, color: "green", unread: false,
            modelSelection: ModelSelection(instanceId: "engine", model: "default"),
            createdAt: 0, tasks: nil
        )
    }
}
