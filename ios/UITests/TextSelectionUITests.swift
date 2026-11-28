import XCTest

/// Touch and hold on a reply opens the message menu (reactions, Reply,
/// Mark as Unread, Copy, Select Text, Copy Link, Copy Message ID); partial
/// selection lives in Select Text. Runs only against the bundled
/// SelectionPreview fleet, with no account or paired computer.
final class TextSelectionUITests: XCTestCase {
    @MainActor
    private func launch() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = [
            "-store-preview", "-selection-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES",
            "-atomic.primaryBot.introSeen", "YES"
        ]
        app.launch()
        if app.buttons["Connect computer"].exists { app.terminate(); app.launch() }
        app.openDevices()
        XCTAssertTrue(app.buttons["workspace-preview-current"].waitForExistence(timeout: 10))
        app.buttons["workspace-preview-current"].tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 10))
        app.buttons["home.preview-pepper"].tap()
        return app
    }

    private func shot(_ name: String, _ app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Touch and hold on a reply opens the message menu, not word
    /// selection: the menu was unreachable while the text took the press.
    @MainActor
    func testLongPressOnReplyOpensTheMessageMenu() {
        let app = launch()
        let reply = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Touch and hold")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        shot("Reply with links", app)
        reply.press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["Reply"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Mark as Unread"].exists)
        XCTAssertTrue(app.buttons["Copy"].exists)
        XCTAssertTrue(app.buttons["Select Text"].exists)
        XCTAssertTrue(app.buttons["Copy Message ID"].exists)
        XCTAssertTrue(app.buttons["More reactions"].exists)
        // Two web links in this reply: Copy Link lists them.
        XCTAssertTrue(app.buttons["Copy Link"].exists)
        XCTAssertFalse(app.menuItems["Look Up"].exists, "the system selection menu must not take the press")
        shot("Message menu", app)
    }

    /// Select Text keeps partial selection, with the system's own menu
    /// (Copy, Look Up, Translate), one tap from the message menu.
    @MainActor
    func testSelectTextOffersTheSystemSelectionMenu() {
        let app = launch()
        let reply = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "Touch and hold")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        reply.press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["Select Text"].waitForExistence(timeout: 5))
        app.buttons["Select Text"].tap()
        XCTAssertTrue(app.navigationBars["Select Text"].waitForExistence(timeout: 5))
        let text = app.textViews["select-text-view"]
        XCTAssertTrue(text.waitForExistence(timeout: 5))
        text.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.05)).press(forDuration: 1.2)
        XCTAssertTrue(app.menuItems["Copy"].waitForExistence(timeout: 5))
        shot("Select Text sheet with system menu", app)
    }
}
