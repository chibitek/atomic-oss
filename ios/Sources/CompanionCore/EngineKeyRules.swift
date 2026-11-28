import Foundation

/// The desktop's key checks (src/lib/engine-key.ts `validateApiKey` and
/// `TEAM_KEY_CREDENTIAL`), for the phone's secure key card. A key a bot asks
/// for is typed into a masked SecureField (Password AutoFill works), checked
/// here, then sealed with HPKE for the paired computer (PhoneSecretCrypto),
/// which stores it in its own secure store: the macOS Keychain through
/// Electron safeStorage on a Mac, DPAPI on Windows. The phone keeps no copy.
public enum EngineKeyRules {
    public enum Problem: String, Error, Equatable, Sendable {
        case empty, spaces, short, long

        public var message: String {
            switch self {
            case .empty: return "Paste the key first."
            case .spaces: return "That key has spaces inside it. Copy it again from the provider."
            case .short: return "That is too short to be an API key."
            case .long: return "That is too long to be an API key."
            }
        }
    }

    /// Team (Company) entries on the computer, by request target. A personal
    /// key goes to a Personal provider account instead; the two never share
    /// an entry (docs/chibitek/engine-cards.md, Whose key).
    public static let teamCredentials: [String: String] = [
        "ollamaCloudApiKey": "Ollama Cloud",
        "mistralApiKey": "Mistral",
        "openaiCompatApiKey": "OpenAI-compatible",
    ]

    /// Where a person makes a key for a team entry: the same "Get a key"
    /// pages as the desktop card (shared/provider-accounts.ts `keyUrl`).
    /// OpenAI-compatible has no single provider, so it has no link.
    public static let keyPages: [String: String] = [
        "ollamaCloudApiKey": "https://ollama.com/settings/keys",
        "mistralApiKey": "https://console.mistral.ai/api-keys",
    ]

    public static func keyURL(target: String?) -> URL? {
        guard let target, let page = keyPages[target] else { return nil }
        return URL(string: page)
    }

    /// API-key targets get these checks; other secrets (a token, a password)
    /// are sent as typed.
    public static func appliesTo(target: String?) -> Bool {
        guard let target else { return false }
        return target.hasSuffix("ApiKey") || target == "ttsKey"
    }

    /// Whose key a target is, for the card's line under the field.
    public static func scope(target: String?) -> String? {
        guard let target else { return nil }
        if teamCredentials[target] != nil { return "team" }
        if target.hasPrefix("instanceKeys") { return "personal" }
        return nil
    }

    /// A pasted "Bearer " prefix is dropped; inner spaces and impossible
    /// lengths are refused with a reason instead of being sent.
    public static func validate(_ raw: String) -> Result<String, Problem> {
        var key = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let range = key.range(of: #"^bearer\s+"#, options: [.regularExpression, .caseInsensitive]) {
            key.removeSubrange(range)
        }
        if key.isEmpty { return .failure(.empty) }
        if key.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) }) { return .failure(.spaces) }
        if key.count < 8 { return .failure(.short) }
        if key.count > 512 { return .failure(.long) }
        return .success(key)
    }
}
