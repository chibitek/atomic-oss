import XCTest
@testable import CompanionCore

final class PocketChibiTurnTests: XCTestCase {
    private let frame = Data([1, 2, 3])
    private func packet(_ turn: UInt16, _ index: Int, _ count: Int) -> PocketChibiTurn.Event {
        .audio(.init(turn: turn, index: index, frames: Array(repeating: frame, count: count)))
    }
    private func thinking(_ turn: UInt16 = 5) -> PocketChibiTurn {
        var machine = PocketChibiTurn()
        _ = machine.handle(.device(.pttDown(turn: turn)))
        _ = machine.handle(packet(turn, 0, 2))
        _ = machine.handle(.device(.pttUp(turn: turn, frames: 2)))
        _ = machine.handle(.transcript(turn: turn, text: "hi"))
        return machine
    }

    func testAWholeTurn() {
        var machine = PocketChibiTurn()
        XCTAssertEqual(machine.handle(.device(.pttDown(turn: 5))), [.startListening(turn: 5)])
        XCTAssertEqual(machine.handle(.device(.pttDown(turn: 5))), [], "a repeat does not restart it")
        XCTAssertEqual(machine.handle(packet(5, 0, 2)), [.hear(turn: 5, [frame, frame])])
        XCTAssertEqual(machine.handle(.device(.pttUp(turn: 5, frames: 2))), [.send(.thinking(turn: 5)), .endListening(turn: 5)])
        XCTAssertEqual(machine.handle(.transcript(turn: 5, text: " hi ")), [.send(.heard(turn: 5, text: "hi")), .ask(turn: 5, text: "hi")])
        XCTAssertEqual(machine.handle(.say(turn: 5, text: "Hello.")), [.send(.text(turn: 5, text: "Hello. ")), .speak(turn: 5, text: "Hello.")])
        XCTAssertEqual(machine.handle(.encoded(turn: 5, frames: [frame])), [.send(.speak(turn: 5)), .pump])
        XCTAssertNil(machine.nextPacket(limit: 500), "nothing before the first credit")
        XCTAssertEqual(machine.handle(.encoded(turn: 5, frames: [frame])), [.pump])
        XCTAssertEqual(machine.handle(.answered(turn: 5)), [.pump])
        XCTAssertEqual(machine.handle(.device(.credit(turn: 5, upto: 8))), [.pump])
        XCTAssertNotNil(machine.nextPacket(limit: 500))
        XCTAssertEqual(machine.finishIfDrained(), [.send(.speakEnd(turn: 5, frames: 2)), .send(.done(turn: 5)), .stop(turn: 5)])
        XCTAssertFalse(machine.isOpen(5))
        XCTAssertEqual(machine.finishIfDrained(), [])
    }

    func testReleaseBeforeTheLastFramesWaitsThenGoesOn() {
        var machine = PocketChibiTurn()
        _ = machine.handle(.device(.pttDown(turn: 1)))
        _ = machine.handle(packet(1, 0, 1))
        XCTAssertEqual(machine.handle(.device(.pttUp(turn: 1, frames: 3))), [.waitForFrames(turn: 1)])
        XCTAssertEqual(machine.handle(packet(1, 1, 2)), [.hear(turn: 1, [frame, frame]), .send(.thinking(turn: 1)), .endListening(turn: 1)])
        XCTAssertEqual(machine.handle(.drainElapsed(turn: 1)), [], "the timer is stale by now")

        _ = machine.handle(.device(.pttDown(turn: 2)))
        _ = machine.handle(.device(.pttUp(turn: 2, frames: 3)))
        XCTAssertEqual(machine.handle(.drainElapsed(turn: 1)), [])
        XCTAssertEqual(machine.handle(.drainElapsed(turn: 2)), [.send(.thinking(turn: 2)), .endListening(turn: 2)])
    }

    func testWordsStoppingEndsAQuestionInALoudRoom() {
        var machine = PocketChibiTurn()
        _ = machine.handle(.device(.pttDown(turn: 1)))
        XCTAssertEqual(machine.handle(.quiet(turn: 1, words: true)), [.send(.thinking(turn: 1)), .endListening(turn: 1)])
        XCTAssertEqual(machine.handle(.quiet(turn: 1, words: true)), [])
        XCTAssertEqual(machine.handle(packet(1, 0, 1)), [], "sound after the words is dropped")
        XCTAssertEqual(machine.handle(.device(.pttUp(turn: 1, frames: 9))), [])
        XCTAssertEqual(machine.handle(.transcript(turn: 1, text: "Hi")), [.send(.heard(turn: 1, text: "Hi")), .ask(turn: 1, text: "Hi")])

        _ = machine.handle(.device(.pttDown(turn: 2, wake: true)))
        XCTAssertEqual(machine.handle(.quiet(turn: 2, words: false)), [])
        XCTAssertEqual(machine.handle(.quiet(turn: 2, words: true)), [.endListening(turn: 2)])
    }

    func testANewPressEndsTheOldTurnAndItsLateResultsAreIgnored() {
        var machine = thinking(65535)
        XCTAssertEqual(machine.handle(.device(.pttDown(turn: 0))), [.stop(turn: 65535), .startListening(turn: 0)])
        for late: PocketChibiTurn.Event in [.say(turn: 65535, text: "x"), .encoded(turn: 65535, frames: [frame]), .answered(turn: 65535),
                                            .failed(turn: 65535, message: "x"), packet(65535, 2, 1), .device(.cancel(turn: 65535))] {
            XCTAssertEqual(machine.handle(late), [])
        }
        XCTAssertEqual(machine.phase, .hearing)
    }

    func testEndings() {
        var machine = thinking()
        XCTAssertEqual(machine.handle(.device(.cancel(turn: 5))), [.stop(turn: 5)])
        machine = thinking()
        XCTAssertEqual(machine.handle(.linkLost), [.stop(turn: 5)])
        XCTAssertEqual(machine.handle(.linkLost), [])
        machine = thinking()
        XCTAssertEqual(machine.handle(.failed(turn: 5, message: "No")), [.send(.error(turn: 5, text: "No")), .stop(turn: 5)])
        machine = thinking()
        XCTAssertEqual(machine.handle(.answered(turn: 5)), [.send(.done(turn: 5)), .stop(turn: 5)], "an answer with no audio")
        machine = PocketChibiTurn()
        _ = machine.handle(.device(.pttDown(turn: 9)))
        _ = machine.handle(.device(.pttUp(turn: 9, frames: 0)))
        XCTAssertEqual(machine.handle(.transcript(turn: 9, text: " ")), [.send(.done(turn: 9)), .stop(turn: 9)], "no words is not an error")
    }

    func testWordsAreShownWhileThePersonStillTalks() {
        var machine = PocketChibiTurn()
        _ = machine.handle(.device(.pttDown(turn: 4, wake: true)))
        XCTAssertEqual(machine.handle(.words(turn: 4, text: "Hey", invited: false)), [.send(.words(turn: 4, text: "Hey", called: false))])
        XCTAssertEqual(machine.handle(.words(turn: 4, text: "Hey Chibi, what", invited: false)), [.send(.words(turn: 4, text: "Hey Chibi, what", called: true))])
        XCTAssertEqual(machine.handle(.words(turn: 4, text: "Hey Chibi, what", invited: false)), [])
        _ = machine.handle(.device(.pttUp(turn: 4, frames: 0)))
        XCTAssertEqual(machine.handle(.words(turn: 4, text: "late", invited: false)), [])
        _ = machine.handle(.device(.pttDown(turn: 5)))
        XCTAssertEqual(machine.handle(.words(turn: 5, text: "What", invited: false)), [.send(.words(turn: 5, text: "What", called: true))])
        XCTAssertEqual(String(decoding: PocketChibiPhoneMessage.words(turn: 4, text: "Hi", called: true).encoded()[0], as: UTF8.self),
                       #"{"called":true,"t":"words","text":"Hi","turn":4}"#)
        XCTAssertLessThan(PocketChibiPhoneMessage.words(turn: 4, text: String(repeating: "a", count: 9000), called: true).encoded()[0].count, 300)
    }

    private func aside(_ turn: UInt16, _ text: String, invited: Bool = false, in machine: inout PocketChibiTurn) -> [PocketChibiTurn.Effect] {
        XCTAssertEqual(machine.handle(.device(.pttDown(turn: turn, wake: true))), [.startListening(turn: turn)])
        XCTAssertEqual(machine.handle(.device(.pttUp(turn: turn, frames: 0))), [.endListening(turn: turn)])
        return machine.handle(.transcript(turn: turn, text: text, invited: invited))
    }

    func testTalkThatIsNotForChibiLeavesTheAnswerAlone() {
        var machine = thinking()
        _ = machine.handle(.encoded(turn: 5, frames: [frame]))
        XCTAssertEqual(aside(6, "Did you feed the dog?", in: &machine), [.send(.done(turn: 6)), .stop(turn: 6)])
        XCTAssertEqual(machine.phase, .speaking)
        XCTAssertEqual(machine.turn, 5)
        XCTAssertEqual(machine.handle(.device(.credit(turn: 5, upto: 8))), [.pump])
        XCTAssertNotNil(machine.nextPacket(limit: 500))
        XCTAssertEqual(aside(7, "Hey Chibi, what time is it?", in: &machine),
                       [.send(.speakEnd(turn: 5, frames: 0)), .stop(turn: 5), .send(.heard(turn: 7, text: "what time is it?")), .ask(turn: 7, text: "what time is it?")])
        XCTAssertEqual(machine.handle(.say(turn: 5, text: "late")), [])
        XCTAssertEqual(aside(8, "Hey Chibi, stop.", in: &machine),
                       [.stop(turn: 7), .hush, .send(.heard(turn: 8, text: "Hey Chibi, stop.")), .send(.done(turn: 8)), .stop(turn: 8)])
        XCTAssertEqual(machine.phase, .idle)
    }

    func testCalledFirstAndAskedAfter() {
        var machine = PocketChibiTurn()
        _ = machine.handle(.device(.pttDown(turn: 65535, wake: true)))
        _ = machine.handle(.device(.pttUp(turn: 65535, frames: 0)))
        _ = machine.handle(.device(.pttDown(turn: 0, wake: true)))
        XCTAssertEqual(machine.handle(.transcript(turn: 65535, text: "Hey Chibi.")), [.send(.heard(turn: 65535, text: "Hey Chibi.")), .greet(turn: 65535)])
        XCTAssertTrue(machine.isOpen(0), "what follows is still being heard")
        XCTAssertEqual(machine.handle(packet(0, 0, 1)), [.hear(turn: 0, [frame])])
        _ = machine.handle(.device(.pttUp(turn: 0, frames: 1)))
        XCTAssertEqual(machine.handle(.transcript(turn: 0, text: "Any news?", invited: true)),
                       [.stop(turn: 65535), .send(.heard(turn: 0, text: "Any news?")), .ask(turn: 0, text: "Any news?")])
    }

    func testSpeechThatAnotherDeviceAnswersEndsHere() {
        var machine = speaking("It will be sunny.")
        _ = machine.handle(.device(.pttDown(turn: 6, wake: true)))
        XCTAssertEqual(machine.handle(.elsewhere(turn: 6)), [.send(.done(turn: 6)), .stop(turn: 6)])
        XCTAssertEqual(machine.phase, .speaking)
        XCTAssertEqual(machine.handle(.elsewhere(turn: 6)), [])
    }

    func testAsidesEnd() {
        var machine = PocketChibiTurn()
        for turn: UInt16 in [65535, 0, 1] { _ = machine.handle(.device(.pttDown(turn: turn, wake: true))) }
        XCTAssertEqual(machine.handle(.device(.cancel(turn: 0))), [.stop(turn: 65535), .stop(turn: 0)])
        XCTAssertTrue(machine.isOpen(1))
        XCTAssertEqual(machine.handle(.device(.pttDown(turn: 2))), [.stop(turn: 1), .startListening(turn: 2)])
        _ = machine.handle(.device(.pttDown(turn: 3, wake: true)))
        XCTAssertEqual(machine.handle(.linkLost), [.stop(turn: 2), .stop(turn: 3)])
    }

    /// An answer the person can hear, with everything sent when `sent`.
    private func speaking(_ text: String, sent: Bool = false) -> PocketChibiTurn {
        var machine = thinking()
        _ = machine.handle(.say(turn: 5, text: text))
        _ = machine.handle(.encoded(turn: 5, frames: [frame]))
        _ = machine.handle(.device(.metric(turn: 5, firstAudioMilliseconds: 900)))
        guard sent else { return machine }
        _ = machine.handle(.device(.credit(turn: 5, upto: 8)))
        XCTAssertNotNil(machine.nextPacket(limit: 500))
        XCTAssertTrue(machine.handle(.answered(turn: 5)).contains(.stop(turn: 5)))
        XCTAssertEqual(machine.phase, .idle)
        return machine
    }

    func testTalkingOverTheAnswerSilencesItBeforeTheyFinish() {
        var machine = speaking("It will be sunny in Miami today.")
        machine.anyTalkInterrupts = true
        _ = machine.handle(.device(.pttDown(turn: 6, wake: true)))
        XCTAssertEqual(machine.handle(.words(turn: 6, text: "No", invited: false)), [.send(.words(turn: 6, text: "No", called: false))])
        XCTAssertEqual(machine.handle(.words(turn: 6, text: "No, I meant", invited: false)),
                       [.send(.speakEnd(turn: 5, frames: 0)), .stop(turn: 5), .send(.words(turn: 6, text: "No, I meant", called: true))])
        XCTAssertEqual(machine.handle(.words(turn: 6, text: "No, I meant Boston", invited: false)), [.send(.words(turn: 6, text: "No, I meant Boston", called: true))])
        _ = machine.handle(.device(.pttUp(turn: 6, frames: 0)))
        XCTAssertEqual(machine.handle(.transcript(turn: 6, text: "No, I meant Boston.")),
                       [.send(.heard(turn: 6, text: "No, I meant Boston.")), .ask(turn: 6, text: "No, I meant Boston.")])
    }

    func testTheNameSilencesTheAnswerAtOnce() {
        var machine = speaking("It will be sunny.")
        _ = machine.handle(.device(.pttDown(turn: 6, wake: true)))
        XCTAssertEqual(machine.handle(.words(turn: 6, text: "Hey Chibi", invited: false)),
                       [.send(.speakEnd(turn: 5, frames: 0)), .stop(turn: 5), .send(.words(turn: 6, text: "Hey Chibi", called: true))])
    }

    func testStopAloneIsEnoughEvenAfterTheLastSoundWasSent() {
        var machine = speaking("It will be sunny.", sent: true)
        _ = machine.handle(.device(.pttDown(turn: 6, wake: true)))
        XCTAssertEqual(machine.handle(.words(turn: 6, text: "Stop.", invited: false)),
                       [.send(.speakEnd(turn: 5, frames: 0)), .send(.words(turn: 6, text: "Stop.", called: true))])
        _ = machine.handle(.device(.pttUp(turn: 6, frames: 0)))
        // The final transcript can lose the words.
        XCTAssertEqual(machine.handle(.transcript(turn: 6, text: "")), [.hush, .send(.heard(turn: 6, text: "Stop")), .send(.done(turn: 6)), .stop(turn: 6)])
    }

    func testOtherPeopleDoNotInterruptTheAnswer() {
        var machine = speaking("It will be sunny in Miami. The bus will stop there.")
        _ = machine.handle(.device(.pttDown(turn: 6, wake: true)))
        for text in ["Did you", "Did you feed the dog? Wait, no,", "Did you feed the dog? Wait, no, we have to stop at the store."] {
            XCTAssertEqual(machine.handle(.words(turn: 6, text: text, invited: false)), [.send(.words(turn: 6, text: text, called: false))])
        }
        _ = machine.handle(.device(.pttUp(turn: 6, frames: 0)))
        XCTAssertEqual(machine.handle(.transcript(turn: 6, text: "Did you feed the dog?")), [.send(.done(turn: 6)), .stop(turn: 6)])
        XCTAssertEqual(machine.phase, .speaking)
    }

    func testStopIsHeardBetweenOtherTalk() {
        var machine = speaking("It will be sunny in Miami.")
        _ = machine.handle(.device(.pttDown(turn: 6, wake: true)))
        _ = machine.handle(.words(turn: 6, text: "Did you feed the dog?", invited: false))
        XCTAssertEqual(machine.handle(.words(turn: 6, text: "Did you feed the dog? Stop", invited: false)).first, .send(.speakEnd(turn: 5, frames: 0)))
        _ = machine.handle(.device(.pttUp(turn: 6, frames: 0)))
        // What came with it is not a question.
        XCTAssertEqual(machine.handle(.transcript(turn: 6, text: "Did you feed the dog? Stop. What about Boston?")),
                       [.hush, .send(.heard(turn: 6, text: "Stop")), .send(.done(turn: 6)), .stop(turn: 6)])

        var again = speaking("It will be sunny in Miami.")
        _ = again.handle(.device(.pttDown(turn: 6, wake: true)))
        _ = again.handle(.words(turn: 6, text: "Yes. Stop stop", invited: false))
        _ = again.handle(.device(.pttUp(turn: 6, frames: 0)))
        XCTAssertEqual(again.handle(.transcript(turn: 6, text: "Yes. Stop, stop!")), [.hush, .send(.heard(turn: 6, text: "Stop")), .send(.done(turn: 6)), .stop(turn: 6)])
        XCTAssertFalse(PocketChibiInterruption.stops("Stop.", over: "He said: stop."), "Chibi's own voice")
        XCTAssertFalse(PocketChibiInterruption.stops("Stop. Hello", over: "", skipping: 1), "said before the answer")
        XCTAssertTrue(PocketChibiInterruption.stops("Wait", over: ""))
        XCTAssertTrue(PocketChibiInterruption.stops("그만", over: "오늘은 맑아요."))
        XCTAssertTrue(PocketChibiInterruption.stops("Dinner is ready. Be quiet.", over: ""))
    }

    func testChibisOwnVoiceDoesNotInterruptIt() {
        var machine = speaking("It will be sunny in Miami today.")
        machine.anyTalkInterrupts = true
        _ = machine.handle(.device(.pttDown(turn: 6, wake: true)))
        XCTAssertEqual(machine.handle(.words(turn: 6, text: "will be sunny in Miami", invited: false)),
                       [.send(.words(turn: 6, text: "will be sunny in Miami", called: false))])
        XCTAssertEqual(machine.phase, .speaking)
    }

    func testWordsFromBeforeTheAnswerDoNotCutItOff() {
        var machine = thinking()
        machine.anyTalkInterrupts = true
        _ = machine.handle(.device(.pttDown(turn: 6, wake: true)))
        _ = machine.handle(.words(turn: 6, text: "dinner is ready", invited: false))
        _ = machine.handle(.say(turn: 5, text: "It will be sunny."))
        _ = machine.handle(.encoded(turn: 5, frames: [frame]))
        _ = machine.handle(.device(.metric(turn: 5, firstAudioMilliseconds: 900)))
        XCTAssertEqual(machine.handle(.words(turn: 6, text: "Dinner is ready.", invited: false)), [.send(.words(turn: 6, text: "Dinner is ready.", called: false))])
        XCTAssertEqual(machine.handle(.words(turn: 6, text: "Dinner is ready. What about Boston", invited: false)).first, .send(.speakEnd(turn: 5, frames: 0)))
    }

    func testAfterTheAnswerTheNameIsNeededAgain() {
        var machine = speaking("It will be sunny.", sent: true)
        XCTAssertEqual(machine.handle(.device(.played(turn: 5))), [])
        XCTAssertEqual(aside(6, "Did you feed the dog?", in: &machine), [.send(.done(turn: 6)), .stop(turn: 6)])
    }

    func testInterruptionInOtherLanguages() {
        XCTAssertTrue(PocketChibiInterruption.interrupts("明日は?ボストン", over: "今日は晴れです。"))
        XCTAssertFalse(PocketChibiInterruption.interrupts("今日は晴れ", over: "今日は晴れです。"))
        XCTAssertTrue(PocketChibiInterruption.interrupts("그만", over: "오늘은 맑아요."))
        XCTAssertTrue(PocketChibiInterruption.interrupts("Cállate", over: "Hoy hace sol."))
        XCTAssertFalse(PocketChibiInterruption.interrupts("", over: "Hoy hace sol."))
    }
}
