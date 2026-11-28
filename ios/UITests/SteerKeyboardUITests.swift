import XCTest

/// Held messages with Steer, the compact chip while typing, and the message
/// menu. Offline preview fleet (`-queued-preview` adds held words to the busy
/// preview bots); never connects to a person's workspace.
final class SteerKeyboardUITests: XCTestCase {
    @MainActor
    private func launch(_ extra: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = [
            "-store-preview", "-queued-preview", "-open-first", "-keep-last-workspace",
            "-atomic.lastWorkspaceIsPhone", "NO",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.prefs.islandIntro", "never",
            "-companion.onboarding.welcomeSeen", "YES",
            "-companion.onboarding.notificationsSeen", "YES",
            "-atomic.primaryBot.introSeen", "YES",
        ] + extra
        app.launch()
        return app
    }

    /// Screenshots go to the test attachments, and to SHOT_DIR when the run
    /// sets it (TEST_RUNNER_SHOT_DIR) so they can be shared as files.
    private func shot(_ name: String, _ app: XCUIApplication) {
        let screenshot = app.screenshot()
        let attachment = XCTAttachment(screenshot: screenshot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["SHOT_DIR"], !dir.isEmpty {
            let device = ProcessInfo.processInfo.environment["SIMULATOR_DEVICE_NAME"] ?? "device"
            let file = "\(device)-\(name)".replacingOccurrences(of: " ", with: "-").lowercased() + ".png"
            try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file))
        }
    }

    @MainActor
    func testQueuedMessagesShowSteerAndFoldIntoAChipWhileTyping() {
        let app = launch()
        let steer = app.buttons["steer-queued"]
        XCTAssertTrue(steer.waitForExistence(timeout: 15))
        XCTAssertEqual(steer.label, "Steer all 3 queued messages into the running turn now")
        XCTAssertEqual(app.buttons["send-message"].label, "Steer")
        shot("queued with steer", app)

        app.descendants(matching: .any).matching(identifier: "message-input").firstMatch.tap()
        let chip = app.buttons["queued-chip"]
        XCTAssertTrue(chip.waitForExistence(timeout: 5))
        XCTAssertFalse(steer.exists, "the list folds into the chip while typing")
        shot("keyboard up with queued chip", app)

        chip.tap()
        XCTAssertTrue(app.buttons["steer-queued"].waitForExistence(timeout: 5))
        shot("keyboard up with queue expanded", app)
    }

    @MainActor
    func testLongPressOnAMessageOpensTheMessageMenu() {
        let app = launch()
        let bubble = app.staticTexts["Checking in with Scout and Forge now."]
        XCTAssertTrue(bubble.waitForExistence(timeout: 15))
        // Let the chat finish opening; a press during the push animation is
        // dropped on a freshly booted simulator.
        XCTAssertTrue(app.buttons["steer-queued"].waitForExistence(timeout: 10))
        sleep(1)
        bubble.press(forDuration: 1.0)
        XCTAssertTrue(app.buttons["Reply"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Mark as Unread"].exists)
        XCTAssertTrue(app.buttons["Copy"].exists)
        XCTAssertTrue(app.buttons["Select Text"].exists)
        XCTAssertTrue(app.buttons["Copy Message ID"].exists)
        XCTAssertTrue(app.buttons["👍"].exists)
        XCTAssertTrue(app.buttons["More reactions"].exists)
        shot("message menu", app)

        app.buttons["Reply"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["replying-to"].waitForExistence(timeout: 5))
        shot("replying to", app)
    }
}
