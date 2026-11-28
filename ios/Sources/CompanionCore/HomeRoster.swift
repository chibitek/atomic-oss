// The home screen, one row per bot or group chat.
//
// Threads live inside a chat, so the home screen folds every thread a bot
// or room has into a single entry: the newest thread it would open on, the
// newest activity, a preview, and whether anything in there is unread,
// working, or waiting on the person. The pinned row takes Chibi first and
// then the person's pins in pin order; everything else is one flat list,
// newest first. Pure and view-free so the fold is testable on its own.
import Foundation

public struct HomeEntry: Identifiable, Hashable {
    /// The chat a tap opens. A bot is projected onto the conversation used
    /// most recently (`Bot.openingThreadId`), falling back to `latestThreadId`. A
    /// room's active thread is server-owned, so a room opens as it stands
    /// and its thread switcher reaches the others.
    public let chat: Chat
    /// The thread with the newest activity, which the preview comes from.
    public let latestThreadId: String
    /// Epoch ms of the newest activity across every counted thread.
    public let lastActivity: Double
    /// The newest message in the latest thread, or its title when that
    /// transcript has not been loaded yet.
    public let preview: String
    public let unread: Bool
    /// An approval, question or waiting-on-you thread anywhere in the chat.
    public let waiting: Bool
    /// Any of its threads is mid-turn.
    public let working: Bool
    public let pinned: Bool

    public var id: String { chat.id }

    public init(
        chat: Chat, latestThreadId: String, lastActivity: Double, preview: String,
        unread: Bool, waiting: Bool, working: Bool, pinned: Bool
    ) {
        self.chat = chat
        self.latestThreadId = latestThreadId
        self.lastActivity = lastActivity
        self.preview = preview
        self.unread = unread
        self.waiting = waiting
        self.working = working
        self.pinned = pinned
    }
}

public struct HomeRoster: Hashable {
    /// Big avatars across the top: Chibi first, then pins by pin time.
    public let pinned: [HomeEntry]
    /// Everything else, newest activity first. Never repeats a pinned entry.
    public let list: [HomeEntry]

    public var all: [HomeEntry] { pinned + list }
    /// How many chats have a thread mid-turn, for the quiet top indicator.
    public var workingCount: Int { all.filter(\.working).count }
}

extension CompanionState {
    /// The one fold behind the home screen. Hidden bots never appear.
    /// Routine runs never count. Threads the person archived or a bot closed
    /// count only while they still need the person, the same rule that
    /// keeps them in the thread list.
    public func homeRoster(activity: ActivityDetail = .full) -> HomeRoster {
        let waitingThreads = Set(pendingApprovals.map(\.threadId))
        let queued = queuedThreadIds
        let visibleBots = bots.enumerated().filter { $0.element.hidden != true }
        let chibiId = Self.chibi(in: visibleBots.map(\.element))?.id

        struct Candidate {
            let entry: HomeEntry
            let offset: Int
            let name: String
            let pinnedAt: Double?
            let isChibi: Bool
        }

        var candidates: [Candidate] = visibleBots.map { offset, bot in
            let isChibi = bot.id == chibiId
            let entry = botEntry(bot, waitingThreads: waitingThreads, queued: queued, activity: activity,
                                 pinned: isChibi || bot.pinned == true)
            return Candidate(entry: entry, offset: offset, name: bot.name, pinnedAt: bot.pinnedAt, isChibi: isChibi)
        }
        candidates += rooms.enumerated().map { offset, room in
            let entry = roomEntry(room, waitingThreads: waitingThreads, activity: activity,
                                  pinned: room.dm != true && room.pinned == true)
            return Candidate(entry: entry, offset: bots.count + offset, name: room.name, pinnedAt: room.pinnedAt, isChibi: false)
        }

        let pinned = candidates.filter(\.entry.pinned).sorted { left, right in
            if left.isChibi != right.isChibi { return left.isChibi }
            switch (left.pinnedAt, right.pinnedAt) {
            case let (l?, r?) where l != r: return l < r
            case (.some, .none): return true
            case (.none, .some): return false
            default:
                let order = left.name.localizedCompare(right.name)
                if order != .orderedSame { return order == .orderedAscending }
                return left.offset < right.offset
            }
        }
        let list = candidates.filter { !$0.entry.pinned }.sorted { left, right in
            if left.entry.lastActivity != right.entry.lastActivity {
                return left.entry.lastActivity > right.entry.lastActivity
            }
            return left.offset < right.offset
        }
        return HomeRoster(pinned: pinned.map(\.entry), list: list.map(\.entry))
    }

    /// Chibi, the built-in orchestrator. Older harnesses do not mark it, so
    /// the Chief of Staff outside any section stands in, then any Chief.
    static func chibi(in bots: [Bot]) -> Bot? {
        bots.first { $0.builtin == "chibi" }
            ?? bots.first { $0.chiefOfStaff == true && ($0.section ?? "").trimmingCharacters(in: .whitespaces).isEmpty }
            ?? bots.first { $0.chiefOfStaff == true }
    }

    private func botEntry(
        _ bot: Bot, waitingThreads: Set<String>, queued: Set<String>,
        activity: ActivityDetail, pinned: Bool
    ) -> HomeEntry {
        // Older computers send no task list: the bot's own line is the thread.
        let threads: [BotTask]
        if let tasks = bot.tasks {
            threads = tasks.filter { task in
                task.routineRunId == nil
                    && (!(task.isClosed || task.isArchived) || task.demandsAttention(queued: queued.contains(task.threadId)))
            }
        } else {
            threads = []
        }

        let threadIds = threads.isEmpty ? [bot.threadId] : threads.map(\.threadId)
        let stamps = Dictionary(uniqueKeysWithValues: threadIds.map { id -> (String, Double) in
            let task = threads.first { $0.threadId == id }
            return (id, max(task?.listStamp ?? bot.createdAt, visibleTranscript(forThread: id).last?.at ?? 0))
        })
        // Newest wins; a tie keeps the bot's current thread, then list order.
        let latest = threadIds.enumerated().max { lhs, rhs in
            let left = stamps[lhs.element] ?? 0
            let right = stamps[rhs.element] ?? 0
            if left != right { return left < right }
            if (lhs.element == bot.threadId) != (rhs.element == bot.threadId) { return lhs.element == bot.threadId }
            return lhs.offset > rhs.offset
        }?.element ?? bot.threadId

        let latestTask = threads.first { $0.threadId == latest }
        var preview = rosterPreview(visibleTranscript(forThread: latest), detail: activity)
        if preview.isEmpty, let latestTask {
            let title = latestTask.title.trimmingCharacters(in: .whitespacesAndNewlines)
            preview = title
        }

        // Legacy computers omit per-thread unread flags; trust the bot's.
        let hasTaskUnread = threads.contains { $0.unread != nil }
        let unread = hasTaskUnread ? threads.contains { $0.unread == true } : bot.unread
        // A teammate wait is a quiet wait, never the work indicator.
        let working = threads.contains { $0.isWorking && !$0.isWaitingOnTeammate }
            || (bot.tasks == nil && bot.busy == true && bot.waitingOnTeammate != true)
        let waiting = threads.contains { $0.activity == "waiting-on-you" }
            || threadIds.contains(where: waitingThreads.contains)

        let chat = Chat.bot(bot.openingThreadId.flatMap(bot.projected(forThread:)) ?? bot.projected(forThread: latest) ?? bot)
        return HomeEntry(
            chat: chat, latestThreadId: latest,
            lastActivity: stamps.values.max() ?? 0,
            preview: preview, unread: unread, waiting: waiting, working: working, pinned: pinned
        )
    }

    private func roomEntry(
        _ room: Room, waitingThreads: Set<String>, activity: ActivityDetail, pinned: Bool
    ) -> HomeEntry {
        let threads = (room.tasks ?? []).filter { $0.routineRunId == nil && !$0.isArchived }
        let threadIds = Array(Set([room.threadId] + threads.map(\.threadId)))
        var latest = room.threadId
        var newest = max(threads.first { $0.threadId == room.threadId }?.listStamp ?? room.createdAt,
                         visibleTranscript(forThread: room.threadId).last?.at ?? 0)
        for task in threads where task.threadId != room.threadId {
            let stamp = max(task.listStamp, visibleTranscript(forThread: task.threadId).last?.at ?? 0)
            if stamp > newest {
                newest = stamp
                latest = task.threadId
            }
        }
        var preview = rosterPreview(visibleTranscript(forThread: latest), detail: activity)
        if preview.isEmpty, let task = threads.first(where: { $0.threadId == latest }) {
            preview = task.title.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return HomeEntry(
            chat: .room(room), latestThreadId: latest, lastActivity: newest, preview: preview,
            unread: room.unread || threads.contains { $0.unread == true },
            waiting: threads.contains { $0.activity == "waiting-on-you" } || threadIds.contains(where: waitingThreads.contains),
            working: room.busyBotId != nil || threads.contains(where: \.isWorking),
            pinned: pinned
        )
    }
}
