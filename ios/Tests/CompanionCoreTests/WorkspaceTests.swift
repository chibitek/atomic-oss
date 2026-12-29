import XCTest
@testable import CompanionCore

final class WorkspaceTests: XCTestCase {
    private func bot(_ extra: String = "", tasks: String = "") throws -> Bot {
        try JSONDecoder().decode(Bot.self, from: Data("""
        {"id":"b1","threadId":"t1","name":"Scout","title":"","description":"","notifications":true,
         "color":"green","unread":false,"createdAt":1,
         "modelSelection":{"instanceId":"claude","model":"claude-opus-5","effort":"medium"}\(extra)
         \(tasks.isEmpty ? "" : ",\"tasks\":[\(tasks)]")}
        """.utf8))
    }

    private let report = Data("""
    {"models":[
      {"id":"opus-5","runs":[{"driverKind":"claudeAgent","model":"claude-opus-5"}],"modelClass":{"modelClass":"Plata"}},
      {"id":"flash","runs":[{"driverKind":"gemini","model":"gemini-flash-high","effort":"high"}],"modelClass":{"modelClass":"Añejo"}},
      {"id":"future","runs":[],"modelClass":{"modelClass":"Tequila"}},
      {"broken":true}
    ]}
    """.utf8)

    func testBuiltinChibiIsTheBotTheServerMarks() throws {
        XCTAssertTrue(try bot(#","builtin":"chibi","name":"Renamed""#).isBuiltinChibi)
        XCTAssertFalse(try bot().isBuiltinChibi)
    }

    func testChipNamesClassAndTheEffortTheBotAsksFor() throws {
        let lookup = ModelClassLookup(report: try JSONDecoder().decode(ModelClassesReport.self, from: report))
        let selection = ModelSelection(instanceId: "claude", model: "claude-opus-5", effort: "medium")
        XCTAssertEqual(lookup.chipLabel(driverKind: "claudeAgent", selection: selection), "Plata (Med)")
        XCTAssertEqual(lookup.chipLabel(driverKind: nil, selection: ModelSelection(instanceId: "x", model: "opus-5")), "Plata")
    }

    func testChipFallsBackToTheEffortTheModelIdNames() throws {
        let lookup = ModelClassLookup(report: try JSONDecoder().decode(ModelClassesReport.self, from: report))
        let selection = ModelSelection(instanceId: "g", model: "gemini-flash-high")
        XCTAssertEqual(lookup.chipLabel(driverKind: "gemini", selection: selection), "Añejo (High)")
    }

    func testUngradedModelsHaveNoChipExceptLocalOnesWhichAreAnejo() throws {
        let lookup = ModelClassLookup(report: try JSONDecoder().decode(ModelClassesReport.self, from: report))
        XCTAssertNil(lookup.chipLabel(driverKind: nil, selection: ModelSelection(instanceId: "x", model: "unknown")))
        XCTAssertNil(lookup.classOf(driverKind: nil, model: "future"), "a class this build does not know is skipped")
        XCTAssertEqual(lookup.classOf(driverKind: nil, model: "ollama::qwen3")?.modelClass, .anejo)
    }

    func testClassChoicesDoNotNeedTheCurrentModelToBeGraded() {
        let automatic = BotClassChoices(tierClass: .reposado, bot: EngineMode(kind: "tier"), options: [])
        XCTAssertEqual(automatic.effectiveClass(), .reposado)

        let chosen = BotClassChoices(tierClass: .reposado, bot: EngineMode(kind: "tier"),
                                     thread: EngineMode(kind: "class", modelClass: .plata), options: [])
        XCTAssertEqual(chosen.effectiveClass(), .plata)

        let pinned = BotClassChoices(tierClass: .reposado, bot: EngineMode(kind: "pinned"), options: [])
        XCTAssertEqual(pinned.effectiveClass(fallback: .anejo), .anejo)
    }

    func testCollaborationDefaultsOffAndTimedGoalDecodes() throws {
        let decoder = JSONDecoder()
        let old = try decoder.decode(ConfigStatus.self, from: Data("{}".utf8))
        XCTAssertNotEqual(old.features?.allBotCollaboration, true)
        let enabled = try decoder.decode(ConfigStatus.self, from: Data(#"{"features":{"allBotCollaboration":true}}"#.utf8))
        XCTAssertEqual(enabled.features?.allBotCollaboration, true)
        let run = try decoder.decode(GoalRun.self, from: Data(#"{"runId":"r","goal":"Review the release","status":"working","turnCount":1,"maxTurns":13,"startedAt":1,"godMode":{"endsAt":7200000}}"#.utf8))
        XCTAssertEqual(run.godMode?.endsAt, 7200000)
        XCTAssertEqual(run.goal, "Review the release")
    }

    func testGodModeIsAbsentOnOlderComputers() throws {
        let old = try JSONDecoder().decode(ConfigStatus.self, from: Data("{}".utf8))
        XCTAssertNil(old.godMode)
        let on = try JSONDecoder().decode(ConfigStatus.self, from: Data(#"{"godMode":{"enabled":true,"available":true}}"#.utf8))
        XCTAssertEqual(on.godMode?.enabled, true)
    }

    func testThreadReposOverrideTheBotsAndInheritWhenAbsent() throws {
        let repos = [LinkedRepo(id: "r1", name: "atomic"), LinkedRepo(id: "r2", name: "mochii")]
        let inherits = Chat.bot(try bot(#","repoIds":["r1","r2"]"#, tasks: #"{"threadId":"t1","title":"x","createdAt":1}"#))
        XCTAssertEqual(inherits.repoLabel(in: repos), "atomic +1")

        let own = Chat.bot(try bot(#","repoIds":["r1"]"#, tasks: #"{"threadId":"t1","title":"x","createdAt":1,"repoIds":["r2"]}"#))
        XCTAssertEqual(own.repoLabel(in: repos), "mochii")

        let cleared = Chat.bot(try bot(#","repoIds":["r1"]"#, tasks: #"{"threadId":"t1","title":"x","createdAt":1,"repoIds":[]}"#))
        XCTAssertNil(cleared.repoLabel(in: repos), "an empty own list means no repo, not the bot's")

        XCTAssertNil(Chat.bot(try bot()).repoLabel(in: repos))
        XCTAssertNil(RepoLinks.label(for: ["gone"], in: repos))
    }

    func testEngineFailoverClearsTheStreamAndRaisesTheBanner() throws {
        var state = CompanionState()
        let delta = try JSONDecoder().decode(Frame.self, from: Data("""
        {"kind":"runtime","event":{"type":"content.delta","threadId":"t1","delta":"half","streamKind":"assistant_text"}}
        """.utf8))
        state.apply(delta)
        let failover = try JSONDecoder().decode(Frame.self, from: Data("""
        {"kind":"runtime","event":{"type":"turn.engine_failover","threadId":"t1","reason":"usage_limited",
         "from":{"instanceId":"claude","model":"opus","label":"Claude · Opus 5"},
         "to":{"instanceId":"codex","model":"gpt","label":"Codex · GPT-6"},
         "toClass":"Plata","restingUntil":1790000000000,"attempt":1,"createdAt":"2026-09-26T20:00:00.000Z"}}
        """.utf8))
        state.apply(failover)

        XCTAssertNil(state.streaming["t1"])
        XCTAssertNil(state.payPerUseNotice, "an engine switch is not a pay-per-use episode")
        XCTAssertTrue(state.transcript(forThread: "t1").isEmpty, "nothing goes in the chat")
        let change = try XCTUnwrap(state.engineSwitches["t1"])
        XCTAssertEqual(change.from.label, "Claude · Opus 5")
        XCTAssertEqual(change.to.instanceId, "codex")
        XCTAssertEqual(change.toClass, .plata)
        XCTAssertEqual(change.reason, "usage_limited")
        XCTAssertEqual(change.restingUntil, 1_790_000_000_000)
        XCTAssertNotNil(change.at)
    }

    func testEngineSwitchBannerNamesTheNewEngineAndTheResetTime() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        let locale = Locale(identifier: "en_US")
        let now = Date(timeIntervalSince1970: 1_790_000_000) // a moment to count from
        let soon = (now.timeIntervalSince1970 + 2 * 3600) * 1000
        var change = EngineSwitch(threadId: "t1",
                                  from: .init(instanceId: "claude", model: "opus", label: "Claude · Opus 5"),
                                  to: .init(instanceId: "codex", model: "gpt", label: "Codex · GPT-6"),
                                  toClass: .plata, reason: "usage_limited", restingUntil: soon)
        let text = change.text(now: now, timeZone: zone, locale: locale).replacingOccurrences(of: "\u{202F}", with: " ")
        XCTAssertTrue(text.hasPrefix("Switched from Claude to Codex · GPT-6 (Plata). Claude resets at "), text)
        XCTAssertTrue(text.hasSuffix(" PM.") || text.hasSuffix(" AM."), text)

        change.reason = "auth_failed"
        XCTAssertEqual(change.text(now: now, timeZone: zone, locale: locale), "Switched from Claude to Codex · GPT-6 (Plata). Claude needs sign-in.")

        change.reason = "provider_error"
        change.restingUntil = (now.timeIntervalSince1970 - 60) * 1000
        XCTAssertEqual(change.text(now: now, timeZone: zone, locale: locale), "Switched from Claude to Codex · GPT-6 (Plata).", "a reset already past is not news")

        change.restingUntil = (now.timeIntervalSince1970 + 26 * 3600) * 1000
        XCTAssertTrue(change.text(now: now, timeZone: zone, locale: locale).contains("Claude is back tomorrow at "))
    }

    func testEngineSwitchBannerFadesAfterEightSeconds() {
        let at = Date(timeIntervalSince1970: 1_790_000_000)
        let change = EngineSwitch(threadId: "t1", from: .init(instanceId: "a", model: "m", label: "A"),
                                  to: .init(instanceId: "b", model: "m", label: "B"), reason: "stalled", restingUntil: 0, at: at)
        XCTAssertEqual(change.remaining(now: at), 8)
        XCTAssertEqual(change.remaining(now: at.addingTimeInterval(3)), 5)
        XCTAssertEqual(change.remaining(now: at.addingTimeInterval(60)), 0, "a chat opened later does not replay it")
    }

    // MARK: - Pay-per-use

    private func payPerUseFrame(_ episode: String) throws -> Frame {
        try JSONDecoder().decode(Frame.self, from: Data(#"{"kind":"engines.pay_per_use","seq":7,"episode":\#(episode)}"#.utf8))
    }

    func testPayPerUseFrameDecodes() throws {
        let frame = try payPerUseFrame(#"{"id":"ppu-1","startedAt":1790000000000,"resumesAt":1790003600000,"resumesLabel":"Claude","turns":2}"#)
        guard case let .payPerUse(episode) = frame else { return XCTFail("\(frame)") }
        XCTAssertEqual(episode, PayPerUseEpisode(id: "ppu-1", startedAt: 1_790_000_000_000, resumesAt: 1_790_003_600_000,
                                                 resumesLabel: "Claude", turns: 2))
        XCTAssertEqual(episode.resumesDate, Date(timeIntervalSince1970: 1_790_003_600))

        guard case .unknown(kind: "engines.pay_per_use") = try payPerUseFrame(#"{"startedAt":1}"#) else {
            return XCTFail("an unreadable episode is ignored, not fatal")
        }
    }

    func testPayPerUseNoticeShowsOncePerEpisodeAndClosesWithTheEpisode() {
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        let nowMs = now.timeIntervalSince1970 * 1000
        let episode = PayPerUseEpisode(id: "ppu-1", startedAt: nowMs, resumesAt: nowMs + 3_600_000, turns: 0)
        var state = CompanionState()

        state.apply(payPerUse: episode, now: now)
        XCTAssertEqual(state.payPerUseNotice, episode)

        state.dismissPayPerUseNotice()
        state.apply(payPerUse: episode, now: now)
        XCTAssertNil(state.payPerUseNotice, "a replay after a reconnect does not show it again")

        // A new episode shows; a pause for it (from any device) closes it.
        var next = episode
        next.id = "ppu-2"
        state.apply(payPerUse: next, now: now)
        XCTAssertEqual(state.payPerUseNotice?.id, "ppu-2")
        var paused = next
        paused.pausedUntil = nowMs + 3_600_000
        state.apply(payPerUse: paused, now: now)
        XCTAssertNil(state.payPerUseNotice)

        // An episode that is already paused, local or over never announces.
        for held in [
            PayPerUseEpisode(id: "ppu-3", startedAt: nowMs, pausedUntil: nowMs + 1),
            PayPerUseEpisode(id: "ppu-4", startedAt: nowMs, localUntil: nowMs + 1),
            PayPerUseEpisode(id: "ppu-5", startedAt: nowMs, endedAt: nowMs),
        ] {
            state.apply(payPerUse: held, now: now)
            XCTAssertNil(state.payPerUseNotice, held.id)
        }

        // Another episode's frame leaves the shown one alone.
        let shown = PayPerUseEpisode(id: "ppu-6", startedAt: nowMs)
        state.apply(payPerUse: shown, now: now)
        state.apply(payPerUse: PayPerUseEpisode(id: "ppu-1", startedAt: nowMs, endedAt: nowMs), now: now)
        XCTAssertEqual(state.payPerUseNotice, shown)
        var ended = shown
        ended.endedAt = nowMs
        state.apply(payPerUse: ended, now: now)
        XCTAssertNil(state.payPerUseNotice)
    }

    func testPayPerUseShownRoundTripsAndKeepsTheLastFifty() {
        var shown = PayPerUseShown()
        for index in 0..<60 { XCTAssertTrue(shown.claim("ppu-\(index)")) }
        XCTAssertEqual(shown.ids.count, 50)
        XCTAssertEqual(shown.ids.first, "ppu-59")
        XCTAssertFalse(shown.claim("ppu-59"))

        let restored = PayPerUseShown(json: shown.json)
        XCTAssertEqual(restored, shown)
        XCTAssertEqual(PayPerUseShown(json: "not json").ids, [])
    }

    func testPayPerUseWhenUsesCalendarDaysInTheZone() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        let locale = Locale(identifier: "en_US")
        // Wed Sep 30 2026, 9:00 AM in New York.
        let now = Date(timeIntervalSince1970: 1_790_773_200)
        let hour: TimeInterval = 3600
        func when(_ offset: TimeInterval) -> PayPerUseWhen {
            PayPerUseWhen(now.addingTimeInterval(offset), now: now, calendar: calendar, locale: locale)
        }
        func plain(_ text: String) -> String { text.replacingOccurrences(of: "\u{202F}", with: " ") }

        guard case let .today(time) = when(4 * hour) else { return XCTFail("\(when(4 * hour))") }
        XCTAssertEqual(plain(time), "1:00 PM")
        guard case .today = when(14.5 * hour), case .tomorrow = when(15.5 * hour) else {
            return XCTFail("midnight, not 24 hours, starts tomorrow")
        }
        guard case let .weekday(day, _) = when(2 * 24 * hour) else { return XCTFail("\(when(2 * 24 * hour))") }
        XCTAssertEqual(day, "Friday")
        guard case let .date(date, _) = when(7 * 24 * hour) else { return XCTFail("\(when(7 * 24 * hour))") }
        XCTAssertEqual(date, "Oct 7")
    }
}
