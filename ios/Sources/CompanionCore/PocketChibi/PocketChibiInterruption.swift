// Tells a person talking over an answer from the answer itself, which the
// microphone also hears faintly.
import Foundation

public enum PocketChibiInterruption {
    /// Two new words, or about as much Chinese or Japanese. One word may be a noise.
    private static let enough = 2.0
    /// This many words in a row that Chibi is also saying are most likely its own voice.
    private static let echoRun = 2

    /// How much was said, to compare with later versions of the same speech.
    public static func count(_ text: String) -> Int { tokens(text).count }

    /// Whether someone said "stop" over the answer. With other talk around it, it has to be
    /// a sentence of its own that Chibi is not saying itself.
    public static func stops(_ heard: String, over answer: String, skipping: Int = 0) -> Bool {
        let said = Set(sentences(answer).map { once(tokens($0)) })
        var count = 0, new: [[String]] = []
        for part in sentences(heard) {
            let words = tokens(part)
            if !words.isEmpty, count >= skipping { new.append(once(words)) }
            count += words.count
        }
        return new.contains { !said.contains($0) && (PocketChibiWake.isFirmStop($0) || new.count == 1 && PocketChibiWake.isStop($0)) }
    }
    /// "Stop stop stop" as "stop".
    private static func once(_ words: [String]) -> [String] {
        words.enumerated().filter { $0.offset == 0 || words[$0.offset - 1] != $0.element }.map(\.element)
    }
    /// The text cut after each punctuation mark, which stays with the words before it.
    private static func sentences(_ text: String) -> [String] {
        var parts = [""]
        for character in text {
            parts[parts.count - 1].append(character)
            if ".,!?;:\u{2026}\u{3002}\u{3001}\u{FF01}\u{FF1F}\u{FF0C}".contains(character) { parts.append("") }
        }
        return parts.filter { !$0.isEmpty }
    }

    /// Whether `heard` is a person. `skipping` leaves out words said before the answer could be heard.
    public static func interrupts(_ heard: String, over answer: String, skipping: Int = 0) -> Bool {
        let new = Array(tokens(heard).dropFirst(skipping))
        guard !new.isEmpty else { return false }
        if PocketChibiWake.isStop(new) { return true }
        let said = tokens(answer)
        var echo = Array(repeating: false, count: new.count)
        for start in new.indices {
            for other in said.indices where said[other] == new[start] {
                var length = 1
                while start + length < new.count, other + length < said.count, new[start + length] == said[other + length] { length += 1 }
                if length >= echoRun { for index in start..<(start + length) { echo[index] = true } }
            }
        }
        let own = zip(new, echo).filter { !$1 }.map(\.0)
        return own.count * 2 >= new.count && own.reduce(0) { $0 + weight($1) } >= enough
    }

    private static func weight(_ token: String) -> Double { token.unicodeScalars.contains(where: isIdeograph) ? 0.5 : 1 }

    /// Lowercase words. Chinese and Japanese have no spaces, so each character counts by itself.
    static func tokens(_ text: String) -> [String] {
        var result: [String] = [], word = ""
        for character in text.lowercased() {
            if character.unicodeScalars.contains(where: isIdeograph) {
                if !word.isEmpty { result.append(word); word = "" }
                result.append(String(character))
            } else if character.isLetter || character.isNumber {
                word.append(character)
            } else if character != "'" && character != "\u{2019}" {
                if !word.isEmpty { result.append(word); word = "" }
            }
        }
        return word.isEmpty ? result : result + [word]
    }
    private static func isIdeograph(_ scalar: Unicode.Scalar) -> Bool {
        (0x3040...0x30FF).contains(scalar.value) || (0x3400...0x9FFF).contains(scalar.value)
    }
}
