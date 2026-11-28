import XCTest
@testable import CompanionCore

final class QuickDictationTests: XCTestCase {
    func testTheInAppChordIsTheDesktopsCommandD() {
        XCTAssertEqual(QuickDictationRules.desktopShortcutToken, "Mod+D")
        XCTAssertEqual(QuickDictationRules.shortcutChord, "command+d")
    }

    func testCommandDIsNotAnIPadSystemChordOrAnAppChord() {
        XCTAssertTrue(QuickDictationRules.isUsable(QuickDictationRules.shortcutChord))
        XCTAssertFalse(QuickDictationRules.isUsable("command+h"))
        XCTAssertFalse(QuickDictationRules.isUsable("Command + Space"))
        XCTAssertFalse(QuickDictationRules.isUsable("return"))
    }

    func testAQuickTakeGoesOnTheClipboardFoldedAndAnEmptyOneLeavesItAlone() {
        XCTAssertEqual(QuickDictationRules.clipboardText(transcript: "  hello\n  there  "), "hello there")
        XCTAssertNil(QuickDictationRules.clipboardText(transcript: " \n "))
    }
}
