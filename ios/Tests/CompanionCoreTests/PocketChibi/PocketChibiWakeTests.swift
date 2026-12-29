import XCTest
@testable import CompanionCore

final class PocketChibiWakeTests: XCTestCase {
    private func read(_ text: String, invited: Bool = false) -> PocketChibiWake? { PocketChibiWake.read(text, invited: invited) }

    func testTheNameIsFoundHoweverItIsSpelled() {
        for name in ["Hey Chibi", "hey, Chibi", "Hey, Chippy", "Hey Chibby", "Hey Chevy", "Hey Siby", "Hi Shibi", "Hey, she be", "Hey chi bi", "Hey CB", "Hey C.B.", "Hay Chebi", "Hola Chibi"] {
            XCTAssertEqual(read("\(name), what's due today?"), .question("what's due today?"), name)
        }
        XCTAssertEqual(read("Okay, let me check. Hey Chibi, close that task."), .question("close that task."))
        XCTAssertEqual(read("ヘイ、チビ、今日の予定は？"), .question("今日の予定は？"))
        XCTAssertEqual(read("헤이 치비, 오늘 일정 알려줘"), .question("오늘 일정 알려줘"))
        XCTAssertEqual(read("嘿，奇比，今天有什么安排？"), .question("今天有什么安排？"))
    }

    func testTheNameAloneCountsAtTheStart() {
        for name in ["Chibi", "Chippy", "Tibi", "Gibi", "Cheebee", "HeyChibi", "...Chibi"] {
            XCTAssertEqual(read("\(name), what's the weather today?"), .question("what's the weather today?"), name)
        }
        XCTAssertEqual(read("Chibi."), .called)
        XCTAssertEqual(read("Chibi?"), .called)
        for text in ["I love Chibi.", "Chibitek, call them", "Maybe.", "TV.", "GP, please"] { XCTAssertNil(read(text), text) }
    }

    func testARoughMatchIsEnoughRightAfterAGreeting() {
        for name in ["Hey TV", "Hey, GB", "Hey Chewie", "Hey Chewy", "Hey Jimmy", "Hey Debbie", "Hey Gibby", "Hey Chiba", "Hey Tivi", "Hey D.B."] {
            XCTAssertEqual(read("\(name), what's the weather?"), .question("what's the weather?"), name)
        }
        for text in ["Hey, give me a minute", "Hey, see my car?", "Hey, she may come", "Hey, do it", "Hey Jamie", "Hey Tina", "We watch TV", "And then hey Jimmy came"] {
            XCTAssertNil(read(text), text)
        }
    }

    func testTheNameIsFoundAfterOtherTalk() {
        XCTAssertEqual(read("It's still stuck. Hey TV, what's the weather?"), .question("what's the weather?"))
        for text in ["Chibi what's the weather?", "Chibi, what's the weather?"] { XCTAssertEqual(read(text), .question("what's the weather?"), text) }
        for text in ["Chibi sleeps a lot", "We watch TV. Hey, give me a minute", "I asked Chibi what's new"] { XCTAssertNil(read(text), text) }
    }

    func testIgnoredSpeechShowsOnlyHowItBegan() {
        XCTAssertEqual(PocketChibiWake.opening(of: "Hey cheese, what's the weather today?"), "Hey cheese, what's")
        XCTAssertEqual(PocketChibiWake.opening(of: "今日の天気はどうなっていますか"), "今日の天気は")
        XCTAssertNil(PocketChibiWake.opening(of: " "))
        XCTAssertEqual(PocketChibiWake.opening(of: "Dinner is ready. Hey cheese, what's the weather?"), "Hey cheese, what's")
        XCTAssertTrue(PocketChibiWake.greets("So, hey cheese"))
        XCTAssertFalse(PocketChibiWake.greets("They came"))
    }

    func testOtherTalkIsIgnored() {
        for text in ["What's due today?", "Chibi is a good dog", "Hey, what's up?", "They chippy", "Hey Steve, close it", "Hey Siri, call home", "Hey Chibitek team", "Hey chip in", "Hi Kevin", "Hey, keep it", "Hey, see beyond it", ""] {
            XCTAssertNil(read(text), text)
        }
    }

    func testCallingFirstAskingAfterAndStopping() {
        XCTAssertEqual(read("Hey Chibi."), .called)
        XCTAssertEqual(read("Hey Chibi?", invited: true), .called)
        XCTAssertEqual(read("What's due today?", invited: true), .question("What's due today?"))
        XCTAssertNil(read("...", invited: true))
        XCTAssertEqual(read("Hey Chibi, stop!"), .stop)
        XCTAssertEqual(read("Hey Chibi, stop the timer"), .question("stop the timer"))
    }

    func testAnAnswerCanBeRepliedToWithoutTheName() {
        let end = ContinuousClock.now
        var invitation = PocketChibiInvitation()
        XCTAssertFalse(invitation.covers(began: end, now: end))
        invitation.answered(at: end)
        // A reply that starts in time counts however long it takes to say.
        XCTAssertTrue(invitation.covers(began: end + .seconds(11), now: end + .seconds(30)))
        XCTAssertFalse(invitation.covers(began: end + .seconds(12), now: end + .seconds(13)))
        // Chibi's own voice, picked up while the answer was still playing.
        XCTAssertFalse(invitation.covers(began: end - .seconds(1), now: end + .seconds(1)))
        invitation.used()
        XCTAssertFalse(invitation.covers(began: end + .seconds(2), now: end + .seconds(3)))
    }

    func testTheNameAloneInvitesOneQuestion() {
        let now = ContinuousClock.now
        var invitation = PocketChibiInvitation()
        invitation.called(at: now)
        XCTAssertTrue(invitation.covers(began: now - .seconds(1), now: now + .seconds(11)))
        XCTAssertFalse(invitation.covers(began: now, now: now + .seconds(12)))
        invitation.called(at: now); invitation.used()
        XCTAssertFalse(invitation.covers(began: now, now: now + .seconds(1)))
    }

    func testAfterBeQuietOnlyTheNameIsAnInvitation() {
        let start = ContinuousClock.now
        var invitation = PocketChibiInvitation()
        invitation.hush()
        // The speaker reports its end after the person said "stop".
        invitation.answered(at: start)
        XCTAssertFalse(invitation.covers(began: start + .seconds(1), now: start + .seconds(2)))
        invitation.called(at: start + .seconds(5))
        XCTAssertTrue(invitation.covers(began: start + .seconds(6), now: start + .seconds(7)))
        invitation.used()
        invitation.answered(at: start + .seconds(20))
        XCTAssertTrue(invitation.covers(began: start + .seconds(21), now: start + .seconds(22)))
    }
}
