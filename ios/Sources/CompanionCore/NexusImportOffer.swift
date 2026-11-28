import Foundation

/// What the computer says to show for the Nexus memory-import offer
/// (`GET /api/nexus-memory/import-offer`). The computer checks the Chibitek
/// sign-in first and decides; the phone only shows the result. `consentCopy`
/// is Nexus's text, shown word for word.
public struct NexusImportOffer: Decodable, Equatable, Sendable {
    public enum Status: String, Decodable, Sendable { case hidden, signIn, offer }

    public let status: Status
    /// `signed_out` or `expired` when `status == .signIn`.
    public let reason: String?
    public let consentCopy: String?
    /// The handoff, word for word, plus the one line asking to save it.
    public let message: String?
    public let botId: String?

    public init(status: Status, reason: String? = nil, consentCopy: String? = nil, message: String? = nil, botId: String? = nil) {
        self.status = status
        self.reason = reason
        self.consentCopy = consentCopy
        self.message = message
        self.botId = botId
    }

    /// Unknown future statuses decode as hidden: never put an error in the way.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let raw = try c.decodeIfPresent(String.self, forKey: .status) ?? "hidden"
        status = Status(rawValue: raw) ?? .hidden
        reason = try c.decodeIfPresent(String.self, forKey: .reason)
        consentCopy = try c.decodeIfPresent(String.self, forKey: .consentCopy)
        message = try c.decodeIfPresent(String.self, forKey: .message)
        botId = try c.decodeIfPresent(String.self, forKey: .botId)
    }

    private enum CodingKeys: String, CodingKey { case status, reason, consentCopy, message, botId }

    /// The consent copy without its last line (the two choices), which the
    /// phone draws as real buttons: [paragraph].
    public var paragraphs: [String] {
        guard let copy = consentCopy else { return [] }
        var blocks = copy.components(separatedBy: "\n\n")
        if let last = blocks.last, last.contains("[") && last.contains("]") && !last.contains(".") { blocks.removeLast() }
        return blocks
    }

    public var yesLabel: String { Self.choice(consentCopy, at: 0) ?? "Yes, copy my memories to Nexus" }
    public var notNowLabel: String { Self.choice(consentCopy, at: 1) ?? "Not now" }

    static func choice(_ copy: String?, at index: Int) -> String? {
        guard let last = copy?.components(separatedBy: "\n\n").last else { return nil }
        var labels: [String] = []
        var rest = Substring(last)
        while let open = rest.firstIndex(of: "["), let close = rest[open...].firstIndex(of: "]") {
            labels.append(String(rest[rest.index(after: open)..<close]))
            rest = rest[rest.index(after: close)...]
        }
        return labels.indices.contains(index) ? labels[index] : nil
    }
}

public enum NexusImportAnswer: String, Sendable { case `import`, decline }
