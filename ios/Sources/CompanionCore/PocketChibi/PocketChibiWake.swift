// "Hey Chibi" in a transcript. Speech recognition spells the name many ways, so
// the match goes by sound, and the greeting in front of it is always required.
import Foundation

public enum PocketChibiWake: Equatable, Sendable {
    case question(String)
    /// The name with nothing after it: the person is about to ask.
    case called
    /// Asked to be quiet.
    case stop

    /// How long speech after "Hey Chibi" alone needs no name.
    public static let patience = Duration.seconds(12)

    private static let gap = #"[\s\p{P}]*"#
    private static let pattern: NSRegularExpression = {
        // The start of "Hey" is easily lost, so speech may also open with the name, set off by punctuation.
        let nameFirst = #"\A\#(gap)(?:t?ch|tj|t|g|j)(?:i|ee|ea)(?:bb?|pp?)(?:i|y|ie|ee|ey|ea)(?=\s*(?:[\p{P}]|\z))"#
        let latin = #"(?<![\p{L}\p{N}])(?:hey+|hay|hei|hej|hi|ey|ay|oye|hola)\#(gap)(?:(?:t?ch|sh|s|c|j|k)(?:i|e|y|ee|ea)[\s\-]?(?:bb?|pp?|vv?)(?:i|y|e|ie|ee|ey|ea)|c\.?[\s\-]?b\.?)(?![\p{L}\p{N}])"#
        let japanese = #"(?:ヘイ|へい|ヘーイ|ハイ|ねえ|ねぇ|ねー|hey)\#(gap)(?:チビ|ちび|チビー|ちびー|シビ|チービー|chibi(?![a-z]))(?:ちゃん|チャン)?"#
        let korean = #"(?:헤이|해이|하이|야|저기|hey)\#(gap)(?:치비|찌비|시비|취비|chibi(?![a-z]))(?:야|아)?"#
        let chinese = #"(?:嘿|嗨|黑|喂|hey)\#(gap)(?:奇比|奇碧|奇逼|吉比|七比|赤壁|赤比|池比|琪比|奇b|chibi(?![a-z]))"#
        // "Chibi what's the weather": the greeting was lost and there is no pause, but a request follows.
        let request = #"\A\#(gap)(?:chibi|chibby|chiby|cheebee|cheebie|chibbi)(?=\s+(?:what|what[’']?s|how|how[’']?s|who|who[’']?s|when|where|why|tell|set|stop|show|give|please|remind|play|add|close|create|turn|check|read|qué|cómo|dime|pon)(?![\p{L}\p{N}]))"#
        // A sentence that opens with a greeting is most likely for Chibi, so a rougher match is enough: "Hey TV", "Hey Chewie", "Hey Debbie".
        let opening = #"(?:\A|(?<=[.!?。！？…]))\#(gap)(?:hey+|hay|hei|hej|hi|ey|ay|oye|hola)\#(gap)(?:(?:t?ch|ts|tj|sh|[tdgjcskzqx])(?:i|e|ie|ee|ea|y)(?:[\s\-]?(?:bb?|pp?|vv?)|mm?|w)(?:i|y|ie|ee|ey|ea|a)|[tdgcjz]\.?[\s\-]?[bpv]\.?)(?![\p{L}\p{N}])"#
        return try! NSRegularExpression(pattern: [nameFirst, request, opening, latin, japanese, korean, chinese].map { "(?:\($0))" }.joined(separator: "|"), options: .caseInsensitive)
    }()
    private static let stops: Set<String> = [
        "stop", "stop it", "stop talking", "please stop", "stop please", "quiet", "be quiet", "never mind", "nevermind",
        "please be quiet", "be quiet please", "quiet please", "chibi be quiet", "be quiet chibi", "can you be quiet", "hush", "silence", "stop listening", "go to sleep",
        "wait", "hold on", "wait a minute", "wait a second", "shut up", "chibi stop", "stop chibi", "espera",
        "para", "basta", "cállate", "silencio", "止めて", "とめて", "やめて", "ストップ", "静かにして", "그만", "그만해", "멈춰", "조용히 해", "停", "停止", "停下", "别说了", "安静",
    ]

    /// The same phrases as words, for speech over an answer.
    private static let stopWords = Set(stops.map(PocketChibiInterruption.tokens))
    static func isStop(_ words: [String]) -> Bool { stopWords.contains(words) }
    /// Clear enough to count between other talk, where "wait" or "hold on" may be meant for someone else.
    private static let firmStops = Set([
        "stop", "stop it", "stop talking", "please stop", "stop please", "be quiet", "please be quiet", "be quiet please", "chibi be quiet", "be quiet chibi", "can you be quiet", "shut up", "chibi stop", "stop chibi",
        "basta", "cállate", "silencio", "止めて", "とめて", "やめて", "ストップ", "그만", "그만해", "멈춰", "停", "停止", "停下", "别说了",
    ].map(PocketChibiInterruption.tokens))
    static func isFirmStop(_ words: [String]) -> Bool { firmStops.contains(words) }

    /// nil when the speech was not for Chibi. `invited` is true just after "Hey Chibi" alone.
    public static func read(_ transcript: String, invited: Bool) -> PocketChibiWake? {
        let edges = CharacterSet.whitespacesAndNewlines.union(.punctuationCharacters)
        let whole = NSRange(transcript.startIndex..., in: transcript)
        let rest: Substring
        if let match = pattern.firstMatch(in: transcript, range: whole), let range = Range(match.range, in: transcript) {
            rest = transcript[range.upperBound...]
        } else {
            guard invited else { return nil }
            rest = transcript[...]
        }
        let bare = rest.trimmingCharacters(in: edges)
        if bare.isEmpty { return invited && rest.count == transcript.count ? nil : .called }
        if stops.contains(bare.lowercased()) { return .stop }
        // Punctuation at the end belongs to the question.
        return .question(String(rest.drop { $0.unicodeScalars.allSatisfy(edges.contains) }).trimmingCharacters(in: .whitespacesAndNewlines))
    }

    private static let greeting = try! NSRegularExpression(pattern: #"(?<![\p{L}\p{N}])(?:hey+|hay|hei|oye|hola|ヘイ|헤이|嘿)(?![\p{L}\p{N}])"#, options: .caseInsensitive)
    public static func greets(_ transcript: String) -> Bool { greeting.firstMatch(in: transcript, range: NSRange(transcript.startIndex..., in: transcript)) != nil }

    /// A few words of speech that was ignored, from its last greeting or else its start, so the person can see how their "Hey Chibi" was heard.
    public static func opening(of transcript: String) -> String? {
        let whole = NSRange(transcript.startIndex..., in: transcript)
        let start = greeting.matches(in: transcript, range: whole).last.flatMap { Range($0.range, in: transcript)?.lowerBound } ?? transcript.startIndex
        let words = transcript[start...].split(whereSeparator: \.isWhitespace)
        guard let first = words.first else { return nil }
        // Chinese and Japanese are written without spaces.
        return first.count > 12 ? String(first.prefix(6)) : words.prefix(3).joined(separator: " ")
    }

    /// What Chibi says to "Hey Chibi" alone.
    public static func reply(language: String?) -> String {
        switch language?.prefix(2) {
        case "es": "¿Sí?"
        case "ja": "はい？"
        case "ko": "네?"
        case "zh": "我在。"
        case "pt": "Sim?"
        default: "Yes?"
        }
    }
}

/// When the person can talk to Chibi without saying "Hey Chibi" again: after the name alone,
/// and after an answer, so "which city?" can be answered with just a city.
public struct PocketChibiInvitation: Sendable {
    private var calledUntil: ContinuousClock.Instant?
    private var answeredAt: ContinuousClock.Instant?
    private var hushed = false

    public init() {}
    public mutating func called(at now: ContinuousClock.Instant) { calledUntil = now + PocketChibiWake.patience; hushed = false }
    /// The speaker went quiet.
    public mutating func answered(at now: ContinuousClock.Instant) { if !hushed { answeredAt = now } }
    /// One question per invitation.
    public mutating func used() { calledUntil = nil; answeredAt = nil; hushed = false }
    /// Asked to be quiet: only the name is an invitation now.
    public mutating func hush() { calledUntil = nil; answeredAt = nil; hushed = true }

    /// Speech that began before the answer ended does not count: it may be Chibi's own voice.
    public func covers(began: ContinuousClock.Instant, now: ContinuousClock.Instant) -> Bool {
        if let calledUntil, now < calledUntil { return true }
        guard let answeredAt else { return false }
        return began >= answeredAt && began < answeredAt + PocketChibiWake.patience
    }
}
