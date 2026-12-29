import XCTest

/// Runs against the bundled ThreadPreview fleet. The simulator may or may not
/// have Apple Intelligence, so each test follows what Settings reports.
final class OnDeviceIntelligenceUITests: XCTestCase {
    @MainActor
    func testSettingsShowsStatusAndQuickActionsFollowIt() {
        let app = launchPreview()
        app.buttons["Settings"].firstMatch.tap()

        let status = app.descendants(matching: .any).matching(identifier: "on-device-status").firstMatch
        for _ in 0..<6 where !status.exists { app.swipeUp() }
        XCTAssertTrue(status.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Apple Intelligence on this iPhone"].exists
                      || app.staticTexts["APPLE INTELLIGENCE ON THIS IPHONE"].exists)
        let ready = app.staticTexts["Ready"].exists
        recordScreenshot("Apple Intelligence settings", in: app)

        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 5))
        app.buttons["home.preview-pepper"].tap()
        let more = app.buttons["More"]
        XCTAssertTrue(more.waitForExistence(timeout: 10))
        more.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Photo Library")).firstMatch.waitForExistence(timeout: 5))
        let rewrite = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Rewrite")).firstMatch
        XCTAssertEqual(rewrite.exists, ready, "on-device actions show exactly when Apple Intelligence is ready")
        recordScreenshot("Plus menu", in: app)
        guard ready else { return }

        app.buttons["Close"].tap()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.tap()
        input.typeText("can u send me the report by tmrw thx")
        more.tap()
        XCTAssertTrue(rewrite.waitForExistence(timeout: 5))
        rewrite.tap()
        // A simulator reports the host's model as available but may fail to
        // generate. Either way the outcome is labelled and nothing is sent.
        let result = app.descendants(matching: .any).matching(identifier: "on-device-result").firstMatch
        let friendlyError = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Apple Intelligence")).firstMatch
        let deadline = Date().addingTimeInterval(90)
        while !result.exists && !friendlyError.exists && Date() < deadline { _ = result.waitForExistence(timeout: 1) }
        XCTAssertTrue(result.exists || friendlyError.exists, "a labelled result or a plain-language error")
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "operation couldn")).firstMatch.exists)
        XCTAssertFalse((input.value as? String ?? "").isEmpty, "the composer still holds text: nothing was sent")
        if result.exists { XCTAssertNotEqual(input.value as? String, "can u send me the report by tmrw thx") }
        recordScreenshot("Rewrite on this iPhone", in: app)
    }

    @MainActor
    private func launchPreview() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = [
            "-store-preview", "-threads-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-atomic.primaryBot.introSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launch()
        if app.buttons["Connect computer"].exists {
            app.terminate()
            app.launch()
        }
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 10))
        return app
    }

    @MainActor
    private func recordScreenshot(_ name: String, in app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
