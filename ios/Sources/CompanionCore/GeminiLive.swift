// Full-duplex two-way voice models and swappable adapter protocol for iOS ->
// remote Atomic (server/routes/gemini-live.ts, companion/src/routes.ts).
// Gemini Live Duplex 1 is wired first; Fish Audio Live 3 or other realtime
// duplex engines can conform to DuplexVoiceAdapter without refactoring callers.
import Foundation

public enum DuplexVoiceProviderID: String, Codable, Hashable, Sendable {
    case geminiLiveDuplex1 = "gemini-live-duplex-1"
    case fishAudioLive3 = "fish-audio-live-3"
}

@MainActor
public protocol DuplexVoiceAdapter: AnyObject {
    var providerID: DuplexVoiceProviderID { get }
    var isConnected: Bool { get }
    var isSpeaking: Bool { get }
    func start() async throws
    func stop()
    func setMuted(_ muted: Bool)
    func bargeIn()
}

/// GET /api/gemini-live/status
public struct GeminiLiveStatus: Codable, Hashable, Sendable {
    public var configured: Bool
    public var defaultModel: String
    public var models: [String]

    public init(configured: Bool = false, defaultModel: String = "gemini-live-duplex-1", models: [String] = []) {
        self.configured = configured
        self.defaultModel = defaultModel
        self.models = models
    }
}

/// POST /api/gemini-live/session
public struct GeminiLiveSession: Codable, Hashable, Sendable {
    public var interactionId: String
    public var authToken: String
    public var expiresAt: String?
    public var model: String
    public var webrtcUrl: String
    public var dataChannelLabel: String
    public var audioOnly: Bool
    public var store: Bool
    public var groundingEnabled: Bool

    public init(
        interactionId: String,
        authToken: String,
        expiresAt: String? = nil,
        model: String = "gemini-live-duplex-1",
        webrtcUrl: String,
        dataChannelLabel: String = "events",
        audioOnly: Bool = true,
        store: Bool = false,
        groundingEnabled: Bool = false
    ) {
        self.interactionId = interactionId
        self.authToken = authToken
        self.expiresAt = expiresAt
        self.model = model
        self.webrtcUrl = webrtcUrl
        self.dataChannelLabel = dataChannelLabel
        self.audioOnly = audioOnly
        self.store = store
        self.groundingEnabled = groundingEnabled
    }
}

/// POST /api/gemini-live/delegate & GET /api/gemini-live/delegations/:id
public struct GeminiLiveDelegation: Codable, Hashable, Sendable {
    public var id: String
    public var botId: String
    public var status: String
    public var summary: String?
    public var error: String?

    public init(id: String, botId: String, status: String, summary: String? = nil, error: String? = nil) {
        self.id = id
        self.botId = botId
        self.status = status
        self.summary = summary
        self.error = error
    }
}

/// POST /api/gemini-live/control
public struct GeminiLiveControlResponse: Codable, Hashable, Sendable {
    public var ok: Bool
    public var action: String
    public var interrupted: Bool?

    public init(ok: Bool = true, action: String, interrupted: Bool? = nil) {
        self.ok = ok
        self.action = action
        self.interrupted = interrupted
    }
}
