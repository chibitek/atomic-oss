import Foundation

// Team Rooms and Channels through the paired computer
// (docs/chibitek/team-room-plan.md, Section 8). The computer holds the
// Chibitek sign-in and the rooms; the phone reads, replies, makes rooms and
// channels, makes and turns off invite links, joins from a link, and adds or
// removes bots. A bot's share settings stay on the computer. Approvals are
// the bot's own cards in its "Team Room" conversation, answered as usual.

public struct TeamRoomsStatus: Decodable, Equatable, Sendable {
    /// "ready", "signed_out" or "error".
    public let state: String
    public let name: String?
    public let company: String?
    public let message: String?
}

public struct TeamRoomSummary: Decodable, Equatable, Identifiable, Sendable {
    /// "channel" or "room". Absent on computers before Channels: a room.
    public let kind: String
    public let id: String
    public let title: String
    public let isOwner: Bool
    public let crossCompany: Bool
    public let companies: [String]
    public let unread: Int
    public let archived: Bool
    public let lastMessageAt: String?

    public var isChannel: Bool { kind == "channel" }

    private enum CodingKeys: String, CodingKey { case kind, id, title, isOwner, crossCompany, companies, unread, archived, lastMessageAt }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        kind = try container.decodeIfPresent(String.self, forKey: .kind) ?? "room"
        id = try container.decode(String.self, forKey: .id)
        title = try container.decode(String.self, forKey: .title)
        isOwner = try container.decode(Bool.self, forKey: .isOwner)
        crossCompany = try container.decode(Bool.self, forKey: .crossCompany)
        companies = try container.decode([String].self, forKey: .companies)
        unread = try container.decode(Int.self, forKey: .unread)
        archived = try container.decode(Bool.self, forKey: .archived)
        lastMessageAt = try container.decodeIfPresent(String.self, forKey: .lastMessageAt)
    }
}

public struct TeamRoomsList: Decodable, Equatable, Sendable {
    public let enabled: Bool
    public let status: TeamRoomsStatus?
    public let rooms: [TeamRoomSummary]

    public var channels: [TeamRoomSummary] { rooms.filter(\.isChannel) }
    public var plainRooms: [TeamRoomSummary] { rooms.filter { !$0.isChannel } }

    private enum CodingKeys: String, CodingKey { case enabled, status, rooms }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        enabled = try container.decode(Bool.self, forKey: .enabled)
        status = try container.decodeIfPresent(TeamRoomsStatus.self, forKey: .status)
        rooms = try container.decodeIfPresent([TeamRoomSummary].self, forKey: .rooms) ?? []
    }
}

public struct TeamRoomMember: Decodable, Equatable, Identifiable, Sendable {
    public var id: String { userId }
    public let userId: String
    public let name: String
    public let company: String
    public let role: String
    public let isMe: Bool
}

public struct TeamRoomBot: Decodable, Equatable, Identifiable, Sendable {
    /// The room's own id for this bot, not the owner's local bot id.
    public let id: String
    /// "Chibi · Erick": the computer names every bot with its owner, since
    /// each person brings their own Chibi.
    public let displayName: String
    public let botName: String?
    public let ownerName: String
    public let isMine: Bool
    /// The owner's local bot id; set only on the bots this computer hosts.
    public let localBotId: String?
    public let available: Bool
}

/// A file a message carries. The computer reads it from the room's private
/// storage, which decides who may open it.
public struct TeamRoomFile: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let mime: String
    public let size: Int

    public var isPicture: Bool { AttachmentPolicy.imageMIMETypes.contains(mime) }
}

public struct TeamRoomMessage: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let seq: Int
    /// "human", "bot" or "system".
    public let kind: String
    public let author: String
    public let body: String
    public let at: String
    public let mentions: [String]
    public let imported: Bool
    public let mine: Bool
    public let turnStatus: String?
    public let files: [TeamRoomFile]?

    /// The words to show. A message sent without any carries its files'
    /// names, which the files themselves already show.
    public var words: String {
        guard let files, !files.isEmpty else { return body }
        return body == files.map(\.name).joined(separator: ", ") ? "" : body
    }
}

public struct TeamRoomApproval: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let botId: String
    public let summary: String
    public let approverName: String
    public let isMine: Bool
}

public struct TeamRoomDetail: Decodable, Equatable, Identifiable, Sendable {
    /// "channel" or "room". Absent on computers before Channels: a room.
    public let kind: String
    public let id: String
    public let title: String
    public let isOwner: Bool
    public let crossCompany: Bool
    public let companies: [String]
    public let archived: Bool
    /// Set by computers that send files here. An older one would post the
    /// file's path as text, so the phone does not offer to attach.
    public let sendsFiles: Bool
    /// Tags that reach a whole group, as the computer understands them. Empty
    /// for an older computer, which would post them as plain text.
    public let groupTags: [String]
    public let members: [TeamRoomMember]
    public let bots: [TeamRoomBot]
    public let messages: [TeamRoomMessage]
    public let approvals: [TeamRoomApproval]

    public var isChannel: Bool { kind == "channel" }

    private enum CodingKeys: String, CodingKey { case kind, id, title, isOwner, crossCompany, companies, archived, sendsFiles, groupTags, members, bots, messages, approvals }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        kind = try container.decodeIfPresent(String.self, forKey: .kind) ?? "room"
        id = try container.decode(String.self, forKey: .id)
        title = try container.decode(String.self, forKey: .title)
        isOwner = try container.decode(Bool.self, forKey: .isOwner)
        crossCompany = try container.decode(Bool.self, forKey: .crossCompany)
        companies = try container.decode([String].self, forKey: .companies)
        archived = try container.decode(Bool.self, forKey: .archived)
        sendsFiles = try container.decodeIfPresent(Bool.self, forKey: .sendsFiles) ?? false
        groupTags = try container.decodeIfPresent([String].self, forKey: .groupTags) ?? []
        members = try container.decode([TeamRoomMember].self, forKey: .members)
        bots = try container.decode([TeamRoomBot].self, forKey: .bots)
        messages = try container.decode([TeamRoomMessage].self, forKey: .messages)
        approvals = try container.decode([TeamRoomApproval].self, forKey: .approvals)
    }

    /// The person's own bots that are not in the room yet and may join it:
    /// never the Private Bot, never a hidden bot, and in a channel only the
    /// person's Chibi (the desktop's "Add my bot" rule).
    public func addableBots(from bots: [Bot]) -> [Bot] {
        let inRoom = Set(self.bots.compactMap(\.localBotId))
        return bots.filter { bot in
            bot.personal != true && bot.hidden != true && !inRoom.contains(bot.id)
                && (!isChannel || bot.builtin == "chibi")
        }
    }

    /// Who "@" offers: the bots, everyone but the person typing, then the tags
    /// that reach all of them at once.
    public var taggableNames: [String] {
        bots.map(\.displayName) + members.filter { !$0.isMe }.map(\.name) + groupTags
    }

    /// Room bot ids named with "@<display name>" in `text`, longest name
    /// first, the way the computer reads them (shared/team-rooms.ts).
    public func mentionedBots(in text: String) -> [String] {
        let lowered = text.lowercased()
        return bots.sorted { $0.displayName.count > $1.displayName.count }
            .filter { lowered.contains("@\($0.displayName.lowercased())") }
            .map(\.id)
    }
}

// MARK: - Invite links

public enum TeamRoomInviteLink {
    public static let base = "https://auth.example.invalid/atomic/join/"
    public static let expiryDays = [1, 7, 30]
    public static let defaultExpiryDays = 7
    /// nil is no limit.
    public static let maxUses: [Int?] = [1, 10, nil]
    public static let defaultMaxUses: Int? = 10

    /// The token from a pasted or scanned link, a chibi://join link or a bare
    /// token; nil when it is none of these (shared/team-rooms.ts).
    public static func token(from input: String) -> String? {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        let tail: Substring
        if text.hasPrefix(base) {
            tail = text.dropFirst(base.count)
        } else if text.hasPrefix("chibi://join/") {
            tail = text.dropFirst("chibi://join/".count)
        } else {
            tail = Substring(text)
        }
        let token = tail.split(separator: "?", omittingEmptySubsequences: false).first?
            .split(separator: "#", omittingEmptySubsequences: false).first?
            .split(separator: "/", omittingEmptySubsequences: false).first.map(String.init) ?? ""
        let allowed = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")
        return token.count == 43 && token.allSatisfy { allowed.contains($0) } ? token : nil
    }

    /// The link to send for `token`, the one the computer makes.
    public static func link(for token: String) -> String { base + token }
}

public struct TeamRoomInvite: Decodable, Equatable, Identifiable, Sendable {
    public let id: String
    public let expiresAt: String
    public let maxUses: Int?
    public let uses: Int
    public let revokedAt: String?
    public let createdAt: String

    private enum CodingKeys: String, CodingKey {
        case id, uses
        case expiresAt = "expires_at"
        case maxUses = "max_uses"
        case revokedAt = "revoked_at"
        case createdAt = "created_at"
    }

    public enum State: Equatable, Sendable { case active, revoked, expired, usedUp }

    public func state(now: Date = Date()) -> State {
        if revokedAt != nil { return .revoked }
        if let expires = TeamRoomInvite.date(expiresAt), expires <= now { return .expired }
        if let maxUses, uses >= maxUses { return .usedUp }
        return .active
    }

    public var expiresDate: Date? { Self.date(expiresAt) }

    static func date(_ text: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
}

public struct TeamRoomInvites: Decodable, Equatable, Sendable {
    public struct Joined: Decodable, Equatable, Sendable {
        public let inviteId: String
        public let name: String
        public let company: String?
    }

    public let invites: [TeamRoomInvite]
    public let joined: [Joined]
}

public struct TeamRoomNewInvite: Decodable, Equatable, Sendable {
    public let link: String
    public let invite: TeamRoomInvite
}

public struct TeamRoomJoinPreview: Decodable, Equatable, Sendable {
    public struct Room: Decodable, Equatable, Sendable { public let id: String; public let title: String }
    public struct Member: Decodable, Equatable, Sendable { public let name: String; public let company: String? }
    public struct PreviewBot: Decodable, Equatable, Identifiable, Sendable { public let id: String; public let name: String }

    public let room: Room
    public let invitedBy: String?
    public let members: [Member]
    public let bots: [PreviewBot]
    public let crossCompany: Bool
    public let companies: [String]
    public let canJoin: Bool
    public let reason: String?

    private enum CodingKeys: String, CodingKey {
        case room, members, bots, companies, reason
        case invitedBy = "invited_by"
        case crossCompany = "cross_company"
        case canJoin = "can_join"
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        room = try container.decode(Room.self, forKey: .room)
        invitedBy = try container.decodeIfPresent(String.self, forKey: .invitedBy)
        members = try container.decodeIfPresent([Member].self, forKey: .members) ?? []
        bots = try container.decodeIfPresent([PreviewBot].self, forKey: .bots) ?? []
        crossCompany = try container.decodeIfPresent(Bool.self, forKey: .crossCompany) ?? false
        companies = try container.decodeIfPresent([String].self, forKey: .companies) ?? []
        canJoin = try container.decodeIfPresent(Bool.self, forKey: .canJoin) ?? false
        reason = try container.decodeIfPresent(String.self, forKey: .reason)
    }
}

public struct TeamRoomJoined: Decodable, Equatable, Sendable {
    public let roomId: String
    public let kind: String
}

public struct TeamRoomCreated: Decodable, Equatable, Sendable {
    public let roomId: String
}
