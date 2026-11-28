// Local text analysis. Atomic Engineering, 2026-10-29.
// Shared by deterministic dictation cleanup and the desktop clipboard helper.
import Foundation
#if canImport(NaturalLanguage)
import NaturalLanguage
#endif

public struct TextEntity: Codable, Hashable, Sendable {
    public let text: String
    public let kind: String
}

public struct TextAnalysis: Codable, Equatable, Sendable {
    public let wordCount: Int
    public let sentenceCount: Int
    public let entities: [TextEntity]
    public let keyPhrases: [String]
    public let repeatedPhrases: [String]
    public let namedEntitiesAvailable: Bool
}

public enum LocalTextAnalyzer {
    public static func analyze(_ text: String) -> TextAnalysis {
        var words: [String] = []
        var wordRanges: [Range<String.Index>] = []
        var sentences = 0
        var entities: [TextEntity] = []
        #if canImport(NaturalLanguage)
        let tokenizer = NLTokenizer(unit: .word)
        tokenizer.string = text
        tokenizer.enumerateTokens(in: text.startIndex..<text.endIndex) { range, _ in
            let word = String(text[range])
            if word.contains(where: { $0.isLetter || $0.isNumber }) { words.append(word); wordRanges.append(range) }
            return true
        }
        let sentenceTokenizer = NLTokenizer(unit: .sentence)
        sentenceTokenizer.string = text
        sentenceTokenizer.enumerateTokens(in: text.startIndex..<text.endIndex) { range, _ in
            if text[range].contains(where: { $0.isLetter || $0.isNumber }) { sentences += 1 }
            return true
        }
        // Uses only installed OS language assets. Never requests downloads.
        let tagger = NLTagger(tagSchemes: [.nameType])
        tagger.string = text
        tagger.enumerateTags(in: text.startIndex..<text.endIndex, unit: .word, scheme: .nameType,
                             options: [.omitWhitespace, .omitPunctuation, .joinNames]) { tag, range in
            let kind: String?
            switch tag {
            case .personalName: kind = "person"
            case .organizationName: kind = "organization"
            case .placeName: kind = "place"
            default: kind = nil
            }
            if let kind { entities.append(TextEntity(text: String(text[range]), kind: kind)) }
            return true
        }
        if let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.date.rawValue) {
            for match in detector.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                if let range = Range(match.range, in: text) { entities.append(TextEntity(text: String(text[range]), kind: "date")) }
            }
        }
        let namedEntitiesAvailable = true
        #else
        if let regex = try? NSRegularExpression(pattern: #"[\p{L}\p{N}]+"#) {
            for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                if let range = Range(match.range, in: text) { words.append(String(text[range])); wordRanges.append(range) }
            }
        }
        sentences = text.components(separatedBy: CharacterSet(charactersIn: ".!?\n")).filter {
            $0.contains(where: { $0.isLetter || $0.isNumber })
        }.count
        let namedEntitiesAvailable = false
        #endif
        // Deterministic date/money candidates; no locale-dependent interpretation.
        for (kind, pattern) in [("date", #"\b\d{4}-\d{2}-\d{2}\b"#),
                                ("money", #"(?:[$€£¥]\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:USD|EUR|GBP|JPY)\b)"#)] {
            if let regex = try? NSRegularExpression(pattern: pattern) {
                for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
                    if let range = Range(match.range, in: text) { entities.append(TextEntity(text: String(text[range]), kind: kind)) }
                }
            }
        }
        let stop = Set(["the", "and", "for", "with", "that", "this", "from", "are", "was", "have", "will", "you", "your", "into"])
        var frequencies: [String: Int] = [:]
        var pairs: [String: Int] = [:]
        let lower = words.map { $0.lowercased() }
        for word in lower where word.count > 2 && word.contains(where: { $0.isLetter }) && !stop.contains(word) { frequencies[word, default: 0] += 1 }
        // ponytail: lexical key phrases, not semantic topics; model actions handle topics.
        for index in lower.indices.dropFirst() {
            let gap = text[wordRanges[index - 1].upperBound..<wordRanges[index].lowerBound]
            guard gap.allSatisfy({ $0 == " " || $0 == "\t" }),
                  lower[index - 1].contains(where: { $0.isLetter }), lower[index].contains(where: { $0.isLetter }) else { continue }
            let pair = lower[index - 1] + " " + lower[index]
            pairs[pair, default: 0] += 1
            if !stop.contains(lower[index - 1]) && !stop.contains(lower[index]) {
                frequencies[pair, default: 0] += 1
            }
        }
        func ranked(_ counts: [String: Int]) -> [String] {
            counts.keys.sorted { counts[$0] == counts[$1] ? $0 < $1 : counts[$0, default: 0] > counts[$1, default: 0] }
        }
        var unique: [TextEntity] = []
        var seen = Set<TextEntity>()
        for entity in entities where seen.insert(entity).inserted { unique.append(entity) }
        return TextAnalysis(wordCount: words.count, sentenceCount: sentences, entities: Array(unique.prefix(40)),
                            keyPhrases: Array(ranked(frequencies).prefix(8)),
                            repeatedPhrases: Array(ranked(pairs.filter { $0.value > 1 }).prefix(8)),
                            namedEntitiesAvailable: namedEntitiesAvailable)
    }
}
