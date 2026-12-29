import XCTest
@testable import CompanionCore

@MainActor final class PhoneWebSearchTests: XCTestCase {
    private var asked: [(String, [String: PhoneToolJSON])] = []

    private func web(_ question: String = "How did the Knicks do?", answer: String = #"{"content":[{"text":"Title: Recap\nURL: https:\/\/example.com\/recap\nSpurs 93, Knicks 91"}]}"#) -> PhoneWebSearch {
        PhoneWebSearch(question: question) { [self] tool, arguments in asked.append((tool, arguments)); return answer }
    }

    func testSearchSendsOnlyAShortPhrase() async {
        let web = web()
        let found = await web.search(["query": .string(String(repeating: "a", count: 900))])
        XCTAssertTrue(found.contains("Knicks 91"))
        XCTAssertEqual(asked.first?.0, "web_search_exa")
        XCTAssertEqual(asked.first?.1["query"]?.stringValue?.count, 200)
        _ = await web.search(["query": .string("  ")])
        XCTAssertEqual(asked.count, 1)
    }

    func testReadsOnlyPagesFromTheResultsOrThePerson() async {
        let web = web("Read https://example.org/mine, please")
        for address in ["https://example.com/recap", "https://example.org/", "http://example.org/mine", "https://example.org/mine?q=secret"] {
            let refused = await web.page(["url": .string(address)])
            XCTAssertTrue(refused.hasPrefix("Not read."), address)
        }
        XCTAssertTrue(asked.isEmpty)
        _ = await web.page(["url": .string("https://example.org/mine")])
        _ = await web.search(["query": .string("knicks score")])
        _ = await web.page(["url": .string("https://example.com/recap")])
        XCTAssertEqual(asked.map(\.0), ["web_fetch_exa", "web_search_exa", "web_fetch_exa"])
    }

    func testAnUnreachableSearchSaysSo() async {
        let web = PhoneWebSearch(question: "") { _, _ in throw URLError(.notConnectedToInternet) }
        let answer = await web.search(["query": .string("news")])
        XCTAssertEqual(answer, PhoneWebSearch.unreachable)
    }

    func testComputersComeAfterThisIPhone() {
        let text = PocketChibiToolPolicy.instructions(language: "en", computers: ["Studio"])
        XCTAssertTrue(text.contains("Do everything you can on this iPhone first"))
        XCTAssertFalse(PocketChibiToolPolicy.instructions(language: "en").contains("on this iPhone first"))
    }

    /// Against the real service, only when asked for: ATOMIC_LIVE_WEB=1.
    func testLiveSearch() async throws {
        try XCTSkipUnless(ProcessInfo.processInfo.environment["ATOMIC_LIVE_WEB"] == "1")
        let web = PhoneWebSearch(question: "How did the Knicks do on Christmas?")
        let found = await web.search(["query": .string("New York Knicks final score December 25 2026")])
        XCTAssertTrue(found.contains("93") && found.contains("91"), String(found.prefix(300)))
    }
}
