// The shortcut bar on the phone's remote screen: actions map to the host's
// own keys, and latched modifiers ride along on the next key.
import XCTest
@testable import CompanionCore

final class RemoteShortcutsTests: XCTestCase {
    func testHostPlatformNames() {
        XCTAssertEqual(RemoteHostOS(platform: "darwin"), .macOS)
        XCTAssertEqual(RemoteHostOS(platform: "win32"), .windows)
        XCTAssertEqual(RemoteHostOS(platform: "linux"), .linux)
        XCTAssertEqual(RemoteHostOS(platform: nil), .macOS)
    }

    func testCommonActionsUseCmdOnAMacAndCtrlElsewhere() {
        let mac = RemoteShortcut.copy.keystroke(on: .macOS)
        XCTAssertEqual(mac, RemoteKeystroke(key: "c", modifiers: [.cmd]))
        XCTAssertEqual(RemoteShortcut.paste.keystroke(on: .windows), RemoteKeystroke(key: "v", modifiers: [.ctrl]))
        XCTAssertEqual(RemoteShortcut.undo.keystroke(on: .linux), RemoteKeystroke(key: "z", modifiers: [.ctrl]))
        XCTAssertEqual(RemoteShortcut.selectAll.keystroke(on: .macOS), RemoteKeystroke(key: "a", modifiers: [.cmd]))
    }

    func testAppSwitchIsCmdTabOnAMacAndAltTabElsewhere() {
        XCTAssertEqual(RemoteShortcut.appSwitch.keystroke(on: .macOS), RemoteKeystroke(key: "tab", modifiers: [.cmd]))
        XCTAssertEqual(RemoteShortcut.appSwitch.keystroke(on: .windows), RemoteKeystroke(key: "tab", modifiers: [.option]))
        XCTAssertEqual(RemoteModifier.option.title(on: .windows), "Alt")
        XCTAssertEqual(RemoteModifier.option.title(on: .macOS), "Option")
    }

    func testEveryKeyFitsTheHostSchema() {
        for os in [RemoteHostOS.macOS, .windows, .linux] {
            for shortcut in RemoteShortcut.allCases {
                let key = shortcut.keystroke(on: os).key
                XCTAssertNotNil(key.range(of: "^[a-z0-9]{1,12}$", options: .regularExpression), key)
            }
        }
    }

    func testInputBodyCarriesModifiersOnlyWhenThereAreSome() {
        let combo = RemoteKeystroke(key: "s", modifiers: [.shift, .cmd, .cmd]).input
        XCTAssertEqual(combo["type"] as? String, "key")
        XCTAssertEqual(combo["key"] as? String, "s")
        XCTAssertEqual(combo["modifiers"] as? [String], ["cmd", "shift"])
        XCTAssertNil(RemoteKeystroke(key: "escape").input["modifiers"])
    }

    func testAOnceLatchRidesTheNextKeyThenLetsGo() {
        var latch = RemoteModifierLatch()
        latch.toggle(.shift)
        XCTAssertEqual(latch.state(of: .shift), .once)
        XCTAssertEqual(latch.apply(to: RemoteShortcut.tab.keystroke(on: .macOS)), RemoteKeystroke(key: "tab", modifiers: [.shift]))
        XCTAssertEqual(latch.held, [])
        XCTAssertEqual(latch.apply(to: RemoteKeystroke(key: "tab")), RemoteKeystroke(key: "tab"))
    }

    func testALockedLatchStaysUntilTappedAgain() {
        var latch = RemoteModifierLatch()
        latch.toggle(.cmd)
        latch.toggle(.cmd)
        XCTAssertEqual(latch.state(of: .cmd), .locked)
        latch.toggle(.option)
        XCTAssertEqual(latch.apply(to: RemoteKeystroke(key: "left")), RemoteKeystroke(key: "left", modifiers: [.cmd, .option]))
        XCTAssertEqual(latch.held, [.cmd])
        latch.toggle(.cmd)
        XCTAssertEqual(latch.held, [])
    }

    func testLatchedModifiersAddToAShortcutsOwn() {
        var latch = RemoteModifierLatch()
        latch.toggle(.shift)
        // Shift + Switch app goes backwards through the apps.
        XCTAssertEqual(latch.apply(to: RemoteShortcut.appSwitch.keystroke(on: .macOS)),
                       RemoteKeystroke(key: "tab", modifiers: [.cmd, .shift]))
    }

    func testATypedLetterWithAModifierHeldIsACombo() {
        var latch = RemoteModifierLatch()
        XCTAssertNil(latch.keystroke(forTyped: "s"), "nothing held: type it")
        latch.toggle(.cmd)
        XCTAssertNil(latch.keystroke(forTyped: "hello"), "a word is typed")
        XCTAssertEqual(latch.held, [.cmd], "and leaves the latch alone")
        XCTAssertNil(latch.keystroke(forTyped: "é"))
        XCTAssertEqual(latch.keystroke(forTyped: "S"), RemoteKeystroke(key: "s", modifiers: [.cmd]))
        XCTAssertEqual(latch.held, [])
    }
}
