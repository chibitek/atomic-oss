import XCTest

extension XCUIApplication {
    /// Opens the Devices sheet from Home's title. The phone workspace opens
    /// straight into its chat, so step back to Home first.
    func openDevices(file: StaticString = #filePath, line: UInt = #line) {
        let picker = buttons["workspace-picker"]
        if !picker.waitForExistence(timeout: 5), buttons["Back"].exists { buttons["Back"].tap() }
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "Home shows the device title", file: file, line: line)
        picker.tap()
    }
}

extension XCUIApplication {
    /// True once a workspace is on screen: Home's device title, or the phone
    /// workspace's chat it opens straight into.
    func waitForWorkspace(timeout: TimeInterval) -> Bool {
        let home = buttons["workspace-picker"]
        let chat = descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let either = NSPredicate { _, _ in home.exists || chat.exists }
        return XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: either, object: nil)], timeout: timeout) == .completed
    }
}
