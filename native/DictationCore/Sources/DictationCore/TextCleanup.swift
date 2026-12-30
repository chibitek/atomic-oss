// The deterministic cleanup pass (system-dictation-plan.md 4.4, pass 1). It
// always runs, needs no model and takes no measurable time, so the text that
// is inserted is never worse than this even when auto-correct is off, slow
// or refused. Ported in spirit from Mabel's rules pass (MIT, Chibitek, Inc.).
import Foundation

/// One entry from the person's word list: how it is heard, how it is written.
public struct DictionaryEntry: Codable, Equatable, Sendable {
    public var spoken: String
    public var written: String
    public init(spoken: String, written: String) {
        self.spoken = spoken
        self.written = written
    }
}

public enum DeterministicCleaner {
    /// Pass one always includes local analysis; pass two remains optional.
    public static func process(_ raw: String, vocabulary: [String] = [], dictionary: [DictionaryEntry] = []) -> (text: String, analysis: TextAnalysis) {
        let text = clean(raw, vocabulary: vocabulary, dictionary: dictionary)
        return (text, LocalTextAnalyzer.analyze(text))
    }

    /// Clean one take. `vocabulary` are words the person wants spelled their
    /// way ("Chibitek", "Mochii"): any casing of the word is rewritten to it.
    public static func clean(_ raw: String, vocabulary: [String] = [], dictionary: [DictionaryEntry] = []) -> String {
        var text = raw.replacingOccurrences(of: "\r\n", with: "\n")
        text = collapseSpaces(text)
        if text.isEmpty { return "" }
        text = scratchThat(text)
        text = removeFillers(text)
        text = spokenPunctuation(text)
        text = selfCorrections(text)
        text = applyDictionary(text, dictionary: dictionary)
        text = applyVocabulary(text, vocabulary: vocabulary)
        text = tidyPunctuation(text)
        text = capitalizeSentences(text)
        return text.trimmingCharacters(in: .whitespaces)
    }

    // MARK: - steps

    static func collapseSpaces(_ text: String) -> String {
        var out = replace(text, #"[ \t]+"#, with: " ")
        out = replace(out, #" *\n *"#, with: "\n")
        return out.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// "…the meeting is Monday. Scratch that." drops the sentence before it.
    static func scratchThat(_ text: String) -> String {
        var out = text
        let pattern = try! NSRegularExpression(pattern: #"(?i)[,.!?]?\s*\bscratch that\b[,.!?]?"#)
        while let match = pattern.firstMatch(in: out, range: NSRange(out.startIndex..., in: out)) {
            guard let range = Range(match.range, in: out) else { break }
            let before = out[..<range.lowerBound]
            // back to the end of the previous sentence (or line), never past it
            var cut = before.startIndex
            if let last = before.dropLast().lastIndex(where: { ".!?\n".contains($0) }) {
                cut = before.index(after: last)
            }
            out.replaceSubrange(cut..<range.upperBound, with: "")
        }
        return collapseSpaces(out)
    }

    static let fillerPattern = #"(?i)(^|[\s,])(?:um+|uh+|uhm+|erm+|hmm+|mm+)(?=$|[\s,.!?])[,]?"#

    static func removeFillers(_ text: String) -> String {
        let out = replace(text, fillerPattern, with: "$1")
        return collapseSpaces(replace(out, #"^[,\s]+"#, with: ""))
    }

    /// Spoken commands that always mean punctuation. "period" and "colon" are
    /// real words too ("the trial period"), so they count only at the end of
    /// the take or right before a new sentence.
    static func spokenPunctuation(_ text: String) -> String {
        var out = text
        let always: [(String, String)] = [
            (#"new paragraph"#, "\u{2029}"),
            (#"new ?line"#, "\u{2028}"),
            (#"question mark"#, "?"),
            (#"exclamation (?:mark|point)"#, "!"),
            (#"semicolon"#, ";"),
            (#"full stop"#, "."),
            (#"comma"#, ","),
        ]
        for (spoken, mark) in always {
            out = replace(out, #"(?i)[ ,]*\b"# + spoken + #"\b[,.]?"#, with: mark)
        }
        for (spoken, mark) in [("period", "."), ("colon", ":")] {
            // at the very end, or followed by a capitalized word
            out = replace(out, #"[ ,]*\b(?i:"# + spoken + #")\b[,.]?(?=\s*$|\s+\p{Lu})"#, with: mark)
        }
        out = out.replacingOccurrences(of: "\u{2029}", with: "\n\n")
        out = out.replacingOccurrences(of: "\u{2028}", with: "\n")
        return out
    }

    static let weekdays = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
    static let months = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
    static let numberWords = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"]

    static func wordClass(_ word: String) -> String? {
        let lower = word.lowercased()
        if weekdays.contains(lower) { return "weekday" }
        if months.contains(lower) { return "month" }
        if numberWords.contains(lower) || lower.allSatisfy(\.isNumber) { return "number" }
        if lower.hasSuffix("am") || lower.hasSuffix("pm") { return "time" }
        return nil
    }

    /// "Tuesday, no, Wednesday" becomes "Wednesday". Only when both sides are
    /// the same kind of thing (two days, two months, two numbers), so a real
    /// "no" in a sentence is never eaten.
    static func selfCorrections(_ text: String) -> String {
        let pattern = try! NSRegularExpression(pattern: #"\b([\p{L}\p{N}:]+),? (?:no|sorry|I mean|no wait),? ([\p{L}\p{N}:]+)\b"#, options: [.caseInsensitive])
        var out = text
        var searchFrom = out.startIndex
        while searchFrom < out.endIndex,
              let match = pattern.firstMatch(in: out, range: NSRange(searchFrom..., in: out)),
              let whole = Range(match.range, in: out),
              let first = Range(match.range(at: 1), in: out),
              let second = Range(match.range(at: 2), in: out) {
            let a = String(out[first]), b = String(out[second])
            if let kind = wordClass(a), kind == wordClass(b) {
                out.replaceSubrange(whole, with: b)
                searchFrom = out.startIndex
            } else {
                searchFrom = whole.upperBound
            }
        }
        return out
    }

    static func applyDictionary(_ text: String, dictionary: [DictionaryEntry]) -> String {
        var out = text
        for entry in dictionary {
            let spoken = entry.spoken.trimmingCharacters(in: .whitespaces)
            guard !spoken.isEmpty else { continue }
            out = replace(out, #"(?i)\b"# + NSRegularExpression.escapedPattern(for: spoken) + #"\b"#,
                          with: NSRegularExpression.escapedTemplate(for: entry.written))
        }
        return out
    }

    static func applyVocabulary(_ text: String, vocabulary: [String]) -> String {
        var out = text
        for word in vocabulary {
            let written = word.trimmingCharacters(in: .whitespaces)
            guard written.count >= 2 else { continue }
            out = replace(out, #"(?i)\b"# + NSRegularExpression.escapedPattern(for: written) + #"\b"#,
                          with: NSRegularExpression.escapedTemplate(for: written))
        }
        return out
    }

    static func tidyPunctuation(_ text: String) -> String {
        var out = text
        out = replace(out, #" +([,.;:!?])"#, with: "$1")
        out = replace(out, #",([.!?;:])"#, with: "$1")
        out = replace(out, #"([.!?;:]),"#, with: "$1")
        out = replace(out, #",{2,}"#, with: ",")
        out = replace(out, #"\.{2}(?!\.)"#, with: ".")
        out = replace(out, #"([,;:!?])(?=[\p{L}\p{N}])"#, with: "$1 ")
        out = replace(out, #"(?<=[\p{L}])\.(?=[\p{Lu}])"#, with: ". ")
        out = replace(out, #"^[,;:.]+\s*"#, with: "")
        out = replace(out, #"\n[,;:.]+\s*"#, with: "\n")
        out = replace(out, #"[ \t]+"#, with: " ")
        out = replace(out, #" *\n *"#, with: "\n")
        return out
    }

    static func capitalizeSentences(_ text: String) -> String {
        var chars = Array(text)
        var capitalizeNext = true
        for index in chars.indices {
            let char = chars[index]
            if capitalizeNext, char.isLetter {
                chars[index] = Character(char.uppercased())
                capitalizeNext = false
            } else if ".!?\n".contains(char) {
                capitalizeNext = true
            } else if !char.isWhitespace, !"\"'(“‘".contains(char) {
                capitalizeNext = false
            }
        }
        return String(chars)
    }

    static func replace(_ text: String, _ pattern: String, with template: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return text }
        return regex.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
    }
}
