// Which logo a subscription bot wears and how its ring moves: the phone's
// half of src/components/ProviderLogos.tsx and ProviderLogoAvatar.tsx. Pure
// logic so `swift test` reaches it; the view is ios/App/ProviderLogoAvatarView.swift.
// Sources and terms for every mark: docs/chibitek/provider-logos.md.
import Foundation

/// `BotRecord.subscription` on the wire. Only Atomic sets it. Every field is
/// optional so a newer harness's shape never drops the bot.
public struct BotSubscription: Codable, Hashable, Sendable {
    public var provider: String?
    public var instanceId: String?
    /// "personal" or "company".
    public var owner: String?

    public init(provider: String?, instanceId: String? = nil, owner: String? = nil) {
        self.provider = provider
        self.instanceId = instanceId
        self.owner = owner
    }
}

/// How a provider is drawn.
public enum SubscriptionProviderLogo: Equatable, Sendable {
    /// The vendor's own mark, from the app's asset catalog. `asset` has a
    /// dark-appearance variant where the vendor ships one.
    case official(asset: String)
    /// A neutral letter: the vendor's terms do not cover a product UI, or the
    /// provider is unknown.
    case monogram(String)
}

/// The mapping, one entry per provider in shared/subscription-bots.ts.
/// Kimi is a monogram: Moonshot AI licenses its logo for editorial and
/// non-commercial use only.
public func subscriptionProviderLogo(_ provider: String?) -> SubscriptionProviderLogo {
    switch provider {
    case "claude": return .official(asset: "ProviderLogoClaude")
    case "chatgpt": return .official(asset: "ProviderLogoOpenAI")
    case "gemini": return .official(asset: "ProviderLogoGemini")
    case "grok": return .official(asset: "ProviderLogoGrok")
    case "qwen": return .official(asset: "ProviderLogoQwen")
    case "cursor": return .official(asset: "ProviderLogoCursor")
    case "kimi": return .monogram("K")
    case "meta": return .official(asset: "ProviderLogoMeta")
    case "mistral": return .official(asset: "ProviderLogoMistral")
    default:
        let first = provider?.trimmingCharacters(in: .whitespaces).first.map { String($0).uppercased() }
        return .monogram(first ?? "?")
    }
}

/// What the ring shows.
public enum ProviderAvatarActivity: String, Equatable, Sendable {
    case idle, thinking, speaking

    /// Ring period in seconds, matching the desktop's PROVIDER_RING_PERIODS.
    public var period: Double {
        switch self {
        case .idle: 7
        case .thinking: 1.8
        case .speaking: 1.2
        }
    }
}

private let thinkingStates: Set<String> = [
    "thinking", "working", "searching", "loading", "orbit", "radar", "progress", "humming", "receiving", "uploading",
]
private let speakingStates: Set<String> = ["writing", "sending", "dictating"]

/// A mascot state's raw value to the ring's activity; anything else is idle.
public func providerAvatarActivity(_ state: String?) -> ProviderAvatarActivity {
    guard let state else { return .idle }
    if thinkingStates.contains(state) { return .thinking }
    if speakingStates.contains(state) { return .speaking }
    return .idle
}

extension Bot {
    /// The provider whose logo this bot wears, or nil when it wears its own
    /// picture or mascot instead (the desktop's BotAvatar rule).
    public var subscriptionLogoProvider: String? {
        guard let provider = subscription?.provider, mascotBody == nil, avatarUrl == nil else { return nil }
        return provider
    }
}
