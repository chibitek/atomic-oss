import XCTest
@testable import CompanionCore

final class PhoneChatInstructionsTests: XCTestCase {
    func testCustomInstructionsAreIncludedAndTrimmed() {
        let text = PhoneChatInstructions.system(aboutMe: "  I run an IT company.  ", responseStyle: "Short answers.")
        XCTAssertTrue(text.contains("<about-the-person>\nI run an IT company.\n</about-the-person>"))
        XCTAssertTrue(text.contains("<how-to-respond>\nShort answers.\n</how-to-respond>"))
    }

    func testTheChatIsChibi() {
        XCTAssertTrue(PhoneChatInstructions.system().contains("You are Chibi"))
    }

    func testEmptyCustomInstructionsAreLeftOut() {
        let text = PhoneChatInstructions.system(aboutMe: "   ", responseStyle: nil)
        XCTAssertFalse(text.contains("about-the-person"))
        XCTAssertFalse(text.contains("how-to-respond"))
    }

    func testCustomInstructionsAreCapped() {
        let long = String(repeating: "a", count: PhoneChatInstructions.personalLimit + 500)
        let text = PhoneChatInstructions.system(aboutMe: long)
        XCTAssertTrue(text.contains(String(repeating: "a", count: PhoneChatInstructions.personalLimit)))
        XCTAssertFalse(text.contains(String(repeating: "a", count: PhoneChatInstructions.personalLimit + 1)))
    }
}
