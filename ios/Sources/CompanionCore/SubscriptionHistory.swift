import Foundation
import CryptoKit

/// This file is separate from on-device history and contains no account key.
public struct SubscriptionHistorySnapshot: Codable, Equatable, Sendable {
    public var log = LocalChatLog()
    public var draft = ""
    public var model = ""
    public init() {}
}

public struct SubscriptionHistoryStore: Sendable {
    public let url: URL
    public init(url: URL) { self.url = url }

    private struct Envelope: Codable {
        var version = 1
        var account: String
        var snapshot: SubscriptionHistorySnapshot
    }

    public static func accountScope(key: String) -> String {
        SHA256.hash(data: Data(("ollama\u{0}" + key).utf8)).map { String(format: "%02x", $0) }.joined()
    }

    public func load(account: String) throws -> SubscriptionHistorySnapshot {
        let data: Data
        do { data = try Data(contentsOf: url) }
        catch CocoaError.fileReadNoSuchFile { return SubscriptionHistorySnapshot() }
        let envelope = try JSONDecoder().decode(Envelope.self, from: data)
        guard envelope.version == 1 else { throw CocoaError(.coderReadCorrupt) }
        return envelope.account == account ? envelope.snapshot : SubscriptionHistorySnapshot()
    }

    public func save(_ snapshot: SubscriptionHistorySnapshot, account: String) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(Envelope(account: account, snapshot: snapshot))
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    public func clear() throws {
        do { try FileManager.default.removeItem(at: url) }
        catch CocoaError.fileNoSuchFile { }
    }
}
