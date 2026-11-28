// The Home Screen widgets' contract: what the app writes to the App Group
// and the widget extension reads back. The extension is a separate process
// that may not touch the network, so everything it draws comes from this
// one snapshot, written by the app whenever approvals or bot status change.
//
// Pure and view-free so the encoding, the fold from `CompanionState`, the
// approval guard, and the per-size layout rules are testable with
// `swift test` alone.
import Foundation

public struct HomeWidgetSnapshot: Codable, Equatable, Sendable {
    /// Bump when the shape changes incompatibly; a mismatch reads as empty.
    public static let currentVersion = 1
    /// App Group defaults key. The suite is `group.com.chibitek.atomic.shared`.
    public static let defaultsKey = "atomic.homeWidgets.snapshot.v1"
    /// `WidgetCenter` kinds, shared by the app (reloads) and the extension.
    public static let approvalsKind = "AtomicApprovalsWidget"
    public static let botsKind = "AtomicBotsWidget"
    public static var allKinds: [String] { [approvalsKind, botsKind] }

    public struct Approval: Codable, Hashable, Identifiable, Sendable {
        public var botId: String
        public var chatName: String
        public var color: String
        public var threadId: String
        public var requestId: String
        public var title: String
        public var subtitle: String
        /// Options the widget may offer as buttons. Empty means "open the
        /// chat to answer" — questions, skill reviews, and many-option cards.
        public var quickOptions: [String]
        public var isPermission: Bool
        public var at: Date

        public var id: String { "\(threadId):\(requestId)" }

        public init(botId: String, chatName: String, color: String, threadId: String, requestId: String,
                    title: String, subtitle: String, quickOptions: [String], isPermission: Bool, at: Date) {
            self.botId = botId
            self.chatName = chatName
            self.color = color
            self.threadId = threadId
            self.requestId = requestId
            self.title = title
            self.subtitle = subtitle
            self.quickOptions = quickOptions
            self.isPermission = isPermission
            self.at = at
        }

        /// The same exact-target rule as the Live Activity: a button drawn
        /// for one request can never answer another.
        public func canAnswer(threadId: String, requestId: String, choice: String, isPermission: Bool) -> Bool {
            self.threadId == threadId && self.requestId == requestId
                && quickOptions.contains(choice) && self.isPermission == isPermission
        }

        /// Only a short, closed choice fits a widget button. Skill requests
        /// need the reviewed SKILL.md and questions need free text, so both
        /// open the chat instead.
        public static func quickOptions(for card: OptionCard) -> [String] {
            guard card.isPending, card.skillRequest == nil, card.questionRequest == nil,
                  (1...2).contains(card.options.count) else { return [] }
            return card.options
        }
    }

    public struct BotStatus: Codable, Hashable, Identifiable, Sendable {
        public enum Status: String, Codable, Sendable {
            case needsYou, working, idle
        }
        public var id: String
        public var threadId: String
        public var name: String
        public var color: String
        public var status: Status
        public var line: String

        public init(id: String, threadId: String, name: String, color: String, status: Status, line: String) {
            self.id = id
            self.threadId = threadId
            self.name = name
            self.color = color
            self.status = status
            self.line = line
        }
    }

    public var version: Int
    public var generatedAt: Date
    /// False when the phone is not paired to a computer: the widget says so
    /// instead of claiming there is nothing to approve.
    public var paired: Bool
    public var approvals: [Approval]
    public var bots: [BotStatus]
    /// True when This iPhone is the selected workspace. Its chats run here,
    /// so the widget shows them without asking for a computer. Optional so
    /// a snapshot written by an older build still decodes.
    public var onPhone: Bool?

    public init(generatedAt: Date, paired: Bool, approvals: [Approval], bots: [BotStatus], onPhone: Bool = false) {
        self.version = Self.currentVersion
        self.generatedAt = generatedAt
        self.paired = paired
        self.approvals = approvals
        self.bots = bots
        self.onPhone = onPhone ? true : nil
    }

    /// Something to show: a paired computer, or This iPhone's own chats.
    public var hasWorkspace: Bool { paired || onPhone == true }

    /// What the widget shows before the app has ever written anything.
    public static let unpaired = HomeWidgetSnapshot(generatedAt: Date(timeIntervalSince1970: 0), paired: false, approvals: [], bots: [])

    public var pendingCount: Int { approvals.count }
    public var workingCount: Int { bots.filter { $0.status == .working }.count }
    public var needsYouCount: Int { bots.filter { $0.status == .needsYou }.count }
    public var idleCount: Int { bots.filter { $0.status == .idle }.count }

    public func canAnswer(threadId: String, requestId: String, choice: String, isPermission: Bool) -> Bool {
        approvals.contains { $0.canAnswer(threadId: threadId, requestId: requestId, choice: choice, isPermission: isPermission) }
    }

    // MARK: - Encoding

    public func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(self)
    }

    /// Never throws: a missing, corrupt, or future-version payload reads as
    /// "unpaired", which the widget renders honestly.
    public static func decode(_ data: Data?) -> HomeWidgetSnapshot {
        guard let data else { return .unpaired }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        guard let snapshot = try? decoder.decode(HomeWidgetSnapshot.self, from: data),
              snapshot.version == currentVersion else { return .unpaired }
        return snapshot
    }
}

// MARK: - Layout per size

/// The widget sizes, kept free of WidgetKit so the rules are testable here.
/// The extension maps `WidgetFamily` onto this; it never looks at the device.
public enum HomeWidgetSize: String, CaseIterable, Sendable {
    case small, medium, large, extraLargePortrait, unsupported

    public init(familyName: String) {
        switch familyName {
        case "systemSmall": self = .small
        case "systemMedium": self = .medium
        case "systemLarge": self = .large
        case "systemExtraLargePortrait": self = .extraLargePortrait
        default: self = .unsupported
        }
    }
}

public struct HomeWidgetLayout: Equatable, Sendable {
    public enum Style: String, Sendable {
        /// One number, readable across the room (StandBy, CarPlay, cover screen).
        case count
        /// A single row of facts.
        case row
        /// A few modules.
        case modules
        /// The full dashboard: dense, still glanceable, no scrolling.
        case dashboard
    }

    public var style: Style
    /// Rows the size has room for. Widgets cannot scroll, so the rest is a
    /// "+N more" line that opens the app.
    public var maxApprovalRows: Int
    public var maxBotRows: Int
    /// Whether answer buttons fit. Small never carries buttons.
    public var showsButtons: Bool

    public static func approvals(_ size: HomeWidgetSize) -> HomeWidgetLayout {
        switch size {
        case .small, .unsupported: return .init(style: .count, maxApprovalRows: 0, maxBotRows: 0, showsButtons: false)
        case .medium: return .init(style: .row, maxApprovalRows: 1, maxBotRows: 0, showsButtons: true)
        case .large: return .init(style: .modules, maxApprovalRows: 3, maxBotRows: 0, showsButtons: true)
        case .extraLargePortrait: return .init(style: .dashboard, maxApprovalRows: 4, maxBotRows: 6, showsButtons: true)
        }
    }

    public static func bots(_ size: HomeWidgetSize) -> HomeWidgetLayout {
        switch size {
        case .small, .unsupported: return .init(style: .count, maxApprovalRows: 0, maxBotRows: 0, showsButtons: false)
        case .medium: return .init(style: .row, maxApprovalRows: 0, maxBotRows: 3, showsButtons: false)
        case .large: return .init(style: .modules, maxApprovalRows: 0, maxBotRows: 6, showsButtons: false)
        case .extraLargePortrait: return .init(style: .dashboard, maxApprovalRows: 3, maxBotRows: 10, showsButtons: true)
        }
    }

    /// How many items are left over after the rows that fit.
    public static func overflow(total: Int, shown: Int) -> Int { max(0, total - shown) }
}

// MARK: - Deep links

/// `chibi://open?botId=…&threadId=…` opens the matching chat through the
/// same path a tapped notification takes. Bare `chibi://open` just opens
/// the app. Pairing keeps `chibi://pair`.
public enum HomeWidgetLink {
    public static let host = "open"

    public static func url(botId: String? = nil, threadId: String? = nil) -> URL {
        var components = URLComponents()
        components.scheme = "chibi"
        components.host = host
        if let botId, let threadId, !botId.isEmpty, !threadId.isEmpty {
            components.queryItems = [URLQueryItem(name: "botId", value: botId), URLQueryItem(name: "threadId", value: threadId)]
        }
        return components.url!
    }

    public static func isWidgetLink(_ url: URL) -> Bool {
        url.scheme?.lowercased() == "chibi" && url.host?.lowercased() == host
    }

    public static func target(from url: URL) -> NotificationTarget? {
        guard isWidgetLink(url), let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        return NotificationTarget(botId: value("botId"), threadId: value("threadId"))
    }
}

// MARK: - The fold from state

extension CompanionState {
    /// Everything the Home Screen widgets show, from the same data the
    /// Updates pill and the home roster read. Hidden bots never appear.
    /// `onPhone` folds This iPhone's own chats; they never need a computer.
    public func homeWidgetSnapshot(paired: Bool, onPhone: Bool = false, now: Date = Date()) -> HomeWidgetSnapshot {
        guard paired || onPhone else { return HomeWidgetSnapshot(generatedAt: now, paired: false, approvals: [], bots: []) }
        var seen = Set<String>()
        var approvals: [HomeWidgetSnapshot.Approval] = []
        for pending in pendingApprovals {
            guard let card = pending.message.card, let requestId = card.requestId, card.isPending,
                  seen.insert("\(pending.threadId):\(requestId)").inserted else { continue }
            let owner: (id: String, name: String, color: String)
            if let bot = bot(forThread: pending.threadId) {
                if bot.hidden == true { continue }
                owner = (bot.id, bot.name, bot.color)
            } else if let room = room(forThread: pending.threadId) {
                owner = (room.id, room.name, "blue")
            } else { continue }
            approvals.append(.init(
                botId: owner.id, chatName: owner.name, color: owner.color,
                threadId: pending.threadId, requestId: requestId,
                title: card.title, subtitle: card.subtitle,
                quickOptions: HomeWidgetSnapshot.Approval.quickOptions(for: card),
                isPermission: card.isPermission, at: pending.message.date
            ))
        }

        let bots: [HomeWidgetSnapshot.BotStatus] = homeRoster().all.compactMap { entry in
            guard case let .bot(bot) = entry.chat else { return nil }
            let status: HomeWidgetSnapshot.BotStatus.Status = entry.waiting ? .needsYou : entry.working ? .working : .idle
            return .init(id: bot.id, threadId: bot.threadId, name: bot.name, color: bot.color, status: status,
                         line: String(entry.preview.prefix(140)).replacingOccurrences(of: "\n", with: " "))
        }
        // Needs you, then working, then idle; roster order within each.
        let order: [HomeWidgetSnapshot.BotStatus.Status: Int] = [.needsYou: 0, .working: 1, .idle: 2]
        let sorted = bots.enumerated().sorted { l, r in
            let lo = order[l.element.status]!, ro = order[r.element.status]!
            return lo != ro ? lo < ro : l.offset < r.offset
        }.map(\.element)
        return HomeWidgetSnapshot(generatedAt: now, paired: paired, approvals: approvals, bots: sorted, onPhone: onPhone)
    }
}
