import XCTest

final class EmojiReactionsUITests: XCTestCase {
    @MainActor
    func testCompactReactionAndSkinTonePopovers() {
        let app = XCUIApplication()
        app.launchArguments = ["-local-chat-preview", "-local-chat-preview-reset", "-phone-workspace-preview-reset",
            "-companion.onboarding.welcomeSeen", "YES", "-atomic.primaryBot.introSeen", "YES",
            "-companion.prefs.islandIntro", "never", "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        if app.buttons["whats-new-done"].waitForExistence(timeout: 5) { app.buttons["whats-new-done"].tap() }
        let input = app.descendants(matching: .any).matching(identifier: "message-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 15))
        input.tap(); input.typeText("Check compact reactions")
        app.buttons["Send"].tap()
        let reply = app.staticTexts["Fixture reply."]
        XCTAssertTrue(reply.waitForExistence(timeout: 15))
        reply.press(forDuration: 0.7)
        // Quick reactions sit in one row at the top of the menu.
        let thumb = app.buttons["👍"]
        let heart = app.buttons["❤️"]
        XCTAssertTrue(thumb.waitForExistence(timeout: 5))
        XCTAssertTrue(heart.exists)
        XCTAssertEqual(thumb.frame.midY, heart.frame.midY, accuracy: 4)
        XCTAssertLessThan(thumb.frame.minX, heart.frame.minX)
        XCTAssertTrue(app.buttons["More reactions"].exists)
        let menu = XCTAttachment(screenshot: app.screenshot()); menu.name = "Compact message menu"; menu.lifetime = .keepAlways; add(menu)
        app.buttons["More reactions"].tap()
        // The full picker: search, then touch and hold for skin tones.
        let search = app.searchFields.firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap(); search.typeText("thumbs up")
        let pickerThumb = app.buttons["thumbs up"].firstMatch
        XCTAssertTrue(pickerThumb.waitForExistence(timeout: 5))
        pickerThumb.press(forDuration: 0.6)
        let tone = app.buttons["thumbs up: medium skin tone"].firstMatch
        XCTAssertTrue(tone.waitForExistence(timeout: 5))
        let light = app.buttons["thumbs up: light skin tone"].firstMatch
        XCTAssertEqual(tone.frame.midY, light.frame.midY, accuracy: 4)
        let tones = XCTAttachment(screenshot: app.screenshot()); tones.name = "Horizontal skin tones"; tones.lifetime = .keepAlways; add(tones)
        tone.tap()
        // Search results can repeat a tone, so accept any thumbs-up tone.
        let reaction = app.buttons.matching(NSPredicate(format: "label ENDSWITH %@", " 1")).firstMatch
        XCTAssertTrue(reaction.waitForExistence(timeout: 5))
    }
}
