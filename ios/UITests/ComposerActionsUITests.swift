import XCTest

final class ComposerActionsUITests: XCTestCase {
    @MainActor
    func testHalfSheetExpandsAndHandsOffToThreads() {
        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        if app.buttons["whats-new-done"].waitForExistence(timeout: 5) { app.buttons["whats-new-done"].tap() }
        let more = app.buttons["More"]
        XCTAssertTrue(more.waitForExistence(timeout: 15))
        more.tap()
        let title = app.staticTexts["Add to conversation"]
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(title.frame.minY, app.frame.height * 0.4)
        let half = XCTAttachment(screenshot: app.screenshot()); half.name = "Composer half sheet"; half.lifetime = .keepAlways; add(half)
        let scroll = app.scrollViews["composer-actions-scroll"]
        scroll.swipeUp()
        XCTAssertLessThan(title.frame.minY, app.frame.height * 0.25)
        let full = XCTAttachment(screenshot: app.screenshot()); full.name = "Composer full sheet"; full.lifetime = .keepAlways; add(full)
        let threads = app.buttons["composer-action-tasks"]
        for _ in 0..<4 where !threads.isHittable { scroll.swipeUp() }
        XCTAssertTrue(threads.isHittable)
        threads.tap()
        XCTAssertFalse(title.waitForExistence(timeout: 2))
        XCTAssertTrue(app.navigationBars.matching(NSPredicate(format: "identifier CONTAINS[c] %@", "threads")).firstMatch.waitForExistence(timeout: 5))
    }
}
