import XCTest

final class GeneratedImageUITests: XCTestCase {
    @MainActor
    func testAgentImageLoadsAndOpensFullScreen() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = ["-store-preview", "-threads-preview", "-images-preview", "-wide-image-preview",
            "-atomic.primaryBot.introSeen", "YES", "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-atomic.primaryBot.introSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES"]
        app.launch()
        if app.buttons["Connect computer"].waitForExistence(timeout: 2) {
            app.terminate()
            app.launch()
        }
        app.openDevices()
        XCTAssertTrue(app.buttons["workspace-preview-current"].waitForExistence(timeout: 10))
        app.buttons["workspace-preview-current"].tap()
        let pepper = app.buttons["home.preview-pepper"]
        XCTAssertTrue(pepper.waitForExistence(timeout: 10))
        pepper.tap()
        // Threads live inside the chat: switch to Gmail from the title.
        let switcher = app.buttons["thread-switcher"]
        XCTAssertTrue(switcher.waitForExistence(timeout: 10))
        switcher.tap()
        let gmail = app.buttons["thread-preview-gmail"]
        XCTAssertTrue(gmail.waitForExistence(timeout: 5))
        gmail.tap()
        let image = app.buttons["Image: screenshot.png"]
        let appeared = image.waitForExistence(timeout: 5)
        record("Agent image in transcript", app)
        XCTAssertTrue(appeared)
        guard appeared else { return }
        let loaded = NSPredicate(format: "enabled == true AND value == %@", "Loaded")
        expectation(for: loaded, evaluatedWith: image)
        waitForExpectations(timeout: 10)
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        input.tap()
        input.typeText("We need to fix this because the conversation is cut off")
        for element in [image, input, switcher, app.buttons["header-threads"], app.buttons["Back"]] {
            XCTAssertGreaterThanOrEqual(element.frame.minX, app.frame.minX - 1)
            XCTAssertLessThanOrEqual(element.frame.maxX, app.frame.maxX + 1)
        }
        record("Image chat stays within screen with keyboard", app)
        image.tap()
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.otherElements["Image canvas"].waitForExistence(timeout: 10))
        record("Agent image full screen", app)
        app.buttons["Done"].tap()
        XCTAssertTrue(image.waitForExistence(timeout: 5))
    }

    @MainActor
    private func record(_ name: String, _ app: XCUIApplication) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
