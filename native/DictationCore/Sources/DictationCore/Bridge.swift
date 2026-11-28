// The helper's link to Atomic (system-dictation-plan.md 4.1): newline-
// delimited JSON over a Unix socket that Atomic's main process owns. Atomic
// writes a fresh random token to a 0600 file each launch; every message in
// both directions carries it, and a message without the right token is
// dropped. The helper never talks to Atomic's server itself.
import Foundation

/// Atomic's settings for the helper, sent on connect and on every change.
public struct HelperConfig: Codable, Equatable, Sendable {
    public enum EngineChoice: String, Codable, Sendable {
        case auto, apple, parakeet
    }

    public var enabled: Bool
    public var hotkey: HotkeySpec
    public var engine: EngineChoice
    public var autoCorrect: Bool
    /// HIPAA mode (workspace, MDM or environment): nothing leaves this Mac.
    /// The helper shows it in the HUD; Atomic's server enforces it.
    public var hipaa: Bool
    /// Bundle ids where dictation is switched off.
    public var disabledApps: [String]
    public var vocabulary: [String]
    /// BCP 47, e.g. "en-US"; nil follows the Mac's language.
    public var locale: String?
    /// How long to wait for auto-correct before inserting the plain text.
    public var cleanupBudgetMs: Int
    /// Translated HUD strings from Atomic's language pack (key: English id).
    public var strings: [String: String]
    /// Chunked dictation: the pause that ends a phrase, and the longest chunk.
    public var chunkTiming: ChunkTiming

    public init(enabled: Bool = true, hotkey: HotkeySpec = .defaultChord, engine: EngineChoice = .auto, autoCorrect: Bool = true,
                hipaa: Bool = false, disabledApps: [String] = [], vocabulary: [String] = [], locale: String? = nil,
                cleanupBudgetMs: Int = 2_500, strings: [String: String] = [:], chunkTiming: ChunkTiming = ChunkTiming()) {
        self.enabled = enabled
        self.hotkey = hotkey
        self.engine = engine
        self.autoCorrect = autoCorrect
        self.hipaa = hipaa
        self.disabledApps = disabledApps
        self.vocabulary = vocabulary
        self.locale = locale
        self.cleanupBudgetMs = cleanupBudgetMs
        self.strings = strings
        self.chunkTiming = chunkTiming
    }

    enum CodingKeys: String, CodingKey {
        case enabled, hotkey, engine, autoCorrect, hipaa, disabledApps, vocabulary, locale, cleanupBudgetMs, strings, pauseMs, maxChunkSeconds
    }

    /// Lenient: a missing or bad field keeps its default, so an older or
    /// newer Atomic never leaves the helper without a config.
    public init(from decoder: Decoder) throws {
        let defaults = HelperConfig()
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = (try? c.decode(Bool.self, forKey: .enabled)) ?? defaults.enabled
        hotkey = HotkeySpec.resolved(try? c.decode(HotkeySpec.self, forKey: .hotkey))
        engine = (try? c.decode(EngineChoice.self, forKey: .engine)) ?? defaults.engine
        autoCorrect = (try? c.decode(Bool.self, forKey: .autoCorrect)) ?? defaults.autoCorrect
        hipaa = (try? c.decode(Bool.self, forKey: .hipaa)) ?? defaults.hipaa
        disabledApps = (try? c.decode([String].self, forKey: .disabledApps)) ?? []
        vocabulary = Array(((try? c.decode([String].self, forKey: .vocabulary)) ?? []).prefix(200))
        locale = try? c.decode(String.self, forKey: .locale)
        let budget = (try? c.decode(Int.self, forKey: .cleanupBudgetMs)) ?? defaults.cleanupBudgetMs
        cleanupBudgetMs = min(max(budget, 300), 10_000)
        strings = (try? c.decode([String: String].self, forKey: .strings)) ?? [:]
        let pause = (try? c.decode(Double.self, forKey: .pauseMs)).map { $0 / 1_000 } ?? defaults.chunkTiming.pauseSeconds
        let longest = (try? c.decode(Double.self, forKey: .maxChunkSeconds)) ?? defaults.chunkTiming.maxChunkSeconds
        chunkTiming = ChunkTiming(pauseSeconds: pause, maxChunkSeconds: longest)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(enabled, forKey: .enabled)
        try c.encode(hotkey, forKey: .hotkey)
        try c.encode(engine, forKey: .engine)
        try c.encode(autoCorrect, forKey: .autoCorrect)
        try c.encode(hipaa, forKey: .hipaa)
        try c.encode(disabledApps, forKey: .disabledApps)
        try c.encode(vocabulary, forKey: .vocabulary)
        try c.encodeIfPresent(locale, forKey: .locale)
        try c.encode(cleanupBudgetMs, forKey: .cleanupBudgetMs)
        try c.encode(strings, forKey: .strings)
        try c.encode(chunkTiming.pauseSeconds * 1_000, forKey: .pauseMs)
        try c.encode(chunkTiming.maxChunkSeconds, forKey: .maxChunkSeconds)
    }

    public func allows(bundleId: String?) -> Bool {
        guard let bundleId else { return true }
        return !disabledApps.contains(bundleId)
    }
}

/// Splits a byte stream into lines. Caps a line so a peer cannot grow memory.
public struct LineBuffer: Sendable {
    private var pending = Data()
    public let maxLine: Int

    public init(maxLine: Int = 1_000_000) {
        self.maxLine = maxLine
    }

    /// Complete lines in `chunk` (plus what was pending). Overlong lines are dropped.
    public mutating func append(_ chunk: Data) -> [Data] {
        pending.append(chunk)
        var lines: [Data] = []
        while let newline = pending.firstIndex(of: 0x0A) {
            let line = pending[pending.startIndex..<newline]
            pending.removeSubrange(pending.startIndex...newline)
            if !line.isEmpty, line.count <= maxLine { lines.append(Data(line)) }
        }
        if pending.count > maxLine { pending.removeAll() }
        return lines
    }
}

public enum BridgeMessage {
    /// A JSON line for Atomic: the payload plus its type and the token.
    public static func encode(type: String, token: String, payload: [String: Any] = [:]) -> Data? {
        var object = payload
        object["type"] = type
        object["token"] = token
        guard JSONSerialization.isValidJSONObject(object),
              var data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return nil }
        data.append(0x0A)
        return data
    }

    /// The message's type and body, or nil when it is not JSON, has no type,
    /// or carries the wrong token. Compared in constant time.
    public static func decode(_ line: Data, token: String) -> (type: String, body: [String: Any])? {
        guard let object = try? JSONSerialization.jsonObject(with: line) as? [String: Any],
              let type = object["type"] as? String,
              let sent = object["token"] as? String,
              constantTimeEqual(sent, token) else { return nil }
        return (type, object)
    }

    public static func config(from body: [String: Any]) -> HelperConfig? {
        guard let raw = body["config"], JSONSerialization.isValidJSONObject(raw),
              let data = try? JSONSerialization.data(withJSONObject: raw) else { return nil }
        return try? JSONDecoder().decode(HelperConfig.self, from: data)
    }

    static func constantTimeEqual(_ a: String, _ b: String) -> Bool {
        let x = Array(a.utf8), y = Array(b.utf8)
        guard x.count == y.count, !x.isEmpty else { return false }
        var diff: UInt8 = 0
        for index in x.indices { diff |= x[index] ^ y[index] }
        return diff == 0
    }
}
