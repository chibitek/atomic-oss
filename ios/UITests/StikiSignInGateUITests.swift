import XCTest

/// A fresh install can use This iPhone without a chieOS account. Sign-in
/// remains optional in Settings and can be dismissed without losing chat.
final class StikiSignInGateUITests: XCTestCase {
    override func setUp() { continueAfterFailure = false }

    @MainActor
    func testPhoneChatWorksWithoutSignInAndOffersOptionalAccount() {
        let app = XCUIApplication()
        app.launchArguments = ["-companion.onboarding.welcomeSeen", "YES", "-atomic.lastWorkspaceIsPhone", "YES",
                               "-atomic.primaryBot.introSeen", "YES", "-atomic.whatsNew.lastSeen", "999",
                               "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let whatsNew = app.buttons["whats-new-done"]
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        let composer = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        if !composer.waitForExistence(timeout: 5) {
            XCTAssertTrue(app.buttons["workspace-picker"].waitForExistence(timeout: 10))
            app.buttons["create-menu"].tap()
            app.buttons["create-phone-thread"].tap()
        }
        XCTAssertTrue(composer.waitForExistence(timeout: 15), "phone chat must not wait for chieOS")
        XCTAssertFalse(app.buttons["stiki-signin-apple"].exists)
        let localChat = XCTAttachment(screenshot: app.screenshot())
        localChat.name = "Signed-out local chat"
        localChat.lifetime = .keepAlways
        add(localChat)
        app.buttons["Back"].tap()
        app.buttons["Settings"].firstMatch.tap()
        let signIn = app.buttons["stiki-signin-optional"]
        for _ in 0..<8 {
            if signIn.exists && signIn.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(signIn.isHittable)
        signIn.tap()
        let apple = app.buttons["stiki-signin-apple"]
        let google = app.buttons["stiki-signin-google"]
        let microsoft = app.buttons["stiki-signin-microsoft"]
        XCTAssertTrue(apple.waitForExistence(timeout: 5))
        XCTAssertTrue(google.exists && microsoft.exists)
        let optionalSignIn = XCTAttachment(screenshot: app.screenshot())
        optionalSignIn.name = "Optional chieOS sign-in"
        optionalSignIn.lifetime = .keepAlways
        add(optionalSignIn)
        XCTAssertEqual(apple.frame.size.height, google.frame.size.height, accuracy: 1)
        XCTAssertEqual(apple.frame.size.width, microsoft.frame.size.width, accuracy: 1)
        app.buttons["stiki-continue-without-signin"].tap()
        XCTAssertTrue(signIn.waitForExistence(timeout: 5), "local Settings remains usable after dismissing sign-in")
        XCTAssertFalse(apple.exists)
    }
}
