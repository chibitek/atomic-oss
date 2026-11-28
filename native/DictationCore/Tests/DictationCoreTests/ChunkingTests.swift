import Foundation
import Testing
@testable import DictationCore

/// Feeds voice activity every 100 ms, like the audio tap does.
private func talk(_ segmenter: inout ChunkSegmenter, from start: Double, to end: Double, speaking: Bool) -> [SegmenterAction] {
    var actions: [SegmenterAction] = []
    var time = start
    while time <= end + 0.0001 {
        actions += segmenter.voice(at: time, speaking: speaking)
        time += 0.1
    }
    return actions
}

@Suite("Chunked dictation")
struct ChunkingTests {
    // MARK: chunk boundaries

    @Test func aFinishedSentenceIsCommittedAtOnce() {
        var segmenter = ChunkSegmenter()
        _ = talk(&segmenter, from: 0, to: 2, speaking: true)
        let r1 = segmenter.finalized("Thanks for the notes.", at: 2)
        #expect(r1 == [.commit("Thanks for the notes.", .sentenceEnd)])
        #expect(segmenter.pending.isEmpty)
    }

    @Test func halfASentenceWaitsForItsPause() {
        var segmenter = ChunkSegmenter(timing: ChunkTiming(pauseSeconds: 1.2))
        _ = talk(&segmenter, from: 0, to: 2, speaking: true)
        let r2 = segmenter.finalized("and then we can ship it", at: 2)
        #expect(r2.isEmpty)
        // 1.1 s of silence: not yet
        #expect(talk(&segmenter, from: 2.1, to: 3.1, speaking: false).isEmpty)
        // 1.2 s: the phrase is a chunk
        let r3 = segmenter.tick(at: 3.25)
        #expect(r3 == [.commit("and then we can ship it", .pause)])
    }

    @Test func aPauseBeforeTheEngineFinalizesCommitsWhenTheFinalArrives() {
        var segmenter = ChunkSegmenter()
        _ = talk(&segmenter, from: 0, to: 1, speaking: true)
        #expect(talk(&segmenter, from: 1.1, to: 2.5, speaking: false).isEmpty)
        let r4 = segmenter.finalized("see you tomorrow", at: 2.6)
        #expect(r4 == [.commit("see you tomorrow", .pause)])
    }

    @Test func twoSentencesInOneFinalSplitAtTheLastSentenceEnd() {
        var segmenter = ChunkSegmenter()
        _ = talk(&segmenter, from: 0, to: 3, speaking: true)
        let actions = segmenter.finalized("First point. Second point. And a third", at: 3)
        #expect(actions == [.commit("First point. Second point.", .sentenceEnd)])
        #expect(segmenter.pending == "And a third")
    }

    @Test func decimalsAreNotSentenceEnds() {
        var segmenter = ChunkSegmenter()
        _ = talk(&segmenter, from: 0, to: 1, speaking: true)
        let r5 = segmenter.finalized("the rate is 3.5", at: 1)
        #expect(r5.isEmpty)
    }

    // MARK: forced chunk

    @Test func continuousTalkForcesAChunk() {
        var segmenter = ChunkSegmenter(timing: ChunkTiming(pauseSeconds: 1.2, maxChunkSeconds: 18))
        _ = talk(&segmenter, from: 0, to: 10, speaking: true)
        let r6 = segmenter.finalized("so the first thing we need to look at is the budget and", at: 10)
        #expect(r6.isEmpty)
        let actions = talk(&segmenter, from: 10.1, to: 18.1, speaking: true)
        #expect(actions == [.commit("so the first thing we need to look at is the budget and", .forced)])
    }

    @Test func aForcedChunkWithNothingFinalAsksTheEngineToFinalize() {
        var segmenter = ChunkSegmenter(timing: ChunkTiming(maxChunkSeconds: 15))
        var actions: [SegmenterAction] = []
        var time = 0.0
        while time <= 15.15 {
            segmenter.volatile("words keep coming without a pause")
            actions += segmenter.voice(at: time, speaking: true)
            time += 0.1
        }
        #expect(actions == [.requestFinalize])
        let r7 = segmenter.finalized("words keep coming without a pause", at: 15.3)
        #expect(r7 == [.commit("words keep coming without a pause", .forced)])
        // asked once, not on every tick
        #expect(talk(&segmenter, from: 15.4, to: 16, speaking: true).isEmpty)
    }

    @Test func theEndOfATakeCommitsTheRest() {
        var segmenter = ChunkSegmenter()
        _ = talk(&segmenter, from: 0, to: 1, speaking: true)
        _ = segmenter.finalized("last words", at: 1)
        let r8 = segmenter.finish()
        #expect(r8 == [.commit("last words", .endOfTake)])
        let r9 = segmenter.finish()
        #expect(r9.isEmpty)
    }

    @Test func timingIsClamped() {
        #expect(ChunkTiming(pauseSeconds: 0.1, maxChunkSeconds: 90) == ChunkTiming(pauseSeconds: 0.6, maxChunkSeconds: 30))
    }

    // MARK: the bubble

    @Test func theBubbleShowsPartialWordsNotCommittedText() {
        var segmenter = ChunkSegmenter()
        _ = talk(&segmenter, from: 0, to: 2, speaking: true)
        _ = segmenter.finalized("Done with the first one.", at: 2)
        _ = segmenter.finalized("now the", at: 2.5)
        segmenter.volatile("second thing is")
        let bubble = BubbleModel.make(pending: segmenter.pending, volatile: segmenter.volatile, paused: false)
        #expect(bubble.text == "now the second thing is")
        #expect(!bubble.text.contains("Done with the first one"))
    }

    @Test func partialWordsAreNeverTyped() {
        var segmenter = ChunkSegmenter()
        var ledger = ChunkLedger()
        _ = talk(&segmenter, from: 0, to: 1, speaking: true)
        segmenter.volatile("maybe we should")
        for case let .commit(text, _) in segmenter.tick(at: 1.5) {
            ledger.append(InsertedChunk(text: text, bundleId: "com.apple.mail", location: nil, method: .paste))
        }
        #expect(ledger.chunks.isEmpty)
        #expect(BubbleModel.make(pending: "", volatile: segmenter.volatile, paused: false).text == "maybe we should")
    }

    @Test func aLongBubbleKeepsItsLastWords() {
        let bubble = BubbleModel(text: String(repeating: "word ", count: 40) + "end", paused: false)
        #expect(bubble.tail(maxCharacters: 20).hasSuffix("end"))
        #expect(bubble.tail(maxCharacters: 20).hasPrefix("…"))
    }

    // MARK: no rewrite of inserted text

    @Test func theLedgerIsAppendOnlyAndContextIsTheLastTwo() {
        var ledger = ChunkLedger()
        for text in ["One.", "Two.", "Three."] {
            ledger.append(InsertedChunk(text: text, bundleId: "com.apple.mail", location: nil, method: .paste))
        }
        #expect(ledger.context() == ["Two.", "Three."])
        #expect(ledger.chunks.map(\.text) == ["One.", "Two.", "Three."])
    }

    @Test func aCleanupThatRepeatsThePreviousSentencesIsCut() {
        let context = ["We met on Monday.", "The budget is final."]
        #expect(ChunkContextGuard.stripEcho("The budget is final. Next we hire.", context: context) == "Next we hire.")
        #expect(ChunkContextGuard.stripEcho("We met on Monday. The budget is final. Next we hire.", context: context) == "Next we hire.")
        #expect(ChunkContextGuard.stripEcho("Next we hire.", context: context) == "Next we hire.")
    }

    @Test func undoRemovesOnlyTheLastChunkAndOnlyIfItIsStillThere() {
        var ledger = ChunkLedger()
        ledger.append(InsertedChunk(text: "First.", bundleId: "com.apple.Notes", location: 0, method: .accessibility))
        ledger.append(InsertedChunk(text: " Second.", bundleId: "com.apple.Notes", location: 6, method: .accessibility))
        #expect(ledger.undoPlan(currentValue: "First. Second.", focusedBundleId: "com.apple.Notes") == .removeRange(location: 6, length: 8))
        // the person edited the field since: fall back to the app's own undo
        #expect(ledger.undoPlan(currentValue: "First. Changed.", focusedBundleId: "com.apple.Notes") == .appUndo)
        // another app has focus: do nothing there
        #expect(ledger.undoPlan(currentValue: "First. Second.", focusedBundleId: "com.apple.mail") == .nothing)
        ledger.didUndoLast()
        #expect(ledger.chunks.map(\.text) == ["First."])
        var pasted = ChunkLedger()
        pasted.append(InsertedChunk(text: "Hi.", bundleId: "com.tinyspeck.slackmacgap", location: nil, method: .paste))
        #expect(pasted.undoPlan(currentValue: nil, focusedBundleId: "com.tinyspeck.slackmacgap") == .appUndo)
        #expect(ChunkLedger().undoPlan(currentValue: "", focusedBundleId: nil) == .nothing)
    }

    // MARK: app-change pause

    @Test func switchingAppsPausesAndComingBackResumes() {
        var focus = FocusGuard(sessionBundleId: "com.apple.mail")
        let r10 = focus.focusChanged(to: "com.apple.mail")
        #expect(r10 == .none)
        let r11 = focus.focusChanged(to: "com.tinyspeck.slackmacgap")
        #expect(r11 == .pause(from: "com.apple.mail", to: "com.tinyspeck.slackmacgap"))
        #expect(focus.paused)
        let r12 = focus.focusChanged(to: "com.apple.Safari")
        #expect(r12 == .none)
        let r13 = focus.focusChanged(to: "com.apple.mail")
        #expect(r13 == .resume)
        #expect(!focus.paused)
    }

    // MARK: voice activity

    @Test func vadFollowsTheNoiseFloor() {
        var vad = EnergyVAD()
        let r14 = vad.speaking(rms: 0.003)
        #expect(!r14)
        let r15 = vad.speaking(rms: 0.08)
        #expect(r15)
        for _ in 0..<50 { _ = vad.speaking(rms: 0.006) }
        let r16 = vad.speaking(rms: 0.007)
        #expect(!r16)
        let r17 = vad.speaking(rms: 0.1)
        #expect(r17)
    }

    // MARK: config

    @Test func configCarriesChunkTiming() throws {
        let body: [String: Any] = ["config": ["pauseMs": 1500, "maxChunkSeconds": 20]]
        let config = try #require(BridgeMessage.config(from: body))
        #expect(config.chunkTiming == ChunkTiming(pauseSeconds: 1.5, maxChunkSeconds: 20))
        #expect(try #require(BridgeMessage.config(from: ["config": [:]])).chunkTiming == ChunkTiming())
    }

    @Test func wakePhraseRunsPerChunk() {
        // phase 2 hook: each committed chunk passes through the split, still off
        for chunk in ["Chibi, add a task.", "Thanks."] {
            #expect(WakePhrase.split(chunk, enabled: false).dictation == chunk)
        }
        #expect(WakePhrase.split("Chibi, add a task.", enabled: true).instructions == ["add a task."])
    }
}

@Suite("Chunk joining")
struct ChunkJoinerTests {
    @Test func continuationsStartLowerCase() {
        #expect(ChunkJoiner.continuing("And then we ship it.", after: "We test on Monday") == "and then we ship it.")
        #expect(ChunkJoiner.continuing("And then we ship it.", after: "We test on Monday.") == "And then we ship it.")
        #expect(ChunkJoiner.continuing("Sarah will review it.", after: "After lunch") == "Sarah will review it.")
        #expect(ChunkJoiner.continuing("I will review it.", after: "After lunch") == "I will review it.")
        #expect(ChunkJoiner.continuing("Then we go.", after: nil) == "Then we go.")
    }

    @Test func scratchThatOnItsOwn() {
        #expect(ChunkJoiner.isScratchThat("Scratch that."))
        #expect(!ChunkJoiner.isScratchThat("scratch that idea about lunch"))
    }
}
