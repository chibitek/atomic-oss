import XCTest

final class ActivityVisibilityUITests: XCTestCase {
    @MainActor
    func testActivityAndReasoningAreHiddenButCanBeShown() {
        continueAfterFailure = false
        for detail in ["hidden", "full"] {
            let app = XCUIApplication()
            app.terminate()
            app.launchArguments = ["-store-preview", "-threads-preview", "-activity-preview",
                "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
                "-companion.prefs.activityDetail", detail,
                "-atomic.primaryBot.introSeen", "YES",
                "-companion.prefs.islandIntro", "never",
                "-companion.onboarding.welcomeSeen", "YES",
                "-companion.onboarding.notificationsSeen", "YES"]
            app.launch()
            // Match the existing remote fixture bootstrap: Xcode can first
            // foreground an unconfigured app after installation. Relaunch
            // only when the required fixture is absent; never skip assertions.
            if app.buttons["Connect computer"].waitForExistence(timeout: 2) {
                app.terminate()
                app.launch()
            }
            app.openDevices()
            XCTAssertTrue(app.buttons["workspace-preview-current"].waitForExistence(timeout: 10))
            app.buttons["workspace-preview-current"].tap()
            XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 5))
            app.buttons["home.preview-pepper"].tap()
            XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "message-input").firstMatch.waitForExistence(timeout: 5))
            let receipt = app.descendants(matching: .any).matching(identifier: "activity-receipt").firstMatch
            if detail == "full" {
                XCTAssertTrue(receipt.waitForExistence(timeout: 5))
                for _ in 0..<4 where !receipt.isHittable { app.swipeUp() }
            } else {
                XCTAssertFalse(receipt.exists)
                XCTAssertFalse(app.staticTexts["Background reasoning preview"].exists)
            }
            let shot = XCTAttachment(screenshot: app.screenshot())
            shot.name = "Remote chat activity \(detail)"
            shot.lifetime = .keepAlways
            add(shot)
        }
    }
}
