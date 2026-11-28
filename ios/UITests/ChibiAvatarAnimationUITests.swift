import XCTest

/// Runs against the bundled StorePreview fleet, which pins Chibi (builtin
/// "chibi", busy: true) first: no paired computer, so nothing here reaches
/// anywhere real.
final class ChibiAvatarAnimationUITests: XCTestCase {
    /// Chibi's `animated` signal (its `busy` flag, same as every other bot)
    /// should route it to `AnimatedChibiMark`, not the static picture or the
    /// generic mascot. This only proves presence on screen; the pinned tile
    /// itself is still the rendered, real app view.
    @MainActor
    func testChibiPinnedTileRendersWhileBusy() {
        let app = launchPreview()

        // Scout's fixture approval card covers the home screen on first
        // launch; dismiss it so Chibi's tile is unobstructed for the shot.
        let deny = app.buttons["Deny"]
        if deny.waitForExistence(timeout: 5) {
            deny.tap()
        }

        let chibiTile = app.buttons["pinned.preview-chibi"]
        XCTAssertTrue(chibiTile.waitForExistence(timeout: 10))
        recordScreenshot("Chibi's pinned tile animating via AnimatedChibiMark", in: app)
    }

    @MainActor
    private func launchPreview() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = [
            "-store-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES",
            "-atomic.primaryBot.introSeen", "YES"
        ]
        app.launch()
        // The app opens in the phone workspace; the pinned fleet lives on
        // the preview computer, so switch there like the other remote suites.
        if app.buttons["Connect computer"].waitForExistence(timeout: 2) {
            app.terminate()
            app.launch()
        }
        app.openDevices()
        XCTAssertTrue(app.buttons["workspace-preview-current"].waitForExistence(timeout: 10))
        app.buttons["workspace-preview-current"].tap()
        XCTAssertTrue(app.buttons["pinned.preview-chibi"].waitForExistence(timeout: 10))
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
