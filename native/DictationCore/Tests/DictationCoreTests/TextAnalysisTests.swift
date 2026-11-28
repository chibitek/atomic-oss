import XCTest
@testable import DictationCore

final class TextAnalysisTests: XCTestCase {
    func testLocalAnalysisDoesNotChangeText() {
        let text = "Project review costs $42 on 2026-10-29. Project review starts tomorrow."
        let result = LocalTextAnalyzer.analyze(text)
        XCTAssertEqual(result.sentenceCount, 2)
        XCTAssertGreaterThan(result.wordCount, 8)
        XCTAssertTrue(result.entities.contains(TextEntity(text: "$42", kind: "money")))
        XCTAssertTrue(result.entities.contains(TextEntity(text: "2026-10-29", kind: "date")))
        XCTAssertTrue(result.repeatedPhrases.contains("project review"))
        XCTAssertFalse(result.keyPhrases.contains("29 project"))
        XCTAssertFalse(LocalTextAnalyzer.analyze("End. Start. End. Start.").repeatedPhrases.contains("end start"))
        XCTAssertEqual(LocalTextAnalyzer.analyze("").wordCount, 0)
        XCTAssertEqual(LocalTextAnalyzer.analyze("  \n").sentenceCount, 0)
        let cleaned = DeterministicCleaner.process("um hello comma world")
        XCTAssertEqual(cleaned.text, "Hello, world")
        XCTAssertEqual(cleaned.analysis.wordCount, 2)
    }
}
