import Foundation
import Testing
@testable import DictationCore

@Suite("Deterministic cleanup")
struct CleanupTests {
    @Test func removesFillersAndCapitalizes() {
        #expect(DeterministicCleaner.clean("um so I think uh we should ship it") == "So I think we should ship it")
        #expect(DeterministicCleaner.clean("Um, let's meet. uh, tomorrow works") == "Let's meet. Tomorrow works")
    }

    @Test func keepsWordsThatContainFillers() {
        #expect(DeterministicCleaner.clean("the umbrella is under the summit") == "The umbrella is under the summit")
    }

    @Test func spokenPunctuation() {
        #expect(DeterministicCleaner.clean("hello comma how are you question mark") == "Hello, how are you?")
        #expect(DeterministicCleaner.clean("first line new line second line") == "First line\nSecond line")
        #expect(DeterministicCleaner.clean("intro new paragraph body") == "Intro\n\nBody")
        #expect(DeterministicCleaner.clean("that is great exclamation point") == "That is great!")
    }

    @Test func periodIsOnlyPunctuationAtAnEnd() {
        #expect(DeterministicCleaner.clean("the trial period ends soon") == "The trial period ends soon")
        #expect(DeterministicCleaner.clean("send it today period") == "Send it today.")
        #expect(DeterministicCleaner.clean("send it today period Thanks") == "Send it today. Thanks")
    }

    @Test func scratchThatDropsTheLastSentence() {
        #expect(DeterministicCleaner.clean("We meet Monday. Bring snacks. Scratch that.") == "We meet Monday.")
        #expect(DeterministicCleaner.clean("Bring snacks scratch that bring coffee") == "Bring coffee")
    }

    @Test func selfCorrectionOnlyBetweenLikeWords() {
        #expect(DeterministicCleaner.clean("let's meet Tuesday, no, Wednesday at noon") == "Let's meet Wednesday at noon")
        #expect(DeterministicCleaner.clean("we need 3, no, 4 chairs") == "We need 4 chairs")
        #expect(DeterministicCleaner.clean("I said yes, no, maybe") == "I said yes, no, maybe")
    }

    @Test func vocabularyAndDictionary() {
        let out = DeterministicCleaner.clean("ask chibitek about mochi ai", vocabulary: ["Chibitek"],
                                             dictionary: [DictionaryEntry(spoken: "mochi ai", written: "Mochii")])
        #expect(out == "Ask Chibitek about Mochii")
    }

    @Test func emptyAndWhitespace() {
        #expect(DeterministicCleaner.clean("   ") == "")
        #expect(DeterministicCleaner.clean("um uh") == "")
    }
}

@Suite("Transcript integrity")
struct IntegrityTests {
    @Test func dropsSilenceHallucinations() {
        #expect(TranscriptIntegrity.accept("Thanks for watching!") == nil)
        #expect(TranscriptIntegrity.accept("  ") == nil)
        #expect(TranscriptIntegrity.accept("thank you for the report") == "thank you for the report")
    }

    @Test func dropsLowConfidence() {
        #expect(TranscriptIntegrity.accept("garbled words here", confidence: 0.2) == nil)
        #expect(TranscriptIntegrity.accept("clear words here", confidence: 0.9) == "clear words here")
        // Apple's per-word scores, weighted by length: guessed words sink it
        #expect(TranscriptIntegrity.confidence([]) == nil)
        let guessed = TranscriptIntegrity.confidence([(length: 3, confidence: 0.95), (length: 20, confidence: 0.2)])!
        #expect(TranscriptIntegrity.accept("the invented phrase here", confidence: guessed) == nil)
    }

    @Test func collapsesRepetitionLoops() {
        let looped = "and then and then and then and then we left"
        #expect(TranscriptIntegrity.accept(looped) == "and then and then we left")
        #expect(TranscriptIntegrity.collapseLoops("no no no no no stop") == "no no stop")
    }

    @Test func mergesOnlyAcceptedChunks() {
        #expect(TranscriptIntegrity.merge(["first part", "thanks for watching", "second part"]) == "first part second part")
    }
}

@Suite("Auto-correct guard")
struct GuardTests {
    let input = "so the quarterly report needs another review before friday because the numbers changed"

    @Test func acceptsALightCorrection() {
        let output = "So the quarterly report needs another review before Friday, because the numbers changed."
        #expect(CleanupGuard.check(input: input, output: output) == .accepted(output))
    }

    @Test func rejectsReasoningAndPreambles() {
        #expect(CleanupGuard.check(input: input, output: "Here is the corrected text: \(input)") == .rejected("reasoning"))
        #expect(CleanupGuard.check(input: input, output: "<think>fix it</think> \(input)") == .rejected("reasoning"))
    }

    @Test func rejectsInventedNumbersAndNames() {
        #expect(CleanupGuard.check(input: "meet me at the office", output: "Meet me at the office at 5.") == .rejected("new-number"))
        #expect(CleanupGuard.check(input: "send it to the team today", output: "Send it to the Acme team today.") == .rejected("new-name"))
    }

    @Test func rejectsLengthDrift() {
        let longer = input + " and we should also schedule a follow up meeting with finance next week"
        #expect(CleanupGuard.check(input: input, output: longer) == .rejected("length"))
        #expect(CleanupGuard.check(input: input, output: "") == .rejected("empty"))
    }

    @Test func rejectsAReword() {
        let reworded = "Please review again prior to the end of week since figures were updated in the latest draft."
        #expect(CleanupGuard.check(input: input, output: reworded) != .accepted(reworded))
    }

    @Test func unwrapsQuotes() {
        #expect(CleanupGuard.check(input: "hello there", output: "\"Hello there.\"") == .accepted("Hello there."))
    }

    /// Words with nothing replaced for them were never said; a swap is a fix.
    @Test func rejectsAddedWords() {
        let spoken = "please send the deck over to the whole team when you get a chance tomorrow"
        #expect(CleanupGuard.check(input: spoken, output: "Please send sales deck over to the whole team when you get a chance tomorrow morning.") == .rejected("added"))
        #expect(CleanupGuard.check(input: "there meeting runs late", output: "Their meeting runs late.") == .accepted("Their meeting runs late."))
    }
}

@Suite("Take session")
struct TakeSessionTests {
    @Test func toggleStartsAndStops() {
        var session = TakeSession()
        #expect(session.keyDown(at: 0, mode: .toggle) == .start)
        #expect(session.keyDown(at: 2, mode: .toggle) == .stop)
        #expect(session.phase == .finishing)
        session.finished()
        #expect(session.keyDown(at: 3, mode: .toggle) == .start)
    }

    @Test func ignoresBouncesAndPressesWhileFinishing() {
        var session = TakeSession()
        #expect(session.keyDown(at: 0, mode: .toggle) == .start)
        #expect(session.keyDown(at: 0.05, mode: .toggle) == .ignore)
        #expect(session.keyDown(at: 1, mode: .toggle) == .stop)
        #expect(session.keyDown(at: 2, mode: .toggle) == .ignore)
    }

    @Test func discardsATooShortTake() {
        var session = TakeSession(minimumTakeSeconds: 0.3, debounceSeconds: 0)
        #expect(session.keyDown(at: 0, mode: .hold) == .start)
        #expect(session.keyUp(at: 0.1, mode: .hold) == .discardTooShort)
        #expect(session.phase == .idle)
    }

    @Test func holdIgnoresKeyRepeat() {
        var session = TakeSession()
        #expect(session.keyDown(at: 0, mode: .hold) == .start)
        #expect(session.keyDown(at: 0.5, mode: .hold) == .ignore)
        #expect(session.keyUp(at: 2, mode: .hold) == .stop)
        #expect(session.keyUp(at: 2.1, mode: .toggle) == .ignore)
    }

    @Test func escapeCancels() {
        var session = TakeSession()
        #expect(session.escape(at: 0) == .ignore)
        _ = session.keyDown(at: 1, mode: .toggle)
        #expect(session.escape(at: 2) == .cancel)
        #expect(session.phase == .idle)
    }

    /// A toggle take left running stops after silence, or at the hard limit
    /// even when the room keeps it "speaking"; a held key is never cut off.
    @Test func toggleStopsOnSilenceAndAtTheLimit() {
        var session = TakeSession(silenceStopSeconds: 20, maxTakeSeconds: 600)
        _ = session.keyDown(at: 0, mode: .toggle)
        #expect(session.audio(at: 5, speaking: true, mode: .toggle) == .ignore)
        #expect(session.audio(at: 24, speaking: false, mode: .toggle) == .ignore)
        #expect(session.audio(at: 25, speaking: false, mode: .toggle) == .stop)
        #expect(session.phase == .finishing)
        session.finished()

        _ = session.keyDown(at: 100, mode: .toggle)
        var time = 100.0
        while time < 699 {
            #expect(session.audio(at: time, speaking: true, mode: .toggle) == .ignore)
            time += 1
        }
        #expect(session.audio(at: 700, speaking: true, mode: .toggle) == .stop)
        session.finished()

        _ = session.keyDown(at: 1_000, mode: .hold)
        #expect(session.audio(at: 2_000, speaking: false, mode: .hold) == .ignore)
        #expect(session.phase == .recording)
    }

    @Test func twentyTakesInARow() {
        var session = TakeSession()
        var time = 0.0
        for _ in 0..<20 {
            #expect(session.keyDown(at: time, mode: .toggle) == .start)
            time += 1.5
            #expect(session.keyDown(at: time, mode: .toggle) == .stop)
            session.finished()
            time += 1
        }
    }
}

@Suite("Hotkey")
struct HotkeyTests {
    @Test func defaultIsCommandD() {
        let spec = HotkeySpec.defaultChord
        #expect(spec.keyCode == 2)
        #expect(spec.modifiers == [.command])
        #expect(spec.carbonModifiers == 0x0100)
        #expect(spec.isValid)
        #expect(spec.triggerMode == .toggle)
        #expect(!spec.needsInputMonitoring)
        #expect(HotkeySpec.previousDefaultChord.carbonModifiers == 0x1000 | 0x0800)
    }

    @Test func letsTheChordThroughInAppsWithDictationOff() {
        let config = HelperConfig(enabled: true, disabledApps: ["com.apple.Safari"])
        #expect(HotkeyPassThrough.shouldHold(config, frontmost: "com.apple.TextEdit", takeRunning: false))
        #expect(HotkeyPassThrough.shouldHold(config, frontmost: nil, takeRunning: false))
        #expect(!HotkeyPassThrough.shouldHold(config, frontmost: "com.apple.Safari", takeRunning: false))
        // A running take always keeps its stop key.
        #expect(HotkeyPassThrough.shouldHold(config, frontmost: "com.apple.Safari", takeRunning: true))
        #expect(!HotkeyPassThrough.shouldHold(HelperConfig(enabled: false), frontmost: nil, takeRunning: false))
        let hold = HelperConfig(enabled: true, hotkey: .rightOption, disabledApps: ["com.apple.Safari"])
        #expect(HotkeyPassThrough.shouldHold(hold, frontmost: "com.apple.Safari", takeRunning: false))
    }

    @Test func rightOptionNeedsInputMonitoring() {
        #expect(HotkeySpec.rightOption.needsInputMonitoring)
        #expect(HotkeySpec.rightOption.triggerMode == .hold)
    }

    @Test func refusesChordsWithoutAModifier() {
        #expect(!HotkeySpec(kind: .chord, keyCode: 2, modifiers: []).isValid)
        #expect(!HotkeySpec(kind: .chord, keyCode: 2, modifiers: [.shift]).isValid)
        #expect(HotkeySpec.resolved(HotkeySpec(kind: .chord, keyCode: 400, modifiers: [.command])) == .defaultChord)
    }
}

@Suite("Insertion plan")
struct InsertionTests {
    @Test func refusesSecureFields() {
        #expect(throws: InsertionRefusal.secureField) { try InsertionPlanner.plan(FocusInfo(secureInput: true)).get() }
        #expect(throws: InsertionRefusal.secureField) { try InsertionPlanner.plan(FocusInfo(subrole: "AXSecureTextField")).get() }
    }

    @Test func accessibilityFirstWhenVerifiable() throws {
        let plan = try InsertionPlanner.plan(FocusInfo(bundleId: "com.apple.mail", selectedTextSettable: true, valueReadable: true)).get()
        #expect(plan == [.accessibility, .paste])
        let blind = try InsertionPlanner.plan(FocusInfo(bundleId: "com.apple.mail", selectedTextSettable: true, valueReadable: false)).get()
        #expect(blind == [.paste])
    }

    @Test func pasteFirstForElectronAndTerminals() throws {
        #expect(try InsertionPlanner.plan(FocusInfo(bundleId: "com.tinyspeck.slackmacgap", selectedTextSettable: true, valueReadable: true)).get() == [.paste])
        #expect(try InsertionPlanner.plan(FocusInfo(bundleId: "com.apple.Terminal")).get() == [.paste])
    }

    @Test func verifiesAnAccessibilityInsert() {
        #expect(InsertionPlanner.accessibilityInsertLanded(before: "Hi ", after: "Hi there", inserted: "there"))
        #expect(!InsertionPlanner.accessibilityInsertLanded(before: "Hi ", after: "Hi ", inserted: "there"))
        #expect(!InsertionPlanner.accessibilityInsertLanded(before: "Hi", after: nil, inserted: "there"))
    }

    @Test func joiningSpace() {
        #expect(InsertionPlanner.joiningPrefix(previousCharacter: "d") == " ")
        #expect(InsertionPlanner.joiningPrefix(previousCharacter: " ") == "")
        #expect(InsertionPlanner.joiningPrefix(previousCharacter: nil) == "")
    }

    @Test func clipboardRestoreOnlyWhenUntouched() {
        #expect(ClipboardRestore.shouldRestore(changeCountAfterOurWrite: 5, current: 5))
        #expect(!ClipboardRestore.shouldRestore(changeCountAfterOurWrite: 5, current: 6))
    }
}

@Suite("Bridge")
struct BridgeTests {
    @Test func roundTripsAndChecksTheToken() throws {
        let data = try #require(BridgeMessage.encode(type: "status", token: "secret", payload: ["phase": "idle"]))
        let decoded = try #require(BridgeMessage.decode(data.dropLast(), token: "secret"))
        #expect(decoded.type == "status")
        #expect(decoded.body["phase"] as? String == "idle")
        #expect(BridgeMessage.decode(data.dropLast(), token: "other") == nil)
        #expect(BridgeMessage.decode(Data("not json".utf8), token: "secret") == nil)
    }

    @Test func linesAcrossChunks() {
        var buffer = LineBuffer(maxLine: 32)
        #expect(buffer.append(Data("{\"a\":1}\n{\"b\"".utf8)).count == 1)
        #expect(buffer.append(Data(":2}\n".utf8)) == [Data("{\"b\":2}".utf8)])
        #expect(buffer.append(Data(String(repeating: "x", count: 40).utf8 + [0x0A])).isEmpty)
    }

    @Test func lenientConfig() throws {
        let body: [String: Any] = ["config": ["enabled": true, "engine": "parakeet", "cleanupBudgetMs": 50, "hotkey": ["kind": "chord", "keyCode": 3, "modifiers": []], "disabledApps": ["com.apple.Terminal"]]]
        let config = try #require(BridgeMessage.config(from: body))
        #expect(config.engine == .parakeet)
        #expect(config.cleanupBudgetMs == 300)
        #expect(config.hotkey == .defaultChord)
        #expect(!config.allows(bundleId: "com.apple.Terminal"))
        #expect(config.allows(bundleId: "com.apple.mail"))
        #expect(config.autoCorrect)
    }
}

@Suite("Engines")
struct EngineTests {
    @Test func autoPrefersAppleThenParakeet() {
        let all = EngineAvailability(appleSupported: true, appleInstalled: true, parakeetSupported: true, parakeetInstalled: true)
        #expect(EnginePolicy.decide(.auto, all) == .use(.apple))
        let old = EngineAvailability(appleSupported: false, appleInstalled: false, parakeetSupported: true, parakeetInstalled: true)
        #expect(EnginePolicy.decide(.auto, old) == .use(.parakeet))
        let fresh = EngineAvailability(appleSupported: false, appleInstalled: false, parakeetSupported: true, parakeetInstalled: false)
        #expect(EnginePolicy.decide(.auto, fresh) == .needsDownload(.parakeet))
        let intel14 = EngineAvailability(appleSupported: false, appleInstalled: false, parakeetSupported: false, parakeetInstalled: false)
        #expect(EnginePolicy.decide(.auto, intel14) == .unsupported)
        #expect(EnginePolicy.decide(.parakeet, all) == .use(.parakeet))
        #expect(EnginePolicy.decide(.apple, old) == .unsupported)
    }

    @Test func chunksOnSilenceAndAtTheCap() {
        var planner = ChunkPlanner(sampleRate: 100, minimumSeconds: 1, maximumSeconds: 3, silenceSeconds: 0.2, silenceLevel: 0.01)
        let speech = [Float](repeating: 0.5, count: 150)
        let silence = [Float](repeating: 0, count: 30)
        #expect(planner.append(speech).isEmpty)
        let chunks = planner.append(silence)
        #expect(chunks.count == 1 && chunks[0].count == 180)
        let long = planner.append([Float](repeating: 0.5, count: 350))
        #expect(long.count == 1 && long[0].count == 300)
        #expect(planner.flush()?.count == 50)
        #expect(planner.flush() == nil)
    }
}

@Suite("Command hooks")
struct CommandTests {
    @Test func offInPhaseOne() {
        let text = "Chibi, draft a reply. Thanks for the notes."
        #expect(WakePhrase.split(text, enabled: false).dictation == text)
        #expect(WakePhrase.split(text, enabled: false).instructions.isEmpty)
    }

    @Test func splitsWhenEnabled() {
        let result = WakePhrase.split("Thanks for the notes. Chibi, add a task to call Sam. See you soon.", enabled: true)
        #expect(result.instructions == ["add a task to call Sam."])
        #expect(result.dictation == "Thanks for the notes. See you soon.")
        #expect(WakePhrase.split("I asked Chibi about it.", enabled: true).instructions.isEmpty)
    }
}

@Suite("HUD text")
struct HudTextTests {
    @Test func translatedWithFallback() {
        #expect(HudText.appDisabled.text([:], ["app": "Slack"]).contains("Slack"))
        #expect(HudText.cancelled.text(["cancelled": "Abgebrochen."]) == "Abgebrochen.")
        #expect(HudText.cancelled.text(["cancelled": ""]) == HudText.cancelled.english)
    }
}
