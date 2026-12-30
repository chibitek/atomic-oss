// Two fail-closed gates, ported from Mabel (MIT, Chibitek, Inc.):
//
// - TranscriptIntegrity: what the speech engine returned for one chunk is
//   dropped, never pasted, when it is empty, a known silence hallucination
//   ("thanks for watching"), low confidence, or a repetition loop. This is
//   the "word salad on long takes" fix (Mabel PR #37) plus a loop check.
// - CleanupGuard: what auto-correct returned is used only when it is still
//   the same utterance: plain text, no reasoning, close in length, no new
//   numbers or names, most of the spoken words kept and no words added
//   beyond the ones it replaced. Otherwise the
//   deterministic text is inserted (Mabel's accept_or_fail_closed, and the
//   mabel-llm-test lesson that models leak their reasoning).
import Foundation

public enum TranscriptIntegrity {
    /// Chunk confidence below this is treated as invented or degraded.
    public static let minimumConfidence: Double = 0.40

    static let silenceHallucinations: [[String]] = [
        "thanks for watching", "thank you for watching", "thanks for watching please subscribe",
        "please subscribe", "like and subscribe", "thank you", "thanks", "you", "okay", "ok", "bye",
    ].map(words)

    public static func words(_ text: String) -> [String] {
        text.split(whereSeparator: { $0.isWhitespace }).map { word in
            String(word.unicodeScalars.filter { CharacterSet.alphanumerics.contains($0) }).lowercased()
        }.filter { !$0.isEmpty }
    }

    /// The chunk's text, or nil when it must not be inserted.
    public static func accept(_ text: String, confidence: Double? = nil) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let tokens = words(trimmed)
        if tokens.isEmpty { return nil }
        if silenceHallucinations.contains(tokens) { return nil }
        if let confidence, confidence.isFinite, confidence > 0, confidence < minimumConfidence { return nil }
        return collapseLoops(trimmed)
    }

    /// One chunk's confidence from per-word scores, weighted by length so a
    /// short confident "the" does not carry a run of guessed words. Nil when
    /// the engine gave none.
    public static func confidence(_ runs: [(length: Int, confidence: Double)]) -> Double? {
        let scored = runs.filter { $0.length > 0 && $0.confidence.isFinite }
        let total = scored.reduce(0) { $0 + $1.length }
        guard total > 0 else { return nil }
        return scored.reduce(0) { $0 + Double($1.length) * $1.confidence } / Double(total)
    }

    /// A decoder stuck in a loop repeats a phrase over and over ("and then and
    /// then and then ..."). Keep the phrase twice at most.
    public static func collapseLoops(_ text: String) -> String {
        var tokens = text.split(separator: " ", omittingEmptySubsequences: true).map(String.init)
        guard tokens.count >= 6 else { return text }
        var changed = false
        for size in 1...4 {
            var index = 0
            while index + size * 3 <= tokens.count {
                let phrase = tokens[index..<index + size].map { $0.lowercased() }
                var repeats = 1
                while index + size * (repeats + 1) <= tokens.count,
                      tokens[(index + size * repeats)..<(index + size * (repeats + 1))].map({ $0.lowercased() }) == phrase {
                    repeats += 1
                }
                if repeats >= 3 {
                    tokens.removeSubrange((index + size * 2)..<(index + size * repeats))
                    changed = true
                }
                index += 1
            }
        }
        return changed ? tokens.joined(separator: " ") : text
    }

    /// Join accepted chunks of one take.
    public static func merge(_ parts: [String]) -> String {
        parts.compactMap { accept($0) }.joined(separator: " ")
    }
}

public enum CleanupVerdict: Equatable, Sendable {
    case accepted(String)
    case rejected(String)
}

public enum CleanupGuard {
    static let reasoningMarkers = [
        "<think", "</think", "<|", "here is", "here's", "corrected text", "corrected version", "i have corrected",
        "i've corrected", "i corrected", "as an ai", "sure,", "sure!", "certainly", "the text", "output:", "```",
    ]

    static let stopWords: Set<String> = ["the", "and", "that", "this", "with", "from", "you", "are", "was", "for", "but", "not", "have", "has", "had", "can", "all", "yes"]

    static func contentTokens(_ text: String) -> [String] {
        TranscriptIntegrity.words(text).filter { $0.count >= 4 && !stopWords.contains($0) }
    }

    /// Share of the input's content words still in the output; nil when the
    /// input is too short for the ratio to mean anything.
    public static func overlap(_ input: String, _ output: String) -> Double? {
        let tokens = contentTokens(input)
        guard tokens.count >= 4 else { return nil }
        let kept = Set(contentTokens(output))
        return Double(tokens.filter { kept.contains($0) }.count) / Double(tokens.count)
    }

    static func numbers(_ text: String) -> Set<String> {
        var found = Set<String>()
        let regex = try! NSRegularExpression(pattern: #"\d+"#)
        for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            if let range = Range(match.range, in: text) { found.insert(String(text[range])) }
        }
        return found
    }

    /// Capitalized words that are not at the start of a sentence: names.
    static func names(_ text: String) -> Set<String> {
        var found = Set<String>()
        var sentenceStart = true
        for raw in text.split(whereSeparator: { $0.isWhitespace }) {
            let word = String(raw)
            let bare = word.trimmingCharacters(in: CharacterSet.punctuationCharacters.union(.symbols))
            if !sentenceStart, let first = bare.first, first.isUppercase, bare.lowercased() != "i", !bare.hasPrefix("I'") {
                found.insert(bare.lowercased())
            }
            sentenceStart = word.last.map { ".!?:".contains($0) } ?? false
        }
        return found
    }

    /// Strip what a model wraps around an answer: surrounding quotes.
    public static func unwrap(_ output: String) -> String {
        var text = output.trimmingCharacters(in: .whitespacesAndNewlines)
        for (open, close) in [("\"", "\""), ("“", "”"), ("'", "'")] where text.count >= 2 && text.hasPrefix(open) && text.hasSuffix(close) {
            text = String(text.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return text
    }

    public static func check(input: String, output: String) -> CleanupVerdict {
        let cleaned = unwrap(output)
        if cleaned.isEmpty { return .rejected("empty") }
        let lower = cleaned.lowercased()
        let inputLower = input.lowercased()
        for marker in reasoningMarkers where lower.contains(marker) && !inputLower.contains(marker) {
            return .rejected("reasoning")
        }
        let inLength = Double(input.trimmingCharacters(in: .whitespacesAndNewlines).count)
        let outLength = Double(cleaned.count)
        // plus or minus 20 percent, with slack for very short takes
        if abs(outLength - inLength) > max(8, inLength * 0.2) { return .rejected("length") }
        let newlines = cleaned.filter { $0 == "\n" }.count
        if newlines > input.filter({ $0 == "\n" }).count + 1 { return .rejected("structure") }
        if !numbers(cleaned).isSubset(of: numbers(input)) { return .rejected("new-number") }
        let inputWords = Set(TranscriptIntegrity.words(input))
        if names(cleaned).contains(where: { !inputWords.contains(TranscriptIntegrity.words($0).joined()) }) { return .rejected("new-name") }
        if let ratio = overlap(input, cleaned), ratio < 0.6 { return .rejected("overlap") }
        // a correction swaps a misheard word for the right one; words with
        // nothing taken out for them were never said
        let spoken = Set(contentTokens(input)), written = Set(contentTokens(cleaned))
        if written.subtracting(spoken).count > spoken.subtracting(written).count + 1 { return .rejected("added") }
        return .accepted(cleaned)
    }
}
