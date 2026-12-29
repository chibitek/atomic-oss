import XCTest

/// The standalone Apple Intelligence chat, reachable before any computer is
/// paired. Runs against a fixture `OnDeviceLanguageModel` (`-local-chat-preview`,
/// see `Session.init()` and `FixtureOnDeviceModel`), never real FoundationModels
/// or the simulator's own Apple Intelligence state or network access, so every
/// assertion here is deterministic regardless of what the host machine
/// supports.
final class LocalChatUITests: XCTestCase {
    @MainActor
    func testDevicesSheetPersistsPhoneNicknameAndResetsIt() throws {
        let app = launchPreview(reset: true)
        let picker = app.buttons["workspace-picker"]
        XCTAssertTrue(picker.waitForExistence(timeout: 10))
        picker.tap()
        XCTAssertTrue(app.buttons["phone-workspace"].waitForExistence(timeout: 5))
        app.buttons["phone-workspace"].press(forDuration: 1.0)
        app.buttons["Rename"].tap()
        let name = app.alerts.textFields.firstMatch
        name.tap()
        if let value = name.value as? String, !value.isEmpty, value != "Nickname" {
            name.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: value.count))
        }
        name.typeText("Pocket")
        app.alerts.buttons["Save"].tap()
        XCTAssertEqual(app.buttons["phone-workspace"].label, "Pocket")
        app.buttons["Done"].tap()
        XCTAssertEqual(picker.value as? String, "Pocket")
        app.terminate()
        app.launchArguments.append("-legacy-local-chat-preview")
        app.launch()
        XCTAssertTrue(picker.waitForExistence(timeout: 10))
        XCTAssertEqual(picker.value as? String, "Pocket")
        picker.tap()
        XCTAssertTrue(app.buttons["phone-workspace"].waitForExistence(timeout: 5))
        app.buttons["phone-workspace"].press(forDuration: 1.0)
        app.buttons["Rename"].tap()
        let savedName = app.alerts.textFields.firstMatch
        savedName.tap()
        savedName.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6))
        app.alerts.buttons["Save"].tap()
        app.buttons["Done"].tap()
        XCTAssertEqual(picker.value as? String, "This iPhone")
    }

    @MainActor
    func testFirstUseWizardEndsInPhoneChatWithoutPairing() throws {
        let app = launchPreview(reset: true, extraArguments: ["-phone-onboarding-reset"])
        XCTAssertTrue(app.staticTexts["Meet Chibi"].waitForExistence(timeout: 5))
        app.buttons["Continue"].tap()
        XCTAssertTrue(app.staticTexts["Choose how to chat"].waitForExistence(timeout: 5))
        app.buttons["On-device models"].tap()
        app.buttons["Continue"].tap()
        app.buttons["Start chatting"].tap()
        XCTAssertTrue(app.buttons["workspace-picker"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "local-chat-input").firstMatch.exists)
    }

    @MainActor
    func testSubscriptionChatIsReachableWithoutPairingAndExcludesLocalHistory() throws {
        let app = launchPreview(reset: true)
        let entry = try openLocalChat(in: app)
        entry.input.tap()
        entry.input.typeText("Keep this on my phone")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["Fixture reply."].waitForExistence(timeout: 5))
        app.buttons["Chat options"].tap()
        let cloud = app.buttons["Ollama"]
        XCTAssertTrue(cloud.waitForExistence(timeout: 5))
        cloud.tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "phone-chat-header").firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Connect Ollama"].exists)
        XCTAssertFalse(app.staticTexts["Keep this on my phone"].exists)
        XCTAssertFalse(app.staticTexts["Fixture reply."].exists)
        XCTAssertFalse(app.buttons["Send"].isEnabled)
    }

    @MainActor
    func testLocalModelDownloadsAreReachableWithoutPairing() throws {
        let app = launchPreview(reset: true)
        _ = try openLocalChat(in: app)
        app.buttons["More"].tap()
        app.buttons["Models"].tap()
        XCTAssertTrue(app.navigationBars["Local models"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Qwen 3 0.6B"].exists)
        XCTAssertTrue(app.buttons["Download"].firstMatch.exists)
    }

    @MainActor
    func testSendsAndReceivesAnAssistantReply() throws {
        let app = launchPreview(reset: true)
        let entry = try openLocalChat(in: app)

        entry.input.tap()
        entry.input.typeText("What is two plus two?")
        app.buttons["Send"].tap()

        let userMessage = app.descendants(matching: .any).matching(identifier: "local-chat-message-user").firstMatch
        XCTAssertTrue(userMessage.waitForExistence(timeout: 5), "the person's own message renders as a bubble")

        let assistantMessage = app.descendants(matching: .any).matching(identifier: "local-chat-message-assistant").firstMatch
        XCTAssertTrue(assistantMessage.waitForExistence(timeout: 5), "the fixture model's reply renders as a bubble")
        XCTAssertTrue(app.staticTexts["Fixture reply."].waitForExistence(timeout: 5))
        XCTAssertEqual(entry.input.value as? String, "", "the composer is cleared once sent")
        let localShot = XCTAttachment(screenshot: app.screenshot())
        localShot.name = "On-device chat"
        localShot.lifetime = .keepAlways
        add(localShot)
    }

    @MainActor
    func testPersistsAcrossRelaunch() throws {
        let app = launchPreview(reset: true)
        var entry = try openLocalChat(in: app)
        entry.input.tap()
        entry.input.typeText("Remember this, please.")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["Fixture reply."].waitForExistence(timeout: 5))

        app.terminate()
        let relaunched = launchPreview(reset: false)
        entry = try openLocalChat(in: relaunched)
        XCTAssertTrue(relaunched.descendants(matching: .any).matching(identifier: "local-chat-message-user").firstMatch.waitForExistence(timeout: 5),
                      "the earlier turn is still on disk after relaunch")
        XCTAssertTrue(relaunched.staticTexts["Fixture reply."].waitForExistence(timeout: 5))
    }

    @MainActor
    func testStopDiscardsTheReplyAndANewSendIsUnaffected() throws {
        let app = launchPreview(reset: true)
        let entry = try openLocalChat(in: app)

        entry.input.tap()
        entry.input.typeText("hold")
        app.buttons["Send"].tap()
        let stop = app.buttons["Stop"]
        XCTAssertTrue(stop.waitForExistence(timeout: 5), "the fixture model parks a \"hold\" request until explicitly released")
        stop.tap()

        // Stop only cancels the Task; it does not resume the fixture's held
        // continuation, so this old request genuinely remains pending, not
        // merely cancelled-but-already-exited. A later send must not be
        // disturbed when it eventually completes. See Session.sendLocalChat's
        // generation guard.
        entry.input.tap()
        entry.input.typeText("What is two plus two?")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.buttons["Stop"].waitForExistence(timeout: 5), "the new request is busy")

        app.buttons["local-chat-debug-release-held"].tap()
        // Fails here without Session.sendLocalChat's generation guard on its
        // `defer`: the old request's completion would otherwise clear busy
        // state out from under the new, still in-flight request.
        XCTAssertTrue(app.buttons["Stop"].exists, "the new request is still busy right after the stale one is released")

        XCTAssertTrue(app.staticTexts["Fixture reply."].waitForExistence(timeout: 5), "the new request's own reply lands")
        XCTAssertTrue(app.buttons["Send"].waitForExistence(timeout: 2), "busy clears once the new request actually finishes")
        // Count matches on the rendered text itself, not the bubble's
        // accessibility identifier: SwiftUI exposes more than one AX node
        // per bubble (container plus combined children), so counting by
        // identifier over-counts a single real bubble.
        XCTAssertEqual(app.staticTexts.matching(NSPredicate(format: "label == %@", "Fixture reply.")).count, 1,
                       "only the new request's reply is on screen, not a duplicate")
        // Fails here without the generation guard before Session.sendLocalChat
        // appends a reply: the stale request's own text would otherwise land.
        XCTAssertFalse(app.staticTexts["fixture: should have been cancelled"].exists, "no stale reply from the stopped request ever appeared")
    }

    @MainActor
    func testDisabledReplacementSendResetsStuckBusyState() throws {
        let app = launchPreview(reset: true)
        let entry = try openLocalChat(in: app)

        entry.input.tap()
        entry.input.typeText("hold")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.buttons["Stop"].waitForExistence(timeout: 5), "the first request is busy and held open")

        // In-process seam: the real composer disables Send whenever
        // on-device intelligence is off, so only a direct call into
        // Session.sendLocalChat (an XCUITest cannot reach across processes)
        // can exercise the early-exit this covers.
        app.buttons["local-chat-debug-send-while-disabled"].tap()

        // Fails here if sendLocalChat's `guard onDeviceEnabled else { ... }`
        // branch does not reset busy state itself: with no task started for
        // this generation, nothing else would ever clear it.
        XCTAssertTrue(app.buttons["Send"].waitForExistence(timeout: 5), "busy clears even though no task runs for the disabled replacement")
        XCTAssertTrue(app.staticTexts["Turned off in Atomic's settings."].waitForExistence(timeout: 5))
    }

    @MainActor
    func testGenerationFailureDoesNotEraseAnEarlierSaveFailure() throws {
        let app = launchPreview(reset: false, extraArguments: ["-local-chat-preview-save-fails"])
        let entry = try openLocalChat(in: app)

        entry.input.tap()
        entry.input.typeText("trigger error")
        app.buttons["Send"].tap()

        let error = app.descendants(matching: .any).matching(identifier: "local-chat-error").firstMatch
        XCTAssertTrue(error.waitForExistence(timeout: 5))
        // Fails here if Session.sendLocalChat's generation-failure `catch`
        // unconditionally overwrites localChatError: the save failure set
        // moments earlier in the same send would silently disappear.
        XCTAssertTrue(error.label.contains("Couldn't save this conversation on this iPhone"), "the save failure stays visible")
        XCTAssertTrue(error.label.contains("Apple Intelligence couldn't finish this"), "the generation failure is visible too")
    }

    @MainActor
    func testUnavailableShowsAPlainLanguageReasonAndDisablesTheComposer() throws {
        let app = launchPreview(reset: true, extraArguments: ["-local-chat-preview-unavailable"])
        let entry = try openLocalChat(in: app)

        XCTAssertTrue(app.staticTexts["Turn on Apple Intelligence in Settings > Apple Intelligence & Siri."].waitForExistence(timeout: 5))
        XCTAssertFalse(entry.input.isEnabled)
    }

    @MainActor
    func testPairedLaunchStillDefaultsToPhoneAndSettingsReachesLocalChat() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = [
            "-store-preview", "-threads-preview", "-local-chat-preview",
            "-companion.onboarding.welcomeSeen", "YES",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.onboarding.notificationsSeen", "YES"
        ]
        app.launchArguments.append("-legacy-local-chat-preview")
        app.launch()
        XCTAssertTrue(app.buttons["workspace-picker"].waitForExistence(timeout: 10), "a paired launch still starts on this iPhone")

        app.buttons["Settings"].firstMatch.tap()
        let link = app.descendants(matching: .any).matching(identifier: "local-chat-link").firstMatch
        for _ in 0..<6 where !link.exists { app.swipeUp() }
        XCTAssertTrue(link.waitForExistence(timeout: 5), "the paired side has its own way in, not just .unpairedHome's entry point")
        link.tap()

        let input = app.descendants(matching: .any).matching(identifier: "local-chat-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        // Availability refresh is asynchronous when the destination appears.
        // An existing field can still be disabled until the fixture is ready.
        let ready = expectation(for: NSPredicate(format: "enabled == true AND hittable == true"), evaluatedWith: input)
        wait(for: [ready], timeout: 5)
        input.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        input.typeText("What is two plus two?")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["Fixture reply."].waitForExistence(timeout: 5), "the same fixture-backed chat works when paired")
    }

    @MainActor
    func testCloudHistoryAndDraftSurviveRelaunchAndNewConversationClearsThem() throws {
        var app = launchPreview(reset: true, extraArguments: ["-subscription-history-preview", "-subscription-history-reset"])
        app.buttons["Chat options"].tap()
        app.buttons["Ollama"].tap()
        XCTAssertTrue(app.staticTexts["Saved cloud reply"].waitForExistence(timeout: 5))
        var input = app.descendants(matching: .any).matching(identifier: "subscription-input").firstMatch
        input.tap()
        input.typeText("Unsent cloud draft")
        let cloudShot = XCTAttachment(screenshot: app.screenshot())
        cloudShot.name = "Standalone cloud chat"
        cloudShot.lifetime = .keepAlways
        add(cloudShot)
        app.terminate()
        app = launchPreview(reset: false, extraArguments: ["-subscription-history-preview"])
        app.buttons["Chat options"].tap()
        app.buttons["Ollama"].tap()
        XCTAssertTrue(app.staticTexts["Saved cloud reply"].waitForExistence(timeout: 5))
        input = app.descendants(matching: .any).matching(identifier: "subscription-input").firstMatch
        XCTAssertEqual(input.value as? String, "Unsent cloud draft")
        app.buttons["More"].tap()
        app.buttons["New conversation"].tap()
        XCTAssertFalse(app.staticTexts["Saved cloud reply"].exists)
        app.terminate()
        app = launchPreview(reset: false, extraArguments: ["-subscription-history-preview"])
        app.buttons["Chat options"].tap()
        app.buttons["Ollama"].tap()
        XCTAssertTrue(app.staticTexts["What can I help with?"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Saved cloud reply"].exists)
        input = app.descendants(matching: .any).matching(identifier: "subscription-input").firstMatch
        XCTAssertNotEqual(input.value as? String, "Unsent cloud draft")
    }

    @MainActor
    func testUnreadableCloudHistoryBlocksEditingAndSending() throws {
        let app = launchPreview(reset: true, extraArguments: ["-subscription-history-preview", "-subscription-history-damaged"])
        app.buttons["Chat options"].tap()
        app.buttons["Ollama"].tap()
        let error = app.descendants(matching: .any).matching(identifier: "subscription-storage-error").firstMatch
        XCTAssertTrue(error.waitForExistence(timeout: 5))
        XCTAssertTrue(error.label.contains("has not been replaced"))
        XCTAssertFalse(app.buttons["Send"].isEnabled)
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "subscription-input").firstMatch.isEnabled)
    }

    @MainActor
    func testBackgroundActivityToggleDefaultsOffAndPersists() throws {
        var app = launchPreview(reset: true, extraArguments: ["-activity-preference-reset"])
        app.buttons["Settings"].firstMatch.tap()
        var toggle = app.switches["show-background-activity"]
        for _ in 0..<8 where !toggle.isHittable { app.swipeUp() }
        XCTAssertEqual(toggle.value as? String, "0")
        let settingsShot = XCTAttachment(screenshot: app.screenshot())
        settingsShot.name = "Activity settings before toggle"
        settingsShot.lifetime = .keepAlways
        add(settingsShot)
        toggle.switches.firstMatch.tap()
        expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: toggle)
        waitForExpectations(timeout: 5)
        app.terminate()
        app = launchPreview(reset: false)
        app.buttons["Settings"].firstMatch.tap()
        toggle = app.switches["show-background-activity"]
        for _ in 0..<8 where !toggle.isHittable { app.swipeUp() }
        XCTAssertEqual(toggle.value as? String, "1")
        toggle.switches.firstMatch.tap()
        expectation(for: NSPredicate(format: "value == '0'"), evaluatedWith: toggle)
        waitForExpectations(timeout: 5)
    }

    // MARK: - Helpers

    @MainActor
    private func launchPreview(reset: Bool, extraArguments: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.terminate()
        app.launchArguments = [
            "-local-chat-preview",
            "-AppleLanguages", "(en)", "-AppleLocale", "en_US",
            "-companion.onboarding.notificationsSeen", "YES"
        ] + (extraArguments.contains("-phone-onboarding-reset") ? [] : ["-companion.onboarding.welcomeSeen", "YES"]) + (reset ? ["-local-chat-preview-reset"] : []) + extraArguments
        app.launchArguments.append("-legacy-local-chat-preview")
        app.launch()
        return app
    }

    /// `-local-chat-preview` forces `.unpairedHome` itself (see Session.init),
    /// regardless of any real pairing state left on this simulator, so this
    /// is always reachable rather than sometimes needing to skip.
    @MainActor
    private func openLocalChat(in app: XCUIApplication) throws -> (input: XCUIElement, app: XCUIApplication) {
        XCTAssertTrue(app.buttons["workspace-picker"].waitForExistence(timeout: 5))
        let input = app.descendants(matching: .any).matching(identifier: "local-chat-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        return (input, app)
    }
}
