import XCTest

final class PhoneWorkspaceUITests: XCTestCase {
    @MainActor
    func testAIAccountsLiveInSettingsWithoutPairing() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let whatsNew = app.buttons["whats-new-done"]
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        XCTAssertTrue(app.buttons["Back"].waitForExistence(timeout: 15))
        app.buttons["Back"].tap()
        app.buttons["Settings"].firstMatch.tap()
        let accounts = app.buttons["phone-ai-accounts-link"]
        XCTAssertTrue(accounts.waitForExistence(timeout: 5))
        accounts.tap()
        XCTAssertTrue(app.navigationBars["AI & accounts"].waitForExistence(timeout: 5))
        let provider = app.buttons["OpenCode Go"]
        for _ in 0..<8 {
            if provider.exists && provider.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(provider.isHittable)
        provider.tap()
        XCTAssertTrue(app.secureTextFields["phone-provider-key"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "Get a key from OpenCode Go")).firstMatch.exists)
        app.buttons["Cancel"].tap()
        let settingsBack = app.buttons["BackButton"]
        if settingsBack.exists { settingsBack.tap() }
        else { app.navigationBars.buttons.firstMatch.tap() }
        XCTAssertTrue(accounts.waitForExistence(timeout: 5))
    }

    /// Pausing mid-sentence saves the draft. That save used to rebuild the
    /// whole chat state under the composer; the text must come out exactly
    /// as typed, with later keystrokes landing at the end.
    @MainActor
    func testTypingAcrossDraftSavesKeepsTextInOrder() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        input.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        for word in ["one ", "two ", "three"] {
            input.typeText(word)
            // longer than the 600 ms draft-save debounce
            Thread.sleep(forTimeInterval: 1)
        }
        XCTAssertEqual(input.value as? String, "one two three")
        // Editing an existing draft after a save must preserve the insertion
        // point too, including when the field grows to a second line.
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 5))
        input.typeText("four")
        input.typeText("\nnext line")
        Thread.sleep(forTimeInterval: 1)
        input.typeText(" stays here")
        XCTAssertEqual(input.value as? String, "one two four\nnext line stays here")
    }

    @MainActor
    func testYouTubeCaptionsAreReachableWithoutPairingAndRejectForeignURLs() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-open-plus", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let action = app.buttons["YouTube captions"]
        XCTAssertTrue(action.waitForExistence(timeout: 15))
        action.tap()
        let link = app.textFields["YouTube video or Shorts link"]
        XCTAssertTrue(link.waitForExistence(timeout: 5))
        link.tap()
        link.typeText("https://example.com/video")
        app.buttons["Read public captions"].tap()
        XCTAssertTrue(app.staticTexts["Enter a public YouTube video or Shorts link."].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Add to chat draft"].exists)
        app.buttons["Cancel"].tap()
    }

    @MainActor
    func testDownloadCanBeCancelledAfterReturningToModels() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.buttons["Back"].waitForExistence(timeout: 15))
        app.buttons["Back"].tap()
        app.buttons["Settings"].firstMatch.tap()
        app.buttons["local-models-link"].tap()
        let download = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'download-model-'")).firstMatch
        XCTAssertTrue(download.waitForExistence(timeout: 10))
        download.tap()
        app.swipeDown()
        let cancel = app.buttons["cancel-model-download"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5))
            .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5)))
        XCTAssertTrue(app.buttons["local-models-link"].waitForExistence(timeout: 5))
        app.buttons["local-models-link"].tap()
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        XCTAssertTrue(cancel.isEnabled)
        cancel.tap()
        let ready = expectation(for: NSPredicate(format: "exists == true AND enabled == true"), evaluatedWith: download)
        wait(for: [ready], timeout: 10)
    }

    @MainActor
    func testLocalModelDownloadIsAvailableWithoutComputer() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.buttons["Back"].waitForExistence(timeout: 15))
        app.buttons["Back"].tap()
        app.buttons["Settings"].firstMatch.tap()
        app.buttons["local-models-link"].tap()
        let download = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'download-model-'")).firstMatch
        XCTAssertTrue(download.waitForExistence(timeout: 10))
        XCTAssertTrue(download.isEnabled)
        XCTAssertTrue(download.isHittable)
    }

    @MainActor
    func testWorkspaceHeaderFollowsExternalSessionSwitch() {
        let app = XCUIApplication()
        app.launchArguments = ["-store-preview", "-threads-preview", "-local-chat-preview", "-local-chat-preview-reset",
            "-phone-workspace-preview-reset", "-phone-external-switch-preview", "-companion.onboarding.notificationsSeen", "YES",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let picker = app.buttons["workspace-picker"]
        app.openDevices()
        XCTAssertEqual(picker.value as? String, "This iPhone")
        app.buttons["external-computer-switch"].tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 10))
        XCTAssertNotEqual(picker.value as? String, "This iPhone")
        picker.tap()
        app.buttons["phone-workspace"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "message-input").firstMatch.waitForExistence(timeout: 10))
        app.buttons["Back"].tap()
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        XCTAssertEqual(picker.value as? String, "This iPhone")
    }

    /// The Chats, Teams and Channels menu clears the open chat itself rather
    /// than going Back, so Home has nothing open the moment it reappears.
    @MainActor
    func testChatsMenuLeavesThePhoneChatForHome() {
        let app = XCUIApplication()
        app.launchArguments = ["-store-preview", "-threads-preview", "-local-chat-preview", "-local-chat-preview-reset",
            "-phone-workspace-preview-reset", "-companion.onboarding.notificationsSeen", "YES",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let whatsNew = app.buttons["whats-new-done"]
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let picker = app.buttons["workspace-picker"]
        XCTAssertTrue(input.waitForExistence(timeout: 15), "the phone opens into its chat")

        for view in ["chats", "teams", "chats"] {
            app.buttons["home-view-switcher"].tap()
            app.buttons["home-view-\(view)"].tap()
            XCTAssertFalse(input.waitForExistence(timeout: 4), "\(view) stays on Home")
            XCTAssertTrue(picker.waitForExistence(timeout: 5) && picker.isHittable)
        }

        picker.tap()
        app.buttons["workspace-preview-current"].tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 10))
    }

    /// Choosing a computer whose pairing is gone from this iPhone used to
    /// close the sheet and stay on This iPhone without a word.
    @MainActor
    func testAComputerThatCannotBeOpenedSaysWhy() {
        let app = XCUIApplication()
        app.launchArguments = ["-computer-switcher-preview", "-local-chat-preview", "-local-chat-preview-reset",
            "-phone-workspace-preview-reset", "-companion.onboarding.notificationsSeen", "YES",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let whatsNew = app.buttons["whats-new-done"]
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        if app.buttons["Back"].waitForExistence(timeout: 10) { app.buttons["Back"].tap() }
        app.buttons["workspace-picker"].tap()
        let computer = app.buttons["workspace-preview-other"]
        XCTAssertTrue(computer.waitForExistence(timeout: 5))
        computer.tap()

        let alert = app.alerts["Something went wrong"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5), "the failed switch is explained")
        XCTAssertTrue(alert.staticTexts.matching(NSPredicate(format: "label CONTAINS 'pair again'")).firstMatch.exists)
        alert.buttons["OK"].tap()
        XCTAssertTrue(app.buttons["workspace-picker"].waitForExistence(timeout: 5))
    }

    /// The device title on Home is the only way to a computer, so Back from
    /// the phone's chat must reach it and stay there.
    @MainActor
    func testBackFromThePhoneChatStaysOnHomeSoAComputerCanBeChosen() {
        let app = XCUIApplication()
        app.launchArguments = ["-store-preview", "-threads-preview", "-local-chat-preview", "-local-chat-preview-reset",
            "-phone-workspace-preview-reset", "-companion.onboarding.notificationsSeen", "YES",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let whatsNew = app.buttons["whats-new-done"]
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        let picker = app.buttons["workspace-picker"]
        XCTAssertTrue(input.waitForExistence(timeout: 15), "the phone opens into its chat")

        app.buttons["Back"].tap()
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        XCTAssertFalse(input.waitForExistence(timeout: 4), "Home stays open after Back")

        picker.tap()
        app.buttons["workspace-preview-current"].tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 10))
        XCTAssertFalse(input.waitForExistence(timeout: 4), "the computer stays selected")

        // Choosing this iPhone again opens its chat again, once.
        picker.tap()
        app.buttons["phone-workspace"].tap()
        XCTAssertTrue(input.waitForExistence(timeout: 10))
        app.buttons["Back"].tap()
        XCTAssertTrue(picker.waitForExistence(timeout: 5))
        XCTAssertFalse(input.waitForExistence(timeout: 4), "Home stays open after Back")
    }

    @MainActor
    func testHomeDevicesSheetSwitchRenameAndReopenTheLastDevice() {
        let app = XCUIApplication()
        app.launchArguments = ["-store-preview", "-threads-preview", "-local-chat-preview", "-local-chat-preview-reset",
            "-phone-workspace-preview-reset", "-companion.onboarding.notificationsSeen", "YES",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let title = app.buttons["workspace-picker"]
        let phone = app.buttons["phone-workspace"]
        let computer = app.buttons["workspace-preview-current"]
        // Release notes show once per build and can cover the chat.
        let whatsNew = app.buttons["whats-new-done"]
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        // The phone preview opens its chat; Home is one step back.
        if app.buttons["Back"].waitForExistence(timeout: 10) { app.buttons["Back"].tap() }
        XCTAssertTrue(title.waitForExistence(timeout: 15))
        XCTAssertEqual(title.value as? String, "This iPhone", "with no device used yet, Home opens on this iPhone")
        XCTAssertTrue(app.descendants(matching: .any)["workspace-status"].exists, "status sits under the title")
        title.tap()
        XCTAssertTrue(phone.waitForExistence(timeout: 5))
        XCTAssertEqual(phone.value as? String, "Selected")
        XCTAssertTrue(app.buttons["device-add"].exists)

        // Rename in the sheet; the Home title shows the same name. Cleared
        // again so other tests still see the default.
        func renamePhone(_ name: String) {
            phone.press(forDuration: 1.0)
            app.buttons["Rename"].tap()
            let field = app.alerts.textFields.firstMatch
            field.tap()
            if let value = field.value as? String, !value.isEmpty, value != "Nickname" {
                field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: value.count))
            }
            if !name.isEmpty { field.typeText(name) }
            app.alerts.buttons["Save"].tap()
        }
        renamePhone("Pocket")
        XCTAssertEqual(phone.label, "Pocket")
        app.buttons["Done"].tap()
        XCTAssertEqual(title.value as? String, "Pocket")
        title.tap()
        renamePhone("")
        XCTAssertEqual(phone.label, "This iPhone")

        computer.tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 10))
        XCTAssertNotEqual(title.value as? String, "This iPhone")
        title.tap()
        XCTAssertEqual(computer.value as? String, "Selected")
        XCTAssertNotEqual(phone.value as? String, "Selected")

        app.terminate()
        app.launchArguments.append("-keep-last-workspace")
        app.launch()
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 15), "relaunch opens the last device used")
        XCTAssertNotEqual(title.value as? String, "This iPhone")
    }

    @MainActor
    func testPhoneIgnoresStaleComputerConnectionStatus() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-phone-stale-remote-status", "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'computer is unreachable'")).firstMatch.exists)
        input.tap()
        input.typeText("Phone stays available")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["Fixture reply."].waitForExistence(timeout: 10))
        app.buttons["Back"].tap()
        XCTAssertFalse(app.staticTexts["Lost the connection."].waitForExistence(timeout: 2))
        XCTAssertTrue(app.buttons["workspace-picker"].exists)
    }

    @MainActor
    func testPhoneAccountCatalogIncludesMetaAndKeepsKeysSecure() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let whatsNew = app.buttons["whats-new-done"]
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        XCTAssertTrue(app.buttons["Back"].waitForExistence(timeout: 15))
        app.buttons["Back"].tap()
        app.buttons["Settings"].firstMatch.tap()
        app.buttons["phone-ai-accounts-link"].tap()
        XCTAssertTrue(app.navigationBars["AI & accounts"].waitForExistence(timeout: 5))
        let meta = app.buttons["Meta Muse API"]
        for _ in 0..<12 {
            if meta.exists && meta.isHittable { break }
            app.swipeUp()
        }
        XCTAssertTrue(meta.isHittable)
        meta.tap()
        XCTAssertTrue(app.secureTextFields["phone-provider-key"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.textFields["Model"].value as? String, "muse-wonder-1.0")
        XCTAssertFalse(app.buttons["Save account"].isEnabled)
        app.buttons["Cancel"].tap()
        let settingsBack = app.buttons["BackButton"]
        if settingsBack.exists { settingsBack.tap() }
        else { app.navigationBars.buttons.firstMatch.tap() }
        XCTAssertTrue(app.buttons["phone-ai-accounts-link"].waitForExistence(timeout: 5))
    }

    @MainActor
    func testModelClassSwitchKeepsConversationAndDraft() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        input.tap()
        input.typeText("Keep this conversation")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["Fixture reply."].waitForExistence(timeout: 10))
        input.tap()
        input.typeText("Keep my draft")
        app.buttons["model-class-chip"].tap()
        let choice = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Añejo'")).firstMatch
        XCTAssertTrue(choice.waitForExistence(timeout: 5))
        choice.tap()
        XCTAssertTrue(app.staticTexts["Fixture reply."].exists)
        XCTAssertEqual(input.value as? String, "Keep my draft")
        XCTAssertTrue(app.buttons["model-class-chip"].label.contains("Añejo"))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "Phone class switch retains transcript and draft"
        shot.lifetime = .keepAlways
        add(shot)
    }

    @MainActor
    func testCodeStartsCollapsedAndCanBeOpened() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never"]
        app.launch()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        input.tap()
        input.typeText("show code")
        app.buttons["Send"].tap()
        let disclosure = app.descendants(matching: .any).matching(identifier: "code-disclosure").firstMatch
        XCTAssertTrue(disclosure.waitForExistence(timeout: 10))
        let code = app.staticTexts["print(\"Private implementation\")"]
        XCTAssertFalse(code.exists)
        disclosure.tap()
        XCTAssertTrue(code.waitForExistence(timeout: 5))
        disclosure.tap()
        XCTAssertFalse(code.exists)
    }

    @MainActor
    func testHeaderControlsStayAboveTranscriptWithKeyboardOpen() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never"]
        app.launch()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        input.tap()
        input.typeText("Header layout regression")
        app.buttons["Send"].tap()
        let reply = app.staticTexts["Fixture reply."]
        XCTAssertTrue(reply.waitForExistence(timeout: 10))
        input.tap()
        let thread = app.buttons["thread-switcher"]
        let model = app.buttons["model-class-chip"]
        XCTAssertTrue(thread.exists)
        XCTAssertTrue(model.exists)
        XCTAssertLessThanOrEqual(thread.frame.maxY, reply.frame.minY)
        XCTAssertGreaterThanOrEqual(model.frame.minY, thread.frame.maxY)
        XCTAssertLessThan(thread.frame.height, 65)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "Compact header with keyboard"
        shot.lifetime = .keepAlways
        add(shot)
    }

    @MainActor
    func testPhoneUsesSharedChatThreadsModelsAndPersistentDrafts() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let whatsNew = app.buttons["whats-new-done"]
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "local-chat-input").firstMatch.exists)
        input.tap()
        input.typeText("First phone thread")
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["Fixture reply."].waitForExistence(timeout: 10))
        let chatShot = XCTAttachment(screenshot: app.screenshot())
        chatShot.name = "Phone shared conversation"
        chatShot.lifetime = .keepAlways
        add(chatShot)
        app.buttons["Thread options"].tap()
        XCTAssertTrue(app.buttons["Start a separate thread"].waitForExistence(timeout: 5))
        app.buttons["Start a separate thread"].tap()
        XCTAssertFalse(app.staticTexts["First phone thread"].exists)
        input.tap()
        input.typeText("Saved draft")
        app.terminate()
        app.launchArguments.removeAll { $0 == "-local-chat-preview-reset" || $0 == "-phone-workspace-preview-reset" }
        app.launch()
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        XCTAssertEqual(input.value as? String, "Saved draft")
        app.buttons["model-class-chip"].tap()
        XCTAssertTrue(app.buttons["Choose a model"].exists)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Mezcal'")).firstMatch.exists)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Añejo'")).firstMatch.exists)
        let menu = XCTAttachment(screenshot: app.screenshot())
        menu.name = "Phone shared model menu"
        menu.lifetime = .keepAlways
        add(menu)
        XCTAssertFalse(app.buttons["Account settings"].exists)
        app.buttons["model-class-chip"].tap()
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        app.buttons["Thread options"].tap()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Show all threads'")).firstMatch.tap()
        XCTAssertTrue(app.staticTexts["First phone thread"].waitForExistence(timeout: 5))
        let threads = XCTAttachment(screenshot: app.screenshot())
        threads.name = "Phone shared thread picker"
        threads.lifetime = .keepAlways
        add(threads)
        app.buttons["New thread or folder"].tap()
        app.buttons["New folder"].tap()
        app.alerts.textFields.firstMatch.typeText("Ideas")
        app.alerts.buttons["Create"].tap()
        XCTAssertTrue(app.staticTexts["Ideas"].waitForExistence(timeout: 5))
    }
    @MainActor
    func testStoppedReplyCannotAppearInAnotherThread() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-phone-workspace-cancellation-preview", "-companion.onboarding.welcomeSeen", "YES",
            "-atomic.primaryBot.introSeen", "YES", "-companion.prefs.islandIntro", "never"]
        app.launch()
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        input.tap()
        input.typeText("hold")
        app.buttons["Send"].tap()
        app.buttons["More"].tap()
        XCTAssertTrue(app.buttons["Interrupt"].waitForExistence(timeout: 5))
        app.buttons["Interrupt"].tap()
        // The + sheet fades out over the header; wait until it is gone so the
        // next tap reaches the menu, not the sheet's backdrop.
        XCTAssertTrue(app.buttons["Interrupt"].waitForNonExistence(timeout: 5))
        app.buttons["Thread options"].tap()
        XCTAssertTrue(app.buttons["Start a separate thread"].waitForExistence(timeout: 5))
        app.buttons["Start a separate thread"].tap()
        input.tap()
        input.typeText("New thread reply")
        app.buttons["Send"].tap()
        app.buttons["phone-release-held"].tap()
        XCTAssertTrue(app.staticTexts["Fixture reply."].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["fixture: should have been cancelled"].exists)
        XCTAssertFalse(app.staticTexts["hold"].exists)
    }

    @MainActor
    func testFirstUseOpensTheSharedPhoneWorkspace() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-phone-onboarding-reset", "-atomic.primaryBot.introSeen", "YES", "-companion.prefs.islandIntro", "never"]
        app.launch()
        XCTAssertTrue(app.staticTexts["Meet Chibi"].waitForExistence(timeout: 10))
        app.buttons["Continue"].tap()
        app.buttons["On-device models"].tap()
        app.buttons["Continue"].tap()
        app.buttons["Start chatting"].tap()
        XCTAssertTrue(app.descendants(matching: .any).matching(identifier: "message-input").firstMatch.waitForExistence(timeout: 10))
        XCTAssertFalse(app.descendants(matching: .any).matching(identifier: "local-chat-input").firstMatch.exists)
    }

    @MainActor
    func testThisIPhoneSelectionSticksAndIsHonestAboutWhereItRuns() {
        let app = XCUIApplication()
        app.launchArguments = ["-store-preview", "-threads-preview", "-local-chat-preview", "-local-chat-preview-reset",
            "-phone-workspace-preview-reset", "-companion.onboarding.notificationsSeen", "YES",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        let title = app.buttons["workspace-picker"]
        let phone = app.buttons["phone-workspace"]
        let computer = app.buttons["workspace-preview-current"]
        // Release notes show once per build and can cover the chat.
        let whatsNew = app.buttons["whats-new-done"]
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        if app.buttons["Back"].waitForExistence(timeout: 10) { app.buttons["Back"].tap() }
        XCTAssertTrue(title.waitForExistence(timeout: 15))

        // Go to a computer, then back to this iPhone.
        title.tap()
        XCTAssertTrue(computer.waitForExistence(timeout: 5))
        computer.tap()
        XCTAssertTrue(app.buttons["home.preview-pepper"].waitForExistence(timeout: 10))
        title.tap()
        XCTAssertTrue(phone.waitForExistence(timeout: 5))
        phone.tap()
        if app.buttons["Done"].waitForExistence(timeout: 2) { app.buttons["Done"].tap() }
        if app.buttons["Back"].waitForExistence(timeout: 5) { app.buttons["Back"].tap() }
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        XCTAssertEqual(title.value as? String, "This iPhone", "choosing this iPhone sticks")
        XCTAssertFalse(app.buttons["home.preview-pepper"].waitForExistence(timeout: 3), "it does not revert to the computer")

        // Relaunch keeps this iPhone.
        app.terminate()
        app.launchArguments.append("-keep-last-workspace")
        app.launch()
        if whatsNew.waitForExistence(timeout: 3) { whatsNew.tap() }
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15), "relaunch reopens this iPhone's chat")

        // No GOD MODE pill above the composer: GOD MODE never runs on this iPhone,
        // and the pill read as platform-wide state (Erick, 2026-12-19).
        let indicator = app.descendants(matching: .any).matching(identifier: "phone-run-mode-indicator").firstMatch
        XCTAssertFalse(indicator.exists)
        input.tap()
        input.typeText("/goal ship the release")
        app.buttons["Send"].tap()
        let reply = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'run on a paired computer, not on this iPhone'")).firstMatch
        XCTAssertTrue(reply.waitForExistence(timeout: 10), "/goal is answered honestly instead of pretending to run here")
        XCTAssertFalse(app.staticTexts["Fixture reply."].exists, "the goal request never reaches a model")
    }

}
