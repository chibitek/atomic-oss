import XCTest

/// Launch arguments seed only the previous seen preference. Notes and current
/// version always come from the installed app bundle, without production switches.
final class WhatsNewUITests: XCTestCase {
    @MainActor
    func testFreshInstallDoesNotInterruptSetup() {
        let app = XCUIApplication()
        app.launchArguments = ["-companion.onboarding.welcomeSeen", "NO",
                               "-atomic.whatsNew.lastSeen", "",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Meet Chibi"].waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["whats-new-done"].waitForExistence(timeout: 3))
        app.terminate()
        app.launchArguments = ["-companion.onboarding.welcomeSeen", "YES",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.waitForWorkspace(timeout: 20))
        XCTAssertFalse(app.buttons["whats-new-done"].waitForExistence(timeout: 3))
    }

    @MainActor
    func testUpdateAppearsExactlyOnce() {
        let app = XCUIApplication()
        app.launchArguments = ["-companion.onboarding.welcomeSeen", "YES",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        let normalArguments = app.launchArguments
        app.launchArguments += ["-atomic.whatsNew.lastSeen", "previous-build"]
        app.launch()
        let done = app.buttons["whats-new-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["whats-new-version"].label.hasPrefix("Version "))
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Included with Atomic '")).firstMatch.exists)
        app.launchArguments = normalArguments
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = "Installed update notes"
        attachment.lifetime = .keepAlways
        add(attachment)
        done.tap()
        XCTAssertFalse(done.waitForExistence(timeout: 2))
        app.terminate()
        app.launch()
        XCTAssertTrue(app.waitForWorkspace(timeout: 20))
        XCTAssertFalse(done.waitForExistence(timeout: 3))
    }

    @MainActor
    func testForceQuitAfterPresentationDoesNotRepeat() {
        let app = XCUIApplication()
        app.launchArguments = ["-companion.onboarding.welcomeSeen", "YES",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        let normalArguments = app.launchArguments
        app.launchArguments += ["-atomic.whatsNew.lastSeen", "previous-build"]
        app.launch()
        XCTAssertTrue(app.buttons["whats-new-done"].waitForExistence(timeout: 20))
        app.terminate()
        app.launchArguments = normalArguments
        app.launch()
        XCTAssertTrue(app.waitForWorkspace(timeout: 20))
        XCTAssertFalse(app.buttons["whats-new-done"].waitForExistence(timeout: 3))
    }
}
