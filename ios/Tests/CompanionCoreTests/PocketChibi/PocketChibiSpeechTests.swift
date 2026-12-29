import XCTest
@testable import CompanionCore

final class PocketChibiSpeechTests: XCTestCase {
    private func object(_ text: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
    }

    func testScribeRequestKeepsTheKeyOutOfTheAddress() {
        let request = ScribeRealtime.request(key: "secret", language: nil)
        XCTAssertEqual(request.url?.absoluteString, "wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v2_realtime&audio_format=pcm_16000&commit_strategy=manual")
        XCTAssertEqual(request.value(forHTTPHeaderField: "xi-api-key"), "secret")
    }

    func testSpeechAndAnswersUseTheIPhonesLanguage() {
        XCTAssertEqual(ScribeRealtime.language(preferred: ["en-US", "ja-JP"]), "en")
        XCTAssertEqual(ScribeRealtime.language(preferred: ["pt-BR"]), "pt")
        XCTAssertEqual(ScribeRealtime.language(preferred: ["zh-Hans-US"]), "zh")
        XCTAssertEqual(ScribeRealtime.language(preferred: ["nb-NO"]), "no")
        XCTAssertNil(ScribeRealtime.language(preferred: []))
        XCTAssertTrue(ScribeRealtime.request(key: "secret", language: "en").url?.query?.hasSuffix("&language_code=en") == true)
        XCTAssertTrue(PocketChibiToolPolicy.instructions(language: "en").contains("Answer in English"))
        XCTAssertFalse(PocketChibiToolPolicy.instructions(language: nil).contains("Answer in English"))
    }

    func testShortPressIsPaddedToWhatScribeNeeds() throws {
        var session = ScribeSession()
        let live = session.add(Data(count: 640 * 7))
        XCTAssertEqual(live.count, 1, "100 ms chunks")
        let rest = session.finish()
        let sizes = try (live + rest).map { try XCTUnwrap(Data(base64Encoded: try XCTUnwrap(object($0)["audio_base_64"] as? String))).count }
        XCTAssertEqual(sizes.reduce(0, +), 64_000, "two seconds")
        XCTAssertEqual(sizes.last, 0)
        XCTAssertEqual(try object(XCTUnwrap(rest.last))["commit"] as? Bool, true)
        XCTAssertTrue(sizes.dropLast().allSatisfy { $0 == 3200 })
        XCTAssertNil(session.transcript)
        XCTAssertEqual(session.committed(" Hello "), "Hello")
        XCTAssertTrue(session.finish().isEmpty)
    }

    func testTheNameIsGivenOnceWithTheFirstSound() throws {
        for language in [nil, "en", "es", "ja", "ko", "zh"] { XCTAssertLessThan(ScribeRealtime.context(language: language).count, 50) }
        var session = ScribeSession(context: "Chibi")
        let messages = session.add(Data(count: 6400)) + session.finish()
        XCTAssertEqual(try messages.map { try object($0)["previous_text"] as? String }.compactMap { $0 }, ["Chibi"])
        XCTAssertEqual(try object(messages[0])["previous_text"] as? String, "Chibi")
    }

    func testLongPressCommitsInPartsAndWaitsForAllOfThem() throws {
        var session = ScribeSession()
        let live = session.add(Data(count: 32_000 * 60))
        XCTAssertEqual(try live.filter { try object($0)["commit"] as? Bool == true }.count, 2)
        XCTAssertNil(session.committed("one"))
        _ = session.finish()
        XCTAssertNil(session.committed("two"))
        XCTAssertEqual(session.committed("three"), "one two three")
    }

    func testScribeEvents() {
        XCTAssertEqual(ScribeRealtime.ServerEvent.decode(#"{"message_type":"committed_transcript","text":"Hi"}"#), .committed("Hi"))
        XCTAssertEqual(ScribeRealtime.ServerEvent.decode(#"{"message_type":"quota_exceeded","error":"x"}"#), .failed(code: "quota_exceeded"))
        XCTAssertEqual(ScribeRealtime.ServerEvent.decode(#"{"message_type":"partial_transcript","text":"H"}"#), .partial("H"))
        for text in [#"{"message_type":"session_started"}"#, "?"] {
            XCTAssertEqual(ScribeRealtime.ServerEvent.decode(text), .other)
        }
    }

    func testStreamingSpeechRequest() throws {
        let request = try ElevenLabs.streamRequest(text: "Hi", voiceId: "a/b", key: "secret")
        XCTAssertEqual(request.url?.absoluteString, "https://api.elevenlabs.io/v1/text-to-speech/a%2Fb/stream?output_format=pcm_24000")
        XCTAssertEqual(request.value(forHTTPHeaderField: "xi-api-key"), "secret")
        XCTAssertEqual(try object(String(decoding: XCTUnwrap(request.httpBody), as: UTF8.self))["model_id"] as? String, "eleven_flash_v2_5")
    }

    /// Feeds the reply one character at a time, as the slowest stream would.
    private func pieces(_ reply: String) -> [String] {
        var cutter = PocketChibiSentences(), output: [String] = [], soFar = ""
        for character in reply { soFar.append(character); output += cutter.update(soFar) }
        return output + cutter.finish(reply)
    }

    func testTheFirstSentenceIsReadyBeforeTheSecondArrives() {
        var cutter = PocketChibiSentences()
        XCTAssertEqual(cutter.update("You have three tasks."), [], "the sentence may go on: 3.5")
        XCTAssertEqual(cutter.update("You have three tasks. The"), ["You have three tasks."])
        XCTAssertEqual(cutter.finish("You have three tasks. The first is due."), ["The first is due."])
        XCTAssertEqual(cutter.finish("You have three tasks. The first is due."), [])
    }

    func testPiecesKeepEveryWordInOrder() {
        let reply = "Dr. Lee moved it to 3.5 hours, e.g. for J. Smith. That is the only change to the plan this week, as far as I can see! Anything else?"
        XCTAssertEqual(pieces(reply), ["Dr. Lee moved it to 3.5 hours, e.g. for J. Smith.",
                                       "That is the only change to the plan this week, as far as I can see!", "Anything else?"])
        let long = Array(repeating: "word", count: 300).joined(separator: " ")
        XCTAssertGreaterThan(pieces(long).count, 3)
        XCTAssertEqual(pieces(long).joined(separator: " ").split(separator: " ").filter { $0.hasPrefix("word") }.count, 300)
    }

    func testMarkdownAndCodeAreNotSpoken() {
        let spoken = pieces("Here **it** is:\n```\nlet a = 1. b\nlet c\n```\nDone now.").joined(separator: " ")
        XCTAssertFalse(spoken.contains("let"))
        XCTAssertFalse(spoken.contains("*"))
        XCTAssertTrue(spoken.contains("Code omitted."))
        XCTAssertTrue(spoken.hasSuffix("Done now."))
    }

    func testSoundsThatNobodySaidAreLeftOut() {
        func partial(_ text: String) -> ScribeRealtime.ServerEvent {
            .decode(#"{"message_type":"partial_transcript","text":"\#(text)"}"#)
        }
        XCTAssertEqual(partial("(dog barking)"), .partial(""))
        XCTAssertEqual(partial("[dog bark"), .partial(""))
        XCTAssertEqual(partial("Hey Chibi, (dog barking) what's due?"), .partial("Hey Chibi, what's due?"))
    }

    func testSilenceAheadLetsShortWordsThroughAtOnce() {
        var session = ScribeSession(eager: true)
        XCTAssertEqual(session.add(Data(count: ScribeRealtime.chunkBytes)).count, 21, "two seconds, then the voice")
        XCTAssertEqual(session.add(Data(count: ScribeRealtime.chunkBytes)).count, 1)
        XCTAssertEqual(session.finish().count, 1, "nothing left to pad")
    }
}
