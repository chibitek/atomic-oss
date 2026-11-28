// A standalone conversation with Apple Intelligence on this phone: no
// pairing, no thread, never sent to a computer. Kept apart from
// `OnDeviceIntelligence` so the log and its on-disk store build and test with
// `swift test` like the rest of CompanionCore.
import Foundation

public struct LocalChatMessage: Codable, Hashable, Identifiable, Sendable {
    public enum Role: String, Codable, Sendable { case user, assistant }

    public var id: String
    public var role: Role
    public var text: String
    public var createdAt: Date

    /// Presentation-only adapter for the shared transcript renderer.
    public var transcriptMessage: Message {
        var message = Message(id: id, role: role == .user ? .user : .bot,
                              kind: .text, at: createdAt.timeIntervalSince1970 * 1000)
        message.text = text
        return message
    }

    public init(id: String = UUID().uuidString, role: Role, text: String, createdAt: Date = Date()) {
        self.id = id
        self.role = role
        self.text = text
        self.createdAt = createdAt
    }
}

public struct LocalChatLog: Codable, Equatable, Sendable {
    public private(set) var messages: [LocalChatMessage]

    public init(messages: [LocalChatMessage] = []) {
        self.messages = messages
    }

    @discardableResult
    public mutating func append(_ message: LocalChatMessage) -> LocalChatMessage {
        messages.append(message)
        return message
    }

    public mutating func removeAll() {
        messages.removeAll()
    }

    /// What `OnDeviceIntelligence` expects as prior conversation context.
    public var turns: [OnDeviceTurn] {
        messages.map { OnDeviceTurn(role: $0.role == .user ? .user : .assistant, text: $0.text) }
    }
}

/// The local chat on disk: one small JSON file, rewritten on every change —
/// the same shape as `OutboxStore`.
public struct LocalChatStore: Sendable {
    public let url: URL

    public init(url: URL) {
        self.url = url
    }

    public static func applicationSupport(fileName: String = "local-chat.json") -> LocalChatStore {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return LocalChatStore(url: base.appendingPathComponent(fileName))
    }

    public func load() -> LocalChatLog {
        guard let data = try? Data(contentsOf: url),
              let log = try? JSONDecoder().decode(LocalChatLog.self, from: data) else { return LocalChatLog() }
        return log
    }

    public func save(_ log: LocalChatLog) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(log)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
