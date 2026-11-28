import XCTest

/// Offline preview routes only. Never connects to a person's workspace.
final class DuoLayoutUITests: XCTestCase {
    @MainActor
    // Run with Device Hub set to Open (inside display).
    func testWideRosterAndShortcuts() {
        let app = launchPreview()
        XCTAssertTrue(app.buttons["duo-all"].waitForExistence(timeout: 10))
        app.buttons["home.preview-pepper"].tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].exists)
        // one tap opens the chat, and its row stays marked as the open one
        XCTAssertTrue(app.buttons["header-threads"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["home.preview-pepper"].isSelected)
        XCTAssertFalse(app.buttons["home.preview-scout"].isSelected)
        XCTAssertTrue(app.buttons["duo-computer"].exists)
        capture("wide-chat-and-roster", app)
        app.buttons["duo-tasks"].tap()
        XCTAssertTrue(app.buttons["thread-preview-icloud"].waitForExistence(timeout: 10))
        app.buttons["thread-preview-icloud"].tap()
        XCTAssertTrue(app.buttons["header-threads"].waitForExistence(timeout: 5))
        app.buttons["duo-needs-you"].tap()
        XCTAssertTrue(app.staticTexts["Needs you"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["update-preview-gmail"].exists)
        XCTAssertTrue(app.staticTexts["Nothing needs you"].exists)
        capture("wide-needs-you", app)
    }

    @MainActor
    // Run with Device Hub set to Closed (outside display).
    func testOutsideShortcuts() {
        let app = launchPreview()
        XCTAssertTrue(app.buttons["duo-all"].waitForExistence(timeout: 10))
        app.buttons["home.preview-pepper"].tap()
        XCTAssertTrue(app.buttons["duo-computer"].waitForExistence(timeout: 5))
        capture("duo-outside-chat", app)
        app.buttons["duo-new-chat"].tap()
        XCTAssertTrue(app.buttons["New group"].waitForExistence(timeout: 5))
        app.tap()
        app.buttons["duo-tasks"].tap()
        XCTAssertTrue(app.buttons["thread-preview-icloud"].waitForExistence(timeout: 5))
        app.buttons["thread-preview-icloud"].tap()
        app.buttons["duo-search"].tap()
        XCTAssertTrue(app.textFields["home-search"].waitForExistence(timeout: 5))
        app.buttons["duo-all"].tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].exists)
        capture("duo-outside-roster", app)
    }

    @MainActor
    // Run with Device Hub set to Closed (outside display).
    func testComputerFullScreenHidesTheBarsAndComesBack() {
        let app = launchPreview()
        app.buttons["home.preview-pepper"].tap()
        XCTAssertTrue(app.buttons["duo-computer"].waitForExistence(timeout: 5))
        app.buttons["duo-computer"].tap()
        let enter = app.buttons["computer-full-screen"]
        XCTAssertTrue(enter.waitForExistence(timeout: 5))
        capture("computer-windowed", app)
        enter.tap()
        let exit = app.buttons["computer-exit-full-screen"]
        XCTAssertTrue(exit.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["duo-all"].exists)
        capture("computer-full-screen", app)
        exit.tap()
        XCTAssertTrue(enter.waitForExistence(timeout: 5))
        XCTAssertFalse(exit.exists)
        XCTAssertTrue(app.buttons["duo-all"].exists)
    }

    @MainActor
    private func launchPreview() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = ["-store-preview", "-threads-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES",
            "-atomic.primaryBot.introSeen", "YES"]
        app.launch()
        app.openDevices()
        XCTAssertTrue(app.buttons["workspace-preview-current"].waitForExistence(timeout: 10))
        app.buttons["workspace-preview-current"].tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 10))
        return app
    }

    @MainActor
    private func capture(_ name: String, _ app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
