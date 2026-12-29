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
    /// Photos and files the person sent with it. Older conversations have none.
    public var attachments: [LocalChatAttachment]?
    /// Added to a copy just before a request; see `PhoneAttachmentStore.attached`.
    public var extras: LocalChatExtras?

    private enum CodingKeys: String, CodingKey { case id, role, text, createdAt, attachments }

    /// The text a model gets.
    public var modelText: String {
        [extras?.text ?? "", text].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    /// Presentation-only adapter for the shared transcript renderer.
    public var transcriptMessage: Message {
        var message = Message(id: id, role: role == .user ? .user : .bot,
                              kind: .text, at: createdAt.timeIntervalSince1970 * 1000)
        message.text = attachments.map { kept in
            SharedMessageComposer.compose(instruction: text, text: [], urls: [], attachments: kept.map {
                SharedAttachmentReference(path: $0.path, kind: $0.isPicture ? .image : .file, displayName: $0.name)
            })
        } ?? text
        return message
    }

    public init(id: String = UUID().uuidString, role: Role, text: String, createdAt: Date = Date(), attachments: [LocalChatAttachment] = []) {
        self.id = id
        self.role = role
        self.text = text
        self.createdAt = createdAt
        self.attachments = attachments.isEmpty ? nil : attachments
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

    /// The conversation as a model should see it. Older builds could save a tool request inside an
    /// answer, and a model that reads one there copies it.
    public static func forModel(_ messages: [LocalChatMessage]) -> [LocalChatMessage] {
        messages.compactMap { message in
            guard message.role == .assistant else { return message }
            var clean = message
            clean.text = PhoneAgent.prose(message.text)
            return clean.text.isEmpty ? nil : clean
        }
    }

    /// What `OnDeviceIntelligence` expects as prior conversation context.
    public var turns: [OnDeviceTurn] {
        Self.forModel(messages).map { OnDeviceTurn(role: $0.role == .user ? .user : .assistant, text: $0.modelText) }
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
