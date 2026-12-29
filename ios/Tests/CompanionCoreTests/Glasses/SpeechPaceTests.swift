import XCTest
@testable import CompanionCore

final class SpeechPaceTests: XCTestCase {
    /// Three frames, 60 ms of speech.
    private let packet = 163 * 3

    func testTwoSecondsGoAtOnceThenTwiceAsFastAsItPlays() {
        var pace = SpeechPace(), now = ContinuousClock.now
        let start = now
        var speech = 0.0, first = 0.0
        while speech < 30 {
            let wait = pace.wait(at: now)
            guard wait == .zero else {
                if first == 0 { first = speech }
                now += wait
                continue
            }
            pace.sent(packet, at: now)
            speech += 0.06
        }
        XCTAssertEqual(first, 2, accuracy: 0.1)
        XCTAssertEqual((now - start) / .seconds(1), 14, accuracy: 0.3)
    }

    func testAPauseLetsTwoSecondsGoAgain() {
        var pace = SpeechPace()
        let start = ContinuousClock.now
        while pace.wait(at: start) == .zero { pace.sent(packet, at: start) }
        let later = start + .seconds(5)
        pace.sent(packet, at: later)
        XCTAssertEqual(pace.wait(at: later), .zero)
    }
}
