import XCTest
@testable import CompanionCore

final class PhoneTimersTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func timer(_ label: String, _ seconds: Double) -> PhoneTimer {
        PhoneTimer(kind: .timer, label: label, endsAt: now.addingTimeInterval(seconds), duration: seconds)
    }

    func testLengthsAddUp() throws {
        let timer = try PhoneTimers.new(["minutes": .number(11)], now: now)
        XCTAssertEqual(timer.duration, 660)
        XCTAssertEqual(timer.endsAt, now.addingTimeInterval(660))
        XCTAssertEqual(try PhoneTimers.new(["hours": .number(1), "minutes": .number(5), "seconds": .number(30), "name": .string(" pasta\n sauce ")], now: now).label, "pasta sauce")
        XCTAssertEqual(try PhoneTimers.new(["minutes": .string("1.5"), "hours": .null], now: now).duration, 90)
        XCTAssertEqual(try PhoneTimers.new(["minutes": .number(90)], now: now).duration, 5400)
    }

    func testRefusesWhatIsNotATimer() {
        for wrong: [String: PhoneToolJSON] in [[:], ["minutes": .number(0)], ["minutes": .number(-5)], ["hours": .number(25)],
                                               ["hours": .number(24), "seconds": .number(1)], ["minutes": .string("soon")], ["seconds": .number(.infinity)]] {
            XCTAssertThrowsError(try PhoneTimers.new(wrong, now: now), "\(wrong)")
        }
    }

    func testStopFindsOneTimer() {
        let pasta = timer("Pasta", 60), eggs = timer("eggs", 60), plain = timer("", 60)
        let all = [pasta, eggs, plain]
        XCTAssertEqual(PhoneTimers.matching(["timer": .string("All")], in: all), all)
        XCTAssertEqual(PhoneTimers.matching(["timer": .string("pasta")], in: all), [pasta])
        XCTAssertEqual(PhoneTimers.matching(["timer": .string(plain.key.lowercased())], in: all), [plain])
        for none in ["", "tea"] { XCTAssertEqual(PhoneTimers.matching(["timer": .string(none)], in: all), []) }
        XCTAssertEqual(PhoneTimers.matching(["timer": .string("eggs")], in: [eggs, eggs]), [], "Two of the same name need an id")
    }

    func testToolsSayWhatIsRunning() {
        XCTAssertEqual(PhoneTimers.tools([], now: now).map(\.id), ["timer_set"])
        let timer = self.timer("tea", 240)
        let tools = PhoneTimers.tools([timer], now: now.addingTimeInterval(170))
        XCTAssertEqual(tools.map(\.id), ["timer_set", "timer_stop"])
        for tool in tools { XCTAssertTrue(tool.description.contains("id \(timer.key), \"tea\", 4 minutes, 1 minute 10 seconds left")) }
        XCTAssertTrue(PhoneTimers.list([timer], now: now.addingTimeInterval(240)).hasSuffix("finished"))
        XCTAssertEqual(PhoneTimers.length(3661), "1 hour 1 minute 1 second")
    }

    func testPocketChibiMessages() throws {
        let timer = self.timer("tea", 60)
        func sent(_ timers: [PhoneTimer], after: TimeInterval) -> String {
            String(decoding: PocketChibiPhoneMessage.timers(timers, now: now.addingTimeInterval(after)).encoded()[0], as: UTF8.self)
        }
        XCTAssertEqual(sent([timer], after: 10.5), #"{"t":"timers","timers":[{"id":"\#(timer.key)","left_ms":49500,"name":"tea"}]}"#)
        XCTAssertTrue(sent([timer], after: 90).contains(#""left_ms":0"#))
        XCTAssertEqual(sent([], after: 0), #"{"t":"timers","timers":[]}"#)
        let long = (0..<12).map { _ in self.timer(String(repeating: "\u{1F468}\u{200D}\u{1F469}", count: 20), 86400) }
        XCTAssertLessThan(sent(long, after: 0).utf8.count, PocketChibi.maxControlBytes)
        XCTAssertEqual(PocketChibiDeviceMessage.decode(Data(#"{"t":"timer_stop","id":"1A2B3C4D"}"#.utf8)), .timerStop(id: "1A2B3C4D"))
        XCTAssertNil(PocketChibiDeviceMessage.decode(Data(#"{"t":"timer_stop"}"#.utf8)))
    }
}
