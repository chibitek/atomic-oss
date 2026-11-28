// Hooks for phase 2's command mode (decision 4): "Chibi, ..." spoken while
// dictating becomes an instruction for Chibi and is cut out of the text.
// Phase 1 ships this switched off: `WakePhrase.split` with `enabled: false`
// returns the take untouched, and the helper's router is `NoCommandRouter`.
// Chibi never speaks replies aloud by default.
import Foundation

public protocol CommandRouter: Sendable {
    /// An instruction heard after the wake phrase. Phase 2 sends it to
    /// Atomic over the bridge ("command" message) and shows Chibi's reply.
    func route(instruction: String, context: CommandContext)
}

public struct CommandContext: Equatable, Sendable {
    public var bundleId: String?
    public var appName: String?
    public init(bundleId: String?, appName: String?) {
        self.bundleId = bundleId
        self.appName = appName
    }
}

/// Phase 1: command mode is not built yet, so instructions go nowhere.
public struct NoCommandRouter: CommandRouter {
    public init() {}
    public func route(instruction: String, context: CommandContext) {}
}

public enum WakePhrase {
    /// "Chibi," only (decision 4). Matched at the start of the take or of a
    /// sentence, and only with the comma, so "I asked Chibi about it" stays text.
    static let pattern = try! NSRegularExpression(pattern: #"(?:^|(?<=[.!?]\s))chibi,\s*([^.!?]+[.!?]?)"#, options: [.caseInsensitive])

    public static func split(_ text: String, enabled: Bool) -> (dictation: String, instructions: [String]) {
        guard enabled else { return (text, []) }
        var instructions: [String] = []
        var dictation = text
        let matches = pattern.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed()
        for match in matches {
            guard let whole = Range(match.range, in: dictation), let body = Range(match.range(at: 1), in: dictation) else { continue }
            instructions.insert(dictation[body].trimmingCharacters(in: .whitespaces), at: 0)
            dictation.removeSubrange(whole)
        }
        return (dictation.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "  ", with: " "), instructions)
    }
}
