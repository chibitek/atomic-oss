import XCTest
@testable import CompanionCore

final class TimerCommandTests: XCTestCase {
    private struct Vectors: Decodable {
        struct Case: Decodable { let say: String; let means: Meaning? }
        struct Meaning: Decodable {
            let kind: String
            let durationMs: Double?
            let label, at, title, target: String?
            let named, all: Bool?
        }
        let now: String
        let cases: [Case]
    }

    private static func date(_ text: String) -> Date {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd'T'HH:mm"
        return formatter.date(from: text)!
    }
    private let now = TimerCommandTests.date("2026-12-27T14:00")

    private func command(_ meaning: Vectors.Meaning) -> TimerCommand? {
        let seconds = meaning.durationMs.map { $0 / 1_000 }
        let at = meaning.at.map(Self.date)
        let target = meaning.target.flatMap(TimerTarget.init)
        switch meaning.kind {
        case "timer": return .timer(duration: seconds!, label: meaning.label!)
        case "alarm": return .alarm(at: at!, label: meaning.label!)
        case "reminder": return .reminder(title: meaning.title!, at: at)
        case "query": return .query(target: target!, named: meaning.named!)
        case "cancel": return .cancel(target: target!, all: meaning.all!, label: meaning.label!, duration: seconds)
        case "silence": return .silence
        case "snooze": return .snooze(duration: seconds!)
        default: XCTFail("unknown kind \(meaning.kind)"); return nil
        }
    }

    func testEverySharedExample() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../shared/timer-commands.vectors.json").standardizedFileURL
        let vectors = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file))
        XCTAssertGreaterThan(vectors.cases.count, 90)
        for row in vectors.cases {
            XCTAssertEqual(TimerCommand.parse(row.say, now: Self.date(vectors.now)), row.means.flatMap(command), row.say)
        }
    }

    func testLongOrAwkwardTextIsQuick() {
        let started = Date()
        for text in ["set a " + String(repeating: "very ", count: 38) + "timer", "remind me to " + String(repeating: "at 3 ", count: 37), String(repeating: "a", count: 5_000)] {
            _ = TimerCommand.parse(text, now: now)
        }
        XCTAssertLessThan(Date().timeIntervalSince(started), 1)
    }

    func testDurationsAndTimesArePlain() {
        XCTAssertEqual(TimerCommand.spoken(duration: 660), "11 minutes")
        XCTAssertEqual(TimerCommand.spoken(duration: 3_661), "1 hour 1 minute 1 second")
        XCTAssertEqual(TimerCommand.spoken(time: Self.date("2026-12-27T19:00"), now: now), "7:00 PM")
        XCTAssertEqual(TimerCommand.spoken(time: Self.date("2026-12-28T07:00"), now: now), "tomorrow at 7:00 AM")
        XCTAssertEqual(TimerCommand.spoken(time: Self.date("2027-01-01T06:00"), now: now), "Friday at 6:00 AM")
        XCTAssertEqual(TimerCommand.spoken(time: Self.date("2027-01-20T06:00"), now: now), "January 20 at 6:00 AM")
    }

    // MARK: What a request does on this phone

    private func act(_ text: String, _ timers: [PhoneTimer] = [], alone: Bool = false) -> PhoneTimerAction? {
        TimerCommand.parse(text, now: now).flatMap { PhoneTimerAction.decide($0, book: PhoneTimerBook(timers), now: now, alone: alone) }
    }
    private func timer(_ minutes: Double, _ label: String = "", left: Double) -> PhoneTimer {
        PhoneTimer(kind: .timer, label: label, endsAt: now.addingTimeInterval(left), duration: minutes * 60)
    }

    func testStartsATimerAndSaysWhenItRings() {
        XCTAssertEqual(act("Set a timer for 11 minutes."), .start(kind: .timer, endsAt: now.addingTimeInterval(660), duration: 660, label: ""))
        var set = PhoneTimer(kind: .timer, label: "", endsAt: now.addingTimeInterval(660), duration: 660)
        XCTAssertEqual(PhoneTimerReply.started(set, now: now), "Timer set for 11 minutes. It rings at 2:11 PM.")
        set.ring = .notification
        XCTAssertEqual(PhoneTimerReply.started(set, now: now), "Timer set for 11 minutes. It rings at 2:11 PM as a notification.")
        XCTAssertEqual(PhoneTimerReply.started(PhoneTimer(kind: .alarm, label: "", endsAt: Self.date("2026-12-28T07:00")), now: now), "Alarm set for tomorrow at 7:00 AM.")
    }

    func testSaysWhatIsLeft() {
        XCTAssertEqual(act("how long is left", [timer(11, left: 603)]), .say("10 minutes 3 seconds left."))
        XCTAssertEqual(act("what are my timers", [timer(8, "pasta", left: 60), timer(11, left: 120)]), .say("Pasta: 1 minute left. 11 minute timer: 2 minutes left."))
    }

    func testCancelsTheRightOne() {
        let pasta = timer(8, "pasta", left: 60), tea = timer(3, "Tea", left: 90)
        XCTAssertEqual(act("cancel the timer", [pasta]), .stop([pasta.id], reply: "Timer cancelled."))
        XCTAssertEqual(act("cancel the tea timer", [pasta, tea]), .stop([tea.id], reply: "Timer cancelled."))
        XCTAssertEqual(act("cancel the 8 minute timer", [pasta, tea]), .stop([pasta.id], reply: "Timer cancelled."))
        XCTAssertEqual(act("cancel all timers", [pasta, tea]), .stop([pasta.id, tea.id], reply: "2 timers cancelled."))
        XCTAssertEqual(act("cancel the timer", [pasta, tea]), .say("Which one? Pasta: 1 minute left. Tea: 1 minute 30 seconds left. Say its name or length, or say cancel all."))
    }

    func testWhatIsNotAboutThisPhoneIsSentOn() {
        let running = timer(11, left: 60)
        XCTAssertNil(act("stop", [running]))
        XCTAssertNil(act("snooze", [running]))
        XCTAssertNil(act("how long is left"))
        XCTAssertNil(act("how long is left", alone: true))
        XCTAssertNil(act("cancel the timer"))
        XCTAssertEqual(act("cancel the timer", alone: true), .say("No timers are running."))
        XCTAssertEqual(act("do I have any alarms set", alone: true), .say("No alarms are set."))
    }

    func testStopAndSnoozeWhileRinging() {
        let ringing = timer(11, "Tea", left: -3)
        XCTAssertEqual(act("stop", [ringing]), .stop([ringing.id], reply: "Stopped."))
        XCTAssertEqual(act("snooze", [ringing]), .snooze([ringing.id], duration: 540, label: "Tea"))
    }

    func testForgetsWhatIsOver() {
        let kept = timer(5, left: 60), stopped = timer(5, left: 60)
        var rung = timer(5, left: -90)
        rung.ring = .notification
        var book = PhoneTimerBook([kept, stopped, rung])
        book.reconcile(alarms: [kept.id], now: now)
        XCTAssertEqual(book.timers, [kept])
    }
}
