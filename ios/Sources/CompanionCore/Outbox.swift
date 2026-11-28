// Messages written while the computer was unreachable. They wait on the
// phone, in the order they were written, and go to the computer they were
// addressed to when it answers again. The entry id doubles as the send's
// `sendId`, so a send that landed before the phone could note it is not
// delivered twice.
import Foundation

public struct OutboxEntry: Codable, Hashable, Identifiable, Sendable {
    public enum Kind: String, Codable, Sendable { case bot, room }

    public var id: String
    public var connectionID: String
    public var kind: Kind
    public var targetID: String
    public var threadId: String
    public var text: String
    public var createdAt: Date

    public init(
        id: String = UUID().uuidString,
        connectionID: String,
        destination: MessageDestination,
        text: String,
        createdAt: Date = Date()
    ) {
        self.id = id
        self.connectionID = connectionID
        switch destination {
        case let .bot(botID, threadId):
            kind = .bot
            targetID = botID
            self.threadId = threadId
        case let .room(roomID, threadId):
            kind = .room
            targetID = roomID
            self.threadId = threadId
        }
        self.text = text
        self.createdAt = createdAt
    }

    public var destination: MessageDestination {
        switch kind {
        case .bot: .bot(id: targetID, threadId: threadId)
        case .room: .room(id: targetID, threadId: threadId)
        }
    }
}

public struct Outbox: Codable, Equatable, Sendable {
    public private(set) var entries: [OutboxEntry]

    public init(entries: [OutboxEntry] = []) {
        self.entries = entries
    }

    @discardableResult
    public mutating func enqueue(
        _ text: String,
        to destination: MessageDestination,
        connectionID: String,
        id: String = UUID().uuidString,
        at date: Date = Date()
    ) -> OutboxEntry {
        if let existing = entries.first(where: { $0.id == id }) { return existing }
        let entry = OutboxEntry(id: id, connectionID: connectionID, destination: destination, text: text, createdAt: date)
        entries.append(entry)
        return entry
    }

    public mutating func remove(id: String) {
        entries.removeAll { $0.id == id }
    }

    public mutating func removeAll(connectionID: String) {
        entries.removeAll { $0.connectionID == connectionID }
    }

    /// In the order they were written.
    public func pending(connectionID: String) -> [OutboxEntry] {
        entries.filter { $0.connectionID == connectionID }
    }

    public func pending(connectionID: String, threadId: String) -> [OutboxEntry] {
        entries.filter { $0.connectionID == connectionID && $0.threadId == threadId }
    }

    /// Send what is waiting for one computer, oldest first. Stops at the
    /// first failure so nothing overtakes a message still waiting; `sent`
    /// is called after each success so the caller can persist as it goes.
    public static func drain(
        _ entries: [OutboxEntry],
        send: (OutboxEntry) async throws -> Void,
        sent: (OutboxEntry) -> Void
    ) async -> Error? {
        for entry in entries {
            do {
                try await send(entry)
            } catch {
                return error
            }
            sent(entry)
        }
        return nil
    }
}

/// The outbox on disk: one small JSON file, rewritten on every change.
public struct OutboxStore: Sendable {
    public let url: URL

    public init(url: URL) {
        self.url = url
    }

    public static func applicationSupport(fileName: String = "outbox.json") -> OutboxStore {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return OutboxStore(url: base.appendingPathComponent(fileName))
    }

    public func load() -> Outbox {
        guard let data = try? Data(contentsOf: url),
              let outbox = try? JSONDecoder().decode(Outbox.self, from: data) else { return Outbox() }
        return outbox
    }

    public func save(_ outbox: Outbox) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try JSONEncoder().encode(outbox)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
