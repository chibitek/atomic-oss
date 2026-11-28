// Composer dictation: how typed text and a live transcript share a field.
//
// The Speech session is in App/ and needs a device. The join is the part
// with a decision in it — partials replace, they do not stack — and getting
// that wrong is a composer that writes "hello hello hello world" as you
// talk. Same shape as the desktop: freeze the base when the mic goes on,
// and every subsequent transcript is `base + spoken`.
import XCTest
@testable import CompanionCore

final class DictationTests: XCTestCase {
    func testEmptyComposerTakesTheTranscript() {
        XCTAssertEqual(Dictation.draft(base: "", transcript: "hello"), "hello")
    }

    func testEmptyTranscriptLeavesTheBase() {
        // The first callback has not arrived yet. Wiping the field in that
        // window would look like the mic deleted what you had typed.
        XCTAssertEqual(Dictation.draft(base: "please look", transcript: ""), "please look")
        XCTAssertEqual(Dictation.draft(base: "please look", transcript: "   "), "please look")
    }

    func testSpokenTextAppendsAfterTypedText() {
        XCTAssertEqual(Dictation.draft(base: "please", transcript: "look at the logs"), "please look at the logs")
    }

    func testWhitespaceAroundEitherSideIsTrimmed() {
        XCTAssertEqual(Dictation.draft(base: "  please  ", transcript: "  look  "), "please look")
    }

    /// The contract ChatView has to keep: the base is the text at the
    /// moment listening started, not the live draft. Re-joining against
    /// that frozen base is how a later partial replaces an earlier one
    /// instead of concatenating onto it.
    func testALaterPartialReplacesAnEarlierOne() {
        let base = "please"
        XCTAssertEqual(Dictation.draft(base: base, transcript: "look"), "please look")
        XCTAssertEqual(Dictation.draft(base: base, transcript: "look at the logs"), "please look at the logs")
    }

    func testBothEmptyStaysEmpty() {
        XCTAssertEqual(Dictation.draft(base: "", transcript: ""), "")
        XCTAssertEqual(Dictation.draft(base: "  ", transcript: "\n"), "")
    }

    // MARK: - Transcript across utterances

    private func transcript(_ steps: [(String, Bool)]) -> DictationTranscript {
        var transcript = DictationTranscript()
        for (partial, ends) in steps { transcript.apply(partial, endsUtterance: ends) }
        return transcript
    }

    func testALongerPartialReplacesTheLiveUtterance() {
        let t = transcript([("first sent", false), ("first sentence", false), ("first sentence.", false)])
        XCTAssertEqual(t.text, "first sentence.")
    }

    func testEmptyPartialLeavesTheTranscript() {
        let t = transcript([("hello", false), ("   ", false)])
        XCTAssertEqual(t.text, "hello")
    }

    /// Erick's sample on 2026-10-27. The recognizer re-punctuated its own
    /// opening words, the old merge appended instead of replacing, and every
    /// partial after that was appended too.
    func testRepunctuatedOpeningWordsReplaceInsteadOfStacking() {
        let t = transcript([
            ("Either either get", false),
            ("Either, either get rid", false),
            ("Either, either get rid of", false),
            ("Either, either get rid of the", false),
            ("Either, either get rid of the clip", false),
        ])
        XCTAssertEqual(t.text, "Either, either get rid of the clip")
    }

    func testAWordLevelRevisionReplacesInPlace() {
        let t = transcript([("I walked to the store", false), ("I walked to a store", false)])
        XCTAssertEqual(t.text, "I walked to a store")
    }

    /// The other half of the report: earlier speech overwritten. A new
    /// utterance that opens with the same words must not replace the last.
    func testANewUtteranceNeverRewritesTheFinishedOne() {
        let t = transcript([
            ("So I want", false),
            ("So I want this fixed.", true),
            ("So I", false),
            ("So I think we should ship it.", false),
        ])
        XCTAssertEqual(t.committed, "So I want this fixed.")
        XCTAssertEqual(t.text, "So I want this fixed. So I think we should ship it.")
    }

    /// A reset the recognizer did not announce: the next partial starts short.
    func testAnUnannouncedResetKeepsTheEarlierUtterance() {
        let t = transcript([
            ("I'm talking and talking about the composer today", false),
            ("Then", false),
            ("Then it gets overwritten", false),
        ])
        XCTAssertEqual(t.text, "I'm talking and talking about the composer today Then it gets overwritten")
    }

    func testClosingResultRepeatedAsFinalDoesNotDuplicateUtterance() {
        let t = transcript([("First line.", true), ("First line.", true)])
        XCTAssertEqual(t.text, "First line.")
    }

    func testDeliberateRepetitionAfterANewPartialSurvives() {
        let t = transcript([("Go team", true), ("Go", false), ("Go team", true)])
        XCTAssertEqual(t.text, "Go team Go team")
    }

    func testAFinishedUtteranceIsCommittedOnce() {
        var t = transcript([("first sentence.", true)])
        t.apply("", endsUtterance: true)
        t.commit()
        XCTAssertEqual(t.text, "first sentence.")
    }

    /// Two minutes of continuous dictation, the way SFSpeechRecognizer
    /// reports it: each utterance grows word by word, the opening gets
    /// re-punctuated mid-way, and after each pause the next utterance starts
    /// from empty, sometimes without the end-of-utterance marker. Every word
    /// lands once, in order.
    func testTwoMinutesOfContinuousDictationLandsClean() {
        let sentences = (1...40).map { n in
            "either either get rid of the clip number \(n) and keep the rest of what I said"
        }
        var t = DictationTranscript()
        for (index, sentence) in sentences.enumerated() {
            let words = sentence.split(separator: " ").map(String.init)
            for count in 1...words.count {
                var partial = words.prefix(count).joined(separator: " ")
                if count > 3 { partial = "Either, " + partial.dropFirst("either ".count) }
                t.apply(partial, endsUtterance: false)
            }
            let final = "Either, " + sentence.dropFirst("either ".count) + "."
            // Every third pause arrives without metadata.
            t.apply(final, endsUtterance: index % 3 != 0)
        }
        let expected = sentences
            .map { "Either, " + $0.dropFirst("either ".count) + "." }
            .joined(separator: " ")
        XCTAssertEqual(t.text, expected)
        XCTAssertEqual(t.text.components(separatedBy: "Either,").count - 1, sentences.count)
    }

    // MARK: - Locale candidates

    func testPreferredLanguageComesFirst() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: ["fr-FR", "de-DE"],
            current: Locale(identifier: "en-US")
        )
        XCTAssertEqual(Dictation.canonicalIdentifier(locales[0]), "fr_fr")
        XCTAssertTrue(locales.map(Dictation.canonicalIdentifier).contains("en_us"))
    }

    func testEnglishIsNotDuplicatedWhenItIsAlreadyPreferred() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: ["en-US"],
            current: Locale(identifier: "en-US")
        )
        let keys = locales.map(Dictation.canonicalIdentifier)
        XCTAssertEqual(keys, ["en_us"])
    }

    func testHyphenAndUnderscoreAreTheSameCandidate() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: ["en-US"],
            current: Locale(identifier: "en_US")
        )
        XCTAssertEqual(locales.map(Dictation.canonicalIdentifier), ["en_us"])
    }

    func testEnglishIsTheLastResortWhenNothingElseIsOffered() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: [],
            current: Locale(identifier: "ja-JP")
        )
        XCTAssertEqual(Dictation.canonicalIdentifier(locales[0]), "ja_jp")
        XCTAssertEqual(locales.last.map(Dictation.canonicalIdentifier), "en_us")
    }

    func testPreferredLanguageProbingIsBounded() {
        let locales = Dictation.localeCandidates(
            preferredLanguages: ["fr-FR", "de-DE", "it-IT", "es-ES", "pt-BR"],
            current: Locale(identifier: "ja-JP")
        )
        let keys = locales.map(Dictation.canonicalIdentifier)
        XCTAssertEqual(Array(keys.prefix(3)), ["fr_fr", "de_de", "it_it"])
        XCTAssertFalse(keys.contains("es_es"))
        XCTAssertFalse(keys.contains("pt_br"))
        XCTAssertEqual(Array(keys.suffix(2)), ["ja_jp", "en_us"])
    }
}
