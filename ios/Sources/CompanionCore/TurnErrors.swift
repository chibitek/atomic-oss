import Foundation

/// What kind of failure a turn error is, as the computer classified it
/// (`TurnErrorCategory` in shared/runtime-events.ts). The phone must never
/// turn a model failure on a reachable computer into "couldn't reach this
/// computer": only `connectivity`, or a genuine transport failure on this
/// side, is about the connection.
public enum TurnErrorCategory: String, Codable, CaseIterable, Sendable {
    /// The computer could not be reached.
    case connectivity
    /// The model or its provider failed to answer.
    case provider
    /// An account needs the person: a sign-in or a new key.
    case account
    /// Every engine the bot may use was tried or is resting.
    case failoverExhausted = "failover_exhausted"

    /// Tolerant reading of the wire value: an absent field, or a category a
    /// newer computer added, is nil rather than a failed decode.
    public init?(wire: String?) {
        guard let wire else { return nil }
        self.init(rawValue: wire)
    }
}

/// The words each category is shown with. Identical to the desktop's.
public enum TurnErrorPresentation {
    public static let providerMessage =
        "The AI model had a problem answering. Atomic tried your other accounts; please try again."

    /// The person-facing line for a categorized error. `serverText` is what
    /// the computer said; `account` and `failover_exhausted` already arrive in
    /// plain language naming the account and where to fix it, so they are
    /// shown as they are. Nil for `connectivity`, which keeps the existing
    /// reachability wording chosen by `ComputerConnectionProblem`.
    public static func message(for category: TurnErrorCategory, serverText: String) -> String? {
        switch category {
        case .connectivity: return nil
        case .provider: return providerMessage
        case .account, .failoverExhausted: return serverText
        }
    }

    /// A transcript error line reads "error: <message>"; the message is the
    /// part after that prefix.
    public static func strippingErrorPrefix(_ text: String) -> String {
        let prefix = "error: "
        guard text.hasPrefix(prefix) else { return text }
        return String(text.dropFirst(prefix.count))
    }
}

extension Message {
    /// Older computers followed a finished answer with this line whenever one
    /// tool call in it had failed or been denied. The call already says so,
    /// so a chat that saved the line leaves it out.
    var isRetiredFailure: Bool {
        guard kind == .activity, let name = tool?.name,
              let start = name.range(of: "One or more tool operations ") else { return false }
        let before = name[..<start.lowerBound], after = name[start.upperBound...]
        return (before == "error: " || (before.hasPrefix("Incident: ") && before.hasSuffix("\"")))
            && (after.hasPrefix("were denied") || after.hasPrefix("failed or were denied"))
    }
}

/// The computer answered an HTTP request with an error and said what kind
/// of failure it was. It answered, so this is never a reachability problem
/// unless the category itself says `connectivity`.
public struct ComputerReportedError: Error, LocalizedError, Equatable, Sendable {
    public let status: Int
    public let message: String
    public let category: TurnErrorCategory

    public init(status: Int, message: String, category: TurnErrorCategory) {
        self.status = status
        self.message = message
        self.category = category
    }

    public var errorDescription: String? {
        TurnErrorPresentation.message(for: category, serverText: message) ?? message
    }
}

extension ToolActivity {
    /// The category the computer put on this error line, when it did.
    public var category: TurnErrorCategory? {
        guard ok == false else { return nil }
        return TurnErrorCategory(wire: errorCategory)
    }

    /// What to show for this chip. A categorized error is worded the way the
    /// desktop words it; everything else, including an uncategorized error
    /// from an older computer, is the computer's own text, unchanged.
    public var displayName: String {
        guard let category else { return name }
        if category == .connectivity { return name }
        return TurnErrorPresentation.message(
            for: category,
            serverText: TurnErrorPresentation.strippingErrorPrefix(name)
        ) ?? name
    }
}

extension Message {
    /// The error category of a bot error line, read from the activity's tool
    /// (the server's shape) or the message itself (accepted too).
    public var turnErrorCategory: TurnErrorCategory? {
        tool?.category ?? (role == .bot ? TurnErrorCategory(wire: errorCategory) : nil)
    }
}

extension ConnectionAdvice {
    /// True only when the phone failed to reach the computer: URL loading
    /// failed (DNS, TLS, refused, timed out, offline), a gateway in front of
    /// the computer answered without a word from Atomic, or the computer
    /// itself categorized the failure as connectivity. An error the computer
    /// answered with — a model or account failure, a 500 carrying Atomic's
    /// own message — is not a connection problem, whatever its status code.
    public static func isConnectivityFailure(_ error: Error) -> Bool {
        if let reported = error as? ComputerReportedError {
            return reported.category == .connectivity
        }
        if error is URLError || error is CompanionHealthError || error is PairingRouteError { return true }
        if let apiError = error as? APIError {
            switch apiError {
            case .transport:
                return true
            case let .status(code, message):
                let gateway = (502...504).contains(code) || (520...530).contains(code)
                return gateway && message == nil
            case .badURL:
                return false
            }
        }
        return (error as NSError).domain == NSURLErrorDomain
    }
}
