// The harness's wire types, in Swift.
//
// These mirror `server/store.ts` and the payloads in `server/index.ts`.
// There is no shared type system across the two languages, so the contract
// is pinned by fixtures instead: `Tests/CompanionCoreTests/Fixtures` holds
// real responses captured from a running server, and the decoding tests
// read them. When the server changes a payload, a test here fails.
//
// Everything the server may omit is optional, and nothing is decoded more
// strictly than it has to be — a phone that refuses to show a conversation
// because one message gained a field is worse than one that ignores it.
import Foundation

// MARK: - Messages

public struct SkillRequestCardData: Codable, Hashable, Sendable {
    public var version: Int
    public var requestId: String
    public var botId: String
    public var threadId: String
    public var stagedId: String
    public var action: String
    public var name: String
    public var gist: String
    /// Optional so approval cards persisted by older desktop builds still decode.
    public var source: String?
    /// The exact, secret-scrubbed instructions the approval enables.
    public var preview: String?
    public var sha256: String?
    public var warnings: [String]
    public var createdAt: Int64

    /// A current client echoes this only after it can show the complete
    /// proposal. Legacy cards remain visible but deny-only.
    public var reviewedSha256: String? {
        guard let preview, !preview.isEmpty, let sha256, sha256.utf8.count == 64 else { return nil }
        let hexadecimal = CharacterSet(charactersIn: "0123456789abcdefABCDEF")
        guard sha256.unicodeScalars.allSatisfy(hexadecimal.contains) else { return nil }
        return sha256
    }
}

public struct OptionCard: Codable, Hashable, Sendable {
    public var title: String
    public var subtitle: String
    public var options: [String]
    public var answered: String?
    public var dismissed: Bool?
    /// Present when this card is a live provider ask — the thing that makes
    /// it answerable rather than historical.
    public var requestId: String?
    public var tool: String?
    /// Why auto mode stopped to ask anyway.
    public var held: String?
    /// The narrow grant "always allow" would remember, e.g. `Bash:git`.
    public var allowKey: String?
    /// Learned skills must show their complete reviewed contents before an
    /// approval button is offered on a compact companion surface.
    public var skillRequest: SkillRequestCardData? = nil
    /// The model's own questions and options (Claude's `AskUserQuestion`).
    /// Present only on a structured ask; every other card leaves it nil.
    public var questionRequest: QuestionRequestCardData? = nil
    /// What an answered question was answered WITH. `answered` only records
    /// the behavior once the harness settles a live ask, so without this a
    /// settled question card would read "answer" instead of the reply.
    public var answeredText: String? = nil

    /// A card is actionable while it is unanswered and still has a request
    /// behind it. Everything else is transcript.
    public var isPending: Bool {
        requestId != nil && answered == nil && dismissed != true
    }

    /// Permission cards carry a tool; questions do not.
    public var isPermission: Bool { tool != nil }

    /// A structured ask draws its own card: the model posed real questions
    /// with real options, and a flat row of buttons cannot say which
    /// question a tap answered.
    public var questions: [AskQuestion] {
        guard let questionRequest, !questionRequest.questions.isEmpty else { return [] }
        return questionRequest.questions
    }

    /// The wire API accepts an approval behavior rather than the button's
    /// display text. Treat the one refusal as deny and every other offered
    /// permission choice as allow: providers may say "Approve", "Yes", or
    /// "Always allow", and none of those should accidentally become a deny.
    public func responseBehavior(for choice: String) -> String {
        Self.responseBehavior(for: choice, isPermission: isPermission)
    }

    /// The ID-only form is used by Live Activity buttons, which carry the
    /// card kind but not the full card payload.
    public static func responseBehavior(for choice: String, isPermission: Bool) -> String {
        guard isPermission else { return "answer" }
        return isRefusal(choice) ? "deny" : "allow"
    }

    /// Shared by all of the app's card surfaces and by Live Activities.
    public static func isRefusal(_ choice: String) -> Bool {
        let normalized = choice.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return ["deny", "cancel", "dismiss"].contains(normalized)
    }

    /// A provider may include the standing grant as an option of its own.
    /// Only remember it when the server supplied the narrow grant key.
    public func shouldRememberPermission(for choice: String) -> Bool {
        guard isPermission, allowKey != nil else { return false }
        let normalized = choice.trimmingCharacters(in: .whitespacesAndNewlines)
        return normalized.caseInsensitiveCompare("Always allow") == .orderedSame
    }
}

public struct ToolActivity: Codable, Hashable, Sendable {
    public var name: String
    public var ok: Bool?
    /// The same chip as a phrase a voice can read.
    public var spoken: String?
    /// Marks an error fixed by installing something, not by retrying.
    public var setup: Bool?
    /// On an error line (ok false): what kind of failure it was —
    /// "connectivity", "provider", "account" or "failover_exhausted". Kept as
    /// the raw string so an older computer (absent) or a newer category never
    /// fails the decode; read it through `category`.
    public var errorCategory: String? = nil
}

/// The thread an activity chip opened — "Opened thread #Title on Scout" —
/// so the phone can go there. Newer computers only; a chip without one is
/// just a receipt.
public struct ThreadRef: Codable, Hashable, Sendable {
    public init(botId: String, threadId: String, title: String) {
        self.botId = botId
        self.threadId = threadId
        self.title = title
    }
    public var botId: String
    public var threadId: String
    public var title: String
}

/// A credential request created by the desktop for one paused task.
///
/// The phone may fill this request only through the QR-pinned HPKE transport.
/// The payload contains identifiers and display copy, never the credential.
public struct SecretRequestCardData: Codable, Hashable, Sendable {
    public var target: String?
    public var label: String?
    public var description: String?
    public var placeholder: String?
    public var helpUrl: String?
    public var requestKey: String?
    public var provided: Bool?
    public var dismissed: Bool?
    public var resumed: Bool?
    public var error: String?

    public var isPending: Bool { provided != true && dismissed != true }
}

public struct Sender: Codable, Hashable, Sendable {
    public var botId: String
    public var name: String
    public var color: String
}

public struct Reaction: Codable, Hashable, Sendable {
    public var emoji: String
    public var by: String
}

public struct CommChip: Codable, Hashable, Sendable {
    public var groupId: String
    public var withBotId: String
    public var withName: String
    public var withColor: String
}

public struct Message: Codable, Hashable, Identifiable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case text, options, activity, screen, secret
        /// A bot's open_marketplace card: one service to connect, drawn as a
        /// tile. Older phones fall to `unknown` and show its text instead.
        case marketplace
        /// The harness's receipt of a settled turn: "[digest] · tools: … ·
        /// reply: …". Desktop shows it only behind "show tool calls"; it is
        /// a log line, not something anyone said, so the phone never draws,
        /// previews, or speaks it. Named so it cannot fall into `unknown`,
        /// which draws whatever text a message carries.
        case digest
        /// Where the engine started a fresh session inside this same
        /// conversation. Carries no text: drawn as a thin centered line,
        /// never previewed or spoken. Older computers never send it.
        case sessionDivider = "session-divider"
        /// The live receipt of a /goal run, patched in place as the goal
        /// works. Carries `goalRun` and no text; the chat pins it as a bar.
        case goalRun = "goal.run"
        /// A kind this build has never heard of.
        ///
        /// Not decorative. `kind` is not optional, so without this a single
        /// unrecognised message fails the decode of the whole response it
        /// arrived in — the thread does not render one message oddly, it
        /// does not render. The harness gains message kinds on its own
        /// schedule and the phone is updated on the App Store's, so "newer
        /// computer than phone" is the normal state of things, not an edge
        /// case. Degrading to the text a message carries is worth more than
        /// being right about its shape.
        case unknown

        public init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Kind(rawValue: raw) ?? .unknown
        }
    }

    public enum Role: String, Codable, Sendable {
        case bot, user

        /// Same reasoning, and `bot` rather than a third case: an unplaceable
        /// message drawn as yours would be the phone claiming you said
        /// something you did not.
        public init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Role(rawValue: raw) ?? .bot
        }
    }

    public var id: String
    public var role: Role
    public var kind: Kind
    public var at: Double
    public var text: String?
    public var checkIn: CheckInData?
    public var card: OptionCard?
    public var marketplace: MarketplaceCardData?
    public var secret: SecretRequestCardData?
    public var tool: ToolActivity?
    public var threadRef: ThreadRef?
    /// The message this one follows; nil at the thread root. Two messages
    /// sharing a parent are a fork.
    public var parentId: String?
    /// Set when this line began as a queued send: the id the harness quoted
    /// when it held the message, echoed back on the line that finally landed.
    /// Clients match it against their held-send rows to retire them.
    public var queueId: String?
    /// Rooms: which member said this.
    public var from: Sender?
    public var reactions: [Reaction]?
    public var comm: CommChip?
    /// Screen messages in the paged shape: the pixels live behind
    /// `/api/threads/:threadId/messages/:id/image` rather than inline.
    public var hasImage: Bool?
    /// Screen messages in the full shape: base64 pixels, inline.
    public var png: String?
    public var mime: String?
    /// Agent-generated images carried on a text reply, including late message patches.
    public var attachments: [MessageImageAttachment]?
    /// A bot error line's failure category, when the computer puts it on
    /// the message rather than its tool. Raw for tolerant decoding; read
    /// `turnErrorCategory`.
    public var errorCategory: String? = nil
    /// The goal state on a `goal.run` receipt.
    public var goalRun: GoalRun? = nil

    public var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

/// One /goal run as the computer reports it (shared/group-goal-run.ts).
public struct GoalRun: Codable, Hashable, Sendable {
    public enum Status: String, Codable, Sendable {
        case working, paused, completed, blocked, stopped, failed
        case needsInput = "needs-input"
        case limitReached = "limit-reached"
        /// A status from a newer computer: treated as finished, so no bar
        /// offers controls this build cannot explain.
        case unknown

        public init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Status(rawValue: raw) ?? .unknown
        }

        /// The goal can still continue, so the chat keeps its bar pinned.
        public var isOpen: Bool {
            switch self {
            case .working, .paused, .needsInput, .blocked, .limitReached: true
            case .completed, .stopped, .failed, .unknown: false
            }
        }

        public var label: String {
            switch self {
            case .working: "Working goal"
            case .paused: "Paused goal"
            case .needsInput: "Goal needs your input"
            case .blocked: "Blocked goal"
            case .limitReached: "Goal hit its turn limit"
            case .completed: "Completed goal"
            case .stopped: "Stopped goal"
            case .failed: "Failed goal"
            case .unknown: "Goal"
            }
        }
    }

    public var runId: String
    public var goal: String
    public var status: Status
    public var coordinatorName: String?
    public var godMode: GodModeGoal? = nil
    public var turnCount: Int
    public var maxTurns: Int
    public var detail: String?
    /// Epoch milliseconds.
    public var startedAt: Double

    public init(runId: String, goal: String, status: Status, coordinatorName: String? = nil,
                turnCount: Int, maxTurns: Int, detail: String? = nil, startedAt: Double) {
        self.runId = runId
        self.goal = goal
        self.status = status
        self.coordinatorName = coordinatorName
        self.turnCount = turnCount
        self.maxTurns = maxTurns
        self.detail = detail
        self.startedAt = startedAt
    }

    /// "2d 21h 1m 27s", dropping leading zero units.
    public static func elapsed(_ seconds: TimeInterval) -> String {
        var s = max(0, Int(seconds))
        let d = s / 86400; s %= 86400
        let h = s / 3600; s %= 3600
        let m = s / 60; s %= 60
        var parts: [String] = []
        if d > 0 { parts.append("\(d)d") }
        if d > 0 || h > 0 { parts.append("\(h)h") }
        if d > 0 || h > 0 || m > 0 { parts.append("\(m)m") }
        parts.append("\(s)s")
        return parts.joined(separator: " ")
    }

    /// The thread's newest goal receipt, when that goal is still open.
    public static func open(in messages: [Message]) -> GoalRun? {
        guard let run = messages.last(where: { $0.kind == .goalRun && $0.goalRun != nil })?.goalRun else { return nil }
        return run.status.isOpen ? run : nil
    }
}

/// The card a bot's open_marketplace call leaves in the transcript
/// (shared/wire.ts MarketplaceCardData). `featured` can be added from the
/// phone; `claude` connects through the person's Claude account on the Mac;
/// `added` is a server already on the computer that this bot may still need permission for;
/// `none` matched nothing and only offers to send the idea to Chibitek.
public struct MarketplaceCardData: Codable, Hashable, Sendable {
    public var query: String
    public var name: String
    /// "added:<server>", "featured:<id>" or "claude:<id>"; absent with source none.
    public var serverId: String?
    public var source: String

    /// The featured server id, when the card names one Atomic can add itself.
    public var featuredId: String? {
        guard source == "featured", let serverId, serverId.hasPrefix("featured:") else { return nil }
        return String(serverId.dropFirst("featured:".count))
    }
}

// MARK: - Bots and rooms

public struct ModelSelection: Codable, Hashable, Sendable {
    public var instanceId: String
    public var model: String
    /// Optional reasoning effort passed through to engines that support it.
    /// Older computers omit this field, which means the engine default.
    public var effort: String?

    public init(instanceId: String, model: String, effort: String? = nil) {
        self.instanceId = instanceId
        self.model = model
        self.effort = effort
    }
}

/// The bot that opened a thread, on itself or on a teammate. Absent — which
/// is every thread from an older computer — means the person opened it.
public struct ThreadOpener: Codable, Hashable, Sendable {
    public var botId: String
    public var name: String
    public var delegationId: String?
    public var at: Double
}

/// The bot that closed a thread with close_thread, once its result was
/// read. Absent means the thread is open; the computer clears it the moment
/// a new turn starts there, so a reopened thread simply loses the stamp.
public struct ThreadCloser: Codable, Hashable, Sendable {
    public var botId: String
    public var name: String
    public var at: Double
}

/// A folder within one bot, in the order saved by the desktop.
public struct BotProject: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var emoji: String?
}

public struct ReadyResult: Codable, Hashable, Sendable {
    public var id: String
    public var at: Double
}

public struct BotTask: Codable, Hashable, Sendable {
    public var readyResult: ReadyResult? = nil
    public var reviewedResultId: String? = nil
    public var readyPriority: Int {
        if activity == "waiting-on-you" { return 0 }
        if busy == true || activity == "working" { return 2 }
        if let readyResult, readyResult.id != reviewedResultId { return 1 }
        return 3
    }

    public var threadId: String
    public var title: String
    public var createdAt: Double
    public var modelSelection: ModelSelection?
    public var busy: Bool?
    /// Runtime state from newer computers; used to recover approvals in
    /// background threads without downloading every conversation.
    public var activity: String?
    /// This thread's own turn is done and a dispatched teammate has not
    /// settled yet (#1223): a wait, not work. Newer computers send it while
    /// leaving busy/activity idle, so older builds simply see the thread
    /// idle instead of spinning a work glyph for the whole teammate run.
    public var waitingOnTeammate: Bool?
    public var unread: Bool?
    public var approvalMode: String?
    public var approvalPicked: Bool? = nil
    public var autoApprove: Bool?
    public var alwaysAllow: [String]?
    public var projectId: String?
    public var openedBy: ThreadOpener?
    public var closedBy: ThreadCloser?
    /// When the person put this thread away, in epoch milliseconds. The
    /// field's presence — not its value — marks the thread archived: the
    /// task API accepts any epoch number, so a thread persisted with
    /// archivedAt: 0 is archived. Absent means it was never put away.
    public var archivedAt: Double?
    /// Bot-only internal execution. Keep it addressable, but out of thread pickers.
    public var routineRunId: String?
    /// The person pinned this thread above the update-ordered list.
    public var pinned: Bool? = nil
    /// Newest message time. Absent on older computers; the list uses createdAt.
    public var updatedAt: Double? = nil
    /// When the person last opened this thread or wrote in it, on any
    /// device. Absent until it is used, and from older computers.
    public var usedAt: Double? = nil
    /// The thread's own linked repos, first is primary. Absent means it
    /// inherits its bot's or group's list (`shared/repos.ts`).
    public var repoIds: [String]? = nil
    /// "watch" for a Watch-Along thread; absent for an ordinary chat.
    public var kind: String? = nil
    /// The video a Watch-Along thread plays (`WatchAlong.video(for:)`).
    public var watch: WatchVideo? = nil

    /// The time the thread list sorts and stamps by.
    public var listStamp: Double { updatedAt ?? createdAt }

    /// The thread list's quiet second line, worded as the desktop words it.
    public var openedByLabel: String? {
        openedBy.map { "opened by \($0.name)" }
    }

    /// A bot closed this thread and nothing has happened there since.
    public var isClosed: Bool { closedBy != nil }

    /// Archived means the field is present, not nonzero: the task API
    /// accepts any epoch number, so a thread persisted with
    /// archivedAt: 0 is archived.
    public var isArchived: Bool { archivedAt != nil }

    /// Working is activity or flag: the wire can carry either alone, so the
    /// archive action's busy gate and the working status ask the same
    /// question. A run counts as work here exactly as its row already
    /// labels it Working.
    public var isWorking: Bool { activity == "working" || activity == "running" || busy == true }

    /// The one line under a title: who closed it once a bot has, "Archived"
    /// once the person put it away, otherwise who opened it, otherwise
    /// nothing. Closed wins because it is the newer fact; archived wins over
    /// the opener because it explains why the row sits where it does.
    public var bylineLabel: String? {
        if let closedBy { return "closed by \(closedBy.name)" }
        return isArchived ? "Archived" : openedByLabel
    }

    /// Waiting on a dispatched teammate: the thread's own turn is done and
    /// a teammate has not settled. Flag-only, matching Android: the live
    /// #1228 wire paints busy, working, and this flag together during a
    /// coordination wait, so the flag alone decides — a quiet wait, never
    /// the work spinner.
    public var isWaitingOnTeammate: Bool { waitingOnTeammate == true }

    /// Whether the row must stay in the list regardless of closed state:
    /// it is working, waiting on someone, has something they have not read,
    /// or is holding a queued send. Queued is client state the harness
    /// reports out-of-band, so it arrives as an input rather than living on
    /// the wire-decoded task.
    public func demandsAttention(queued: Bool = false) -> Bool {
        if isWorking || isWaitingOnTeammate || unread == true { return true }
        if queued { return true }
        switch activity {
        case "waiting-on-you", "waiting", "queued": return true
        default: return false
        }
    }
}

/// A message the harness is holding until the running turn settles. The
/// phone's copy of a server-owned queue entry, identified by the harness's
/// queueId and never by its text.
public struct QueuedSend: Codable, Hashable, Identifiable, Sendable {
    public var queueId: String
    public var text: String
    /// Why the harness held it. "capacity" is the known value; anything else
    /// parses and is shown as a plain queued line.
    public var reason: String?

    public var id: String { queueId }

    public init(queueId: String, text: String, reason: String? = nil) {
        self.queueId = queueId
        self.text = text
        self.reason = reason
    }
}

public struct Bot: Codable, Hashable, Identifiable, Sendable {
    public var workMode: String? = nil
    public var workModeWorkspaceOverride: Bool? = nil
    /// Workspace GOD MODE reaches this bot; a level picked on it or on a
    /// thread (approvalPicked) still wins.
    public var workspaceBypass: Bool? = nil
    public var approvalPicked: Bool? = nil
    public var id: String
    public var threadId: String
    public var name: String
    public var title: String
    public var description: String
    public var notifications: Bool
    public var color: String
    /// An app-owned `/api/attachments/:name` URL. The URL is intentionally
    /// relative so every paired device fetches it from its own computer.
    public var avatarUrl: String?
    /// `mascot` draws the mascot itself — its gradient body with the bot's
    /// live face on top. The rest crop `avatarUrl` and replace the mascot
    /// entirely, and the value names the mask. See `shared/bot-avatar.ts`.
    public var avatarCrop: AvatarCrop?
    public var unread: Bool
    public var modelSelection: ModelSelection
    public var createdAt: Double
    public var busy: Bool?
    /// Live frames of this bot's screen are being captured right now. A busy
    /// bot with this false is working off-screen (text, shell), so no frame
    /// is coming. Absent on older harnesses: fall back to `busy` alone.
    public var screenLive: Bool?
    /// A dispatched teammate has not settled yet; the bot itself is waiting
    /// on it rather than working (#1223). Carries the active thread's wait;
    /// per-thread waits live on the task.
    public var waitingOnTeammate: Bool?
    public var pinned: Bool?
    /// Epoch ms when the bot was pinned; orders the pinned list. Absent on
    /// older pins and older harnesses.
    public var pinnedAt: Double?
    public var hidden: Bool?
    /// Desktop sidebar section. Missing or blank means the built-in Bots area.
    public var section: String?
    public var chiefOfStaff: Bool?
    /// "chibi" marks the built-in orchestrator. Absent on every other bot
    /// and on older harnesses.
    public var builtin: String?
    /// The person's own Private Bot (shared/personal-bot.ts): it runs only
    /// on their personal AI accounts and shows a "Private" badge. Absent on
    /// every other bot and on older harnesses. Created on the desktop only.
    public var personal: Bool?
    /// Linked repos every thread of this bot inherits unless it has its own.
    public var repoIds: [String]? = nil
    /// ask, auto, full, or custom. Missing on older harnesses; autoApprove
    /// remains the compatibility mirror for older companion builds.
    public var approvalMode: String?
    public var autoApprove: Bool?
    public var alwaysAllow: [String]?
    public var computer: String?
    /// Which cloud computer backs `computer == "cloud"`. Absent (older
    /// harnesses included) means the hosted Box; "vps" means the user's own
    /// server, which has no interactive desktop to offer a phone.
    public var cloudBackend: String?
    public var speakReplies: Bool?
    public var voice: String?
    public var mascotExpression: String?
    /// Which body from the mascot body catalog this bot wears. Absent (an
    /// older harness included) means the shipped `cursor` silhouette.
    public var mascotBody: String?
    public var tasks: [BotTask]?
    public var projects: [BotProject]?
    public var messages: [Message]?
    public var activeLeafId: String?
    /// Paged responses only: there is more transcript above what you got.
    public var hasMore: Bool?
    /// A subscription bot (shared/subscription-bots.ts): Atomic made it for
    /// one signed-in AI account and it wears that provider's official logo
    /// (`subscriptionProviderLogo`). Absent on every other bot and on older
    /// harnesses.
    public var subscription: BotSubscription? = nil

    /// Routine results are ordinary tasks; only their per-run executions are hidden.
    public var visibleTasks: [BotTask] {
        (tasks ?? []).filter { $0.routineRunId == nil }
    }

    /// Older computers only send the profile default. Newer ones snapshot
    /// each thread's model independently, including the thread open here.
    public var currentTaskModelSelection: ModelSelection {
        tasks?.first { $0.threadId == threadId }?.modelSelection ?? modelSelection
    }

    public var currentTaskBusy: Bool? {
        tasks?.first { $0.threadId == threadId }?.busy ?? busy
    }

    /// What the live screen view can expect. `offScreen` means working with
    /// no capture running, so waiting for a frame would wait forever. An
    /// older harness never sends `screenLive`, so busy alone reads as live.
    public var screenPreview: ScreenPreview {
        guard busy == true else { return .idle }
        return screenLive == false ? .offScreen : .live
    }

    /// Where opening this bot lands, as shared/opening-thread.ts decides it:
    /// the conversation the person used most recently (the newest `usedAt`,
    /// on any device), never an archived thread or a routine run. Until a
    /// thread has been used (an older computer, or nothing opened since it
    /// began tracking), the newest conversation the person started stands
    /// in, never one another bot opened. Nil when nothing qualifies.
    public var openingThreadId: String? {
        let open = (tasks ?? []).filter { $0.routineRunId == nil && $0.archivedAt == nil }
        let used = open.filter { $0.usedAt != nil }
        let tracked = !used.isEmpty
        let pool = tracked ? used : open.filter { $0.openedBy == nil }
        func stamp(_ task: BotTask) -> Double { tracked ? task.usedAt ?? 0 : task.updatedAt ?? task.createdAt }
        var latest: BotTask?
        // tasks arrive newest first, so a tie keeps the newer thread
        for task in pool where latest.map({ stamp(task) > stamp($0) }) ?? true { latest = task }
        return latest?.threadId
    }

    /// A view snapshot, never a replacement for the shared profile record.
    /// The selected thread stays local even when another client navigates.
    public func projected(forThread selectedThreadId: String) -> Bot? {
        let task = tasks?.first { $0.threadId == selectedThreadId }
        guard task != nil || selectedThreadId == threadId else { return nil }
        var view = self
        view.threadId = selectedThreadId
        view.modelSelection = task?.modelSelection ?? modelSelection
        view.busy = task?.busy ?? (selectedThreadId == threadId ? busy : false)
        view.waitingOnTeammate = task?.waitingOnTeammate ?? (selectedThreadId == threadId ? waitingOnTeammate : false)
        view.unread = task?.unread ?? (selectedThreadId == threadId ? unread : false)
        view.approvalMode = task?.approvalMode ?? task?.autoApprove.map { $0 ? "auto" : "ask" } ?? approvalMode
        if workMode != nil {
            // A level picked in this thread wins over workspace GOD MODE.
            let covered = workspaceBypass.map { $0 && view.approvalMode != "plan" && !(task?.approvalPicked ?? approvalPicked ?? false) }
                ?? (workModeWorkspaceOverride == true)
            view.workMode = covered ? "full" : view.approvalMode ?? "ask"
            view.workModeWorkspaceOverride = covered
        }
        view.autoApprove = task?.autoApprove ?? autoApprove
        view.alwaysAllow = task?.alwaysAllow ?? alwaysAllow
        if selectedThreadId != threadId {
            view.messages = nil
            view.activeLeafId = nil
            view.hasMore = nil
        }
        return view
    }
}

/// What a bot's live screen view can expect; see `Bot.screenPreview`.
public enum ScreenPreview: Sendable, Equatable {
    case live, offScreen, idle
}

public enum AvatarCrop: String, Codable, CaseIterable, Hashable, Sendable {
    case mascot, circle, rounded, square

    /// The desktop may gain crop modes before this app updates. Falling back
    /// keeps the complete bot/fleet payload decodable and guarantees a safe,
    /// deterministic identity image instead of dropping the agent.
    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? .mascot
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}

/// The "who" section of a bot overview: identity and its soul in one line.
public struct BotOverviewWho: Codable, Hashable, Sendable {
    public var name: String
    public var title: String
    public var blurb: String
    public var soulLead: String
}

public struct BotOverviewRecent: Codable, Hashable, Sendable {
    /// epoch milliseconds, like every other timestamp on the wire
    public var at: Double
    public var summary: String
}

/// A read-only summary of one bot: who it is, what it does, what it can
/// reach, what it won't do, and its recent activity. No settings and no
/// transcript — this is the shape a phone is allowed to poll for.
public struct BotOverview: Codable, Hashable, Sendable {
    public var who: BotOverviewWho
    public var does: [String]
    public var reaches: [String]
    public var wont: [String]
    public var recent: [BotOverviewRecent]
}

public struct GroupResponder: Codable, Hashable, Sendable {
    public var kind: String
    public var botId: String?
}

public struct Room: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var threadId: String
    public var name: String
    public var memberIds: [String]
    public var defaultResponder: GroupResponder
    public var bulletin: String
    public var unread: Bool
    public var createdAt: Double
    public var dm: Bool?
    /// Desktop sidebar section. Missing or blank means the built-in Channels area.
    public var section: String?
    public var busyBotId: String?
    /// True while any member (or a hand-off) is mid-turn, as the desktop's
    /// composer reads it. Absent on older harnesses: `busyBotId` alone.
    public var working: Bool?
    /// The person pinned this room to the top of the home screen.
    public var pinned: Bool?
    /// Epoch ms when the room was pinned; orders the pinned row.
    public var pinnedAt: Double?
    /// Independent user conversations in this channel. Bot-to-bot rooms
    /// omit tasks because their transcript is the canonical private chat.
    public var repoIds: [String]? = nil
    public var tasks: [BotTask]?
    public var messages: [Message]?
    public var hasMore: Bool?
}

// MARK: - Responses

struct Lossy<Element: Decodable>: Decodable {
    let value: Element?

    init(from decoder: Decoder) throws {
        value = try? Element(from: decoder)
    }
}

public struct Fleet: Decodable, Sendable {
    public var bots: [Bot]
    public var groups: [Room]
    /// Held sends for every bot thread, the same snapshot the
    /// bot.queued frames carry. Older computers omit it.
    public var botQueuedMessages: [String: [QueuedSend]]?

    private enum CodingKeys: String, CodingKey { case bots, groups, botQueuedMessages }

    public init(bots: [Bot], groups: [Room], botQueuedMessages: [String: [QueuedSend]]? = nil) {
        self.bots = bots
        self.groups = groups
        self.botQueuedMessages = botQueuedMessages
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        bots = try container.decodeIfPresent([Lossy<Bot>].self, forKey: .bots)?.compactMap(\.value) ?? []
        groups = try container.decodeIfPresent([Lossy<Room>].self, forKey: .groups)?.compactMap(\.value) ?? []
        // One malformed entry must not cost the whole fleet: the roster is
        // worth more than the queue note beside it.
        botQueuedMessages = (try? container.decodeIfPresent(
            [String: [Lossy<QueuedSend>]].self,
            forKey: .botQueuedMessages
        ))??.mapValues { list in list.compactMap(\.value) }
    }
}

public struct ThreadPage: Codable, Sendable {
    public var messages: [Message]
    public var hasMore: Bool?
    public var activeLeafId: String?
}

public struct SearchHit: Codable, Hashable, Identifiable, Sendable {
    public var threadId: String
    public var messageId: String
    public var at: Double
    public var role: Message.Role
    public var kind: Message.Kind
    public var snippet: String
    public var matchStart: Int
    public var matchLength: Int
    public var botId: String?
    public var groupId: String?
    public var name: String
    public var task: String?
    public var onActivePath: Bool

    public var id: String { "\(threadId):\(messageId)" }
}

public struct TranscriptExport: Sendable {
    public var data: Data
    public var filename: String
    public var contentType: String

    public init(data: Data, filename: String, contentType: String) {
        self.data = data
        self.filename = filename
        self.contentType = contentType
    }
}

public struct PairedDevice: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var createdAt: Double
    public var lastSeenAt: Double
}

public struct PairResponse: Codable, Sendable {
    public var token: String
    public var device: PairedDevice
    /// What the computer calls itself — worth showing so someone with two
    /// paired machines can tell them apart.
    public var serverName: String
    /// Every address the computer answers on, best first. Stored with the
    /// connection so the app can walk to the next one when the address it
    /// paired on stops resolving. Absent from older sidecars.
    public var hosts: [String]?
    /// Full HTTPS/HTTP routes from newer sidecars. Absent during a staggered
    /// rollout; `hosts` remains the compatibility path for older builds.
    public var endpoints: [CompanionEndpoint]?
    /// The machine's own name and MagicDNS label. Absent from older sidecars.
    public var workspaceName: String?
    public var computerName: String?
    public var tailnetHostName: String?
    /// The computer's 100.x tailnet address, a rename-proof identifier.
    public var tailnetAddress: String?

    private enum CodingKeys: String, CodingKey {
        case token, device, serverName, hosts, endpoints, workspaceName, computerName, tailnetHostName, tailnetAddress
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        token = try container.decode(String.self, forKey: .token)
        device = try container.decode(PairedDevice.self, forKey: .device)
        serverName = try container.decode(String.self, forKey: .serverName)
        hosts = try container.decodeIfPresent([String].self, forKey: .hosts)
        workspaceName = try? container.decodeIfPresent(String.self, forKey: .workspaceName)
        computerName = try? container.decodeIfPresent(String.self, forKey: .computerName)
        tailnetHostName = try? container.decodeIfPresent(String.self, forKey: .tailnetHostName)
        tailnetAddress = TailnetAddress.cleaned(try? container.decodeIfPresent(String.self, forKey: .tailnetAddress))
        if container.contains(.endpoints) {
            // These routes are advisory and the credential may already have
            // been redeemed. One malformed or future-kind entry must not
            // discard the valid token and legacy host fallback with it.
            endpoints = (try? container.decode([Lossy<CompanionEndpoint>].self, forKey: .endpoints))?
                .compactMap(\.value) ?? []
        } else {
            endpoints = nil
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(token, forKey: .token)
        try container.encode(device, forKey: .device)
        try container.encode(serverName, forKey: .serverName)
        try container.encodeIfPresent(hosts, forKey: .hosts)
        try container.encodeIfPresent(endpoints, forKey: .endpoints)
        try container.encodeIfPresent(workspaceName, forKey: .workspaceName)
        try container.encodeIfPresent(computerName, forKey: .computerName)
        try container.encodeIfPresent(tailnetHostName, forKey: .tailnetHostName)
        try container.encodeIfPresent(tailnetAddress, forKey: .tailnetAddress)
    }
}

/// The authenticated, refreshable connection identity advertised by the
/// companion sidecar at `GET /api/companion/endpoints`.
///
/// This intentionally mirrors only the non-secret routing subset of a pair
/// response. Existing paired phones can learn that hosted access was enabled
/// later without minting another device token or scanning another QR code.
public struct CompanionConnectionMetadata: Decodable, Sendable {
    public var serverName: String
    public var hosts: [String]?
    public var endpoints: [CompanionEndpoint]
    public var workspaceName: String?
    public var computerName: String?
    public var tailnetHostName: String?
    public var tailnetAddress: String?

    private enum CodingKeys: String, CodingKey {
        case serverName, hosts, endpoints, workspaceName, computerName, tailnetHostName, tailnetAddress
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        serverName = try container.decode(String.self, forKey: .serverName)
        hosts = try container.decodeIfPresent([String].self, forKey: .hosts)
        workspaceName = try? container.decodeIfPresent(String.self, forKey: .workspaceName)
        computerName = try? container.decodeIfPresent(String.self, forKey: .computerName)
        tailnetHostName = try? container.decodeIfPresent(String.self, forKey: .tailnetHostName)
        tailnetAddress = TailnetAddress.cleaned(try? container.decodeIfPresent(String.self, forKey: .tailnetAddress))

        // Endpoint metadata is a replacement snapshot, not an optional hint.
        // Keep a future malformed kind from discarding valid routes beside it,
        // but reject a response with no usable route so the caller retains its
        // last known-good snapshot.
        let decoded = try container.decode([Lossy<CompanionEndpoint>].self, forKey: .endpoints)
            .compactMap(\.value)
        let stable = decoded.enumerated().sorted {
            $0.element.priority == $1.element.priority
                ? $0.offset < $1.offset
                : $0.element.priority < $1.element.priority
        }.map(\.element)
        var seen = Set<String>()
        endpoints = stable.filter { seen.insert($0.url).inserted }.prefix(8).map { $0 }
        guard !endpoints.isEmpty else {
            throw DecodingError.dataCorruptedError(
                forKey: .endpoints,
                in: container,
                debugDescription: "Companion endpoint metadata must contain at least one valid route."
            )
        }
    }
}

/// A freshly minted provider viewer. It is deliberately not Codable for
/// persistence: the URL is a short-lived bearer credential and belongs only
/// in memory for the browser session that requested it.
public struct CloudDesktopSession: Decodable, Sendable {
    public let url: URL

    private enum CodingKeys: String, CodingKey { case joinUrl }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let raw = try container.decode(String.self, forKey: .joinUrl)
        guard let parsed = URL(string: raw),
              parsed.scheme?.lowercased() == "https",
              parsed.host != nil
        else {
            throw DecodingError.dataCorruptedError(
                forKey: .joinUrl,
                in: container,
                debugDescription: "Cloud desktop URL must be HTTPS"
            )
        }
        url = parsed
    }
}

public struct ProviderSnapshot: Codable, Hashable, Sendable {
    public var state: String
    public var reason: String?
    public var authenticated: Bool?
    public var version: String?

    public var isAvailable: Bool { state == "available" }
}

public struct ModelOption: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var label: String
}

public struct ModelCatalog: Codable, Hashable, Sendable {
    public var `default`: String
    public var options: [ModelOption]
}

/// The small, phone-safe part of an engine's capabilities needed by bot
/// settings. Missing capabilities or effort levels mean the engine does not
/// offer a reasoning control.
public struct InstanceCapabilities: Codable, Hashable, Sendable {
    public var effortLevels: [String]?
    /// The engine takes words into a running turn (a live steer). False or
    /// absent means Steer has to stop the turn so the held words run next.
    public var queueing: Bool?

    public init(effortLevels: [String]? = nil, queueing: Bool? = nil) {
        self.effortLevels = effortLevels
        self.queueing = queueing
    }
}

public struct Instance: Codable, Hashable, Identifiable, Sendable {
    public var instanceId: String
    public var driverKind: String
    public var displayName: String?
    public var snapshot: ProviderSnapshot
    public var models: ModelCatalog
    public var capabilities: InstanceCapabilities? = nil
    /// The name every list shows ("Claude · Personal", "ChatGPT", "Nous
    /// Research"), from the server (shared/engine-choices.ts), so the phone
    /// names engines exactly as the desktop does. Absent on older servers.
    public var label: String? = nil

    public var id: String { instanceId }

    /// The server's label, else the engine's own name, else its id.
    public var listLabel: String {
        for name in [label, displayName] {
            if let trimmed = name?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty { return trimmed }
        }
        return instanceId
    }
}

public struct InstanceList: Codable, Sendable {
    public var instances: [Instance]
}

/// Which engine actually speaks — `VoiceProvider` in `server/tts/index.ts`.
/// Derived from `ConfigFlag.provider`, never decoded straight off the wire.
public enum VoiceProvider: Hashable, Sendable {
    case elevenlabs
    case fish
    case system
    case chatterbox

    /// The exact string the config write carries. The server matches
    /// spellings, not meanings, so neither does this.
    public var wireValue: String {
        switch self {
        case .elevenlabs: "elevenlabs"
        case .fish: "fish"
        case .system: "system"
        case .chatterbox: "chatterbox"
        }
    }
}

public struct ConfigFlag: Codable, Hashable, Sendable {
    public var configured: Bool
    public var apiKeyConfigured: Bool?
    public var ready: Bool?
    public var voice: String?
    /// The voice engine, absent on a computer that predates the choice. Read
    /// it through `ConfigStatus.voiceProvider`, which applies the server's own
    /// fallback; nothing should compare this string directly.
    public var provider: String?
    /// Chatterbox's credential is an address, not a key. `describeVoice`
    /// sends it and the model id empty under every other engine — and an
    /// older computer omits them — so both read as "not set".
    public var baseUrl: String?
    public var model: String?
}

public struct Profile: Codable, Hashable, Sendable {
    public var name: String
    public var email: String
}

public struct ConfigStatus: Codable, Sendable {
    public var box: ConfigFlag?
    public var tts: ConfigFlag?
    public var imageGen: ConfigFlag?
    public var profile: Profile?
    /// Read-only here: only the desktop app turns GOD MODE on. Absent on
    /// computers that predate it.
    public var godMode: GodModeStatus?
    /// The Terminal tab and its shell on the computer itself. Absent on
    /// computers that predate them.
    public var features: ConfigFeatures?

    /// Whether synthesis is available on the paired computer. Deliberately
    /// provider-neutral: under ElevenLabs this is a key on file, while under
    /// the built-in engine `providerConfigured` in `server/tts/index.ts`
    /// reports whether the computer has voices it can use and no credential
    /// exists at all. Only the reason behind the flag changes — so anything
    /// that *explains* a false here has to ask `voiceProvider` first.
    /// Either way the credential itself never appears in this response.
    public var isTTSConfigured: Bool {
        tts?.configured == true || tts?.apiKeyConfigured == true
    }

    /// An empty voice means there is no workspace fallback. Clients must not
    /// present that state as a usable "Workspace default" choice.
    public var hasWorkspaceDefaultVoice: Bool {
        !(tts?.voice?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
    }

    public func canSpeak(agentVoice: String?) -> Bool {
        let hasAgentVoice = !(agentVoice?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        return isTTSConfigured && (hasAgentVoice || hasWorkspaceDefaultVoice)
    }

    /// `voiceProvider(cfg)` in `server/tts/index.ts`: only the exact
    /// strings `"fish"`, `"system"`, and `"chatterbox"` select those engines. A missing
    /// field — a computer older than the choice — and an engine this build
    /// has never heard of both fall back to ElevenLabs, which is the
    /// server's own rule and what keeps an unrecognised engine from being
    /// explained to the user with copy written for a different one.
    public var voiceProvider: VoiceProvider {
        switch tts?.provider {
        case "fish": .fish
        case "system": .system
        case "chatterbox": .chatterbox
        default: .elevenlabs
        }
    }

    /// Walkie synthesizes directly on the phone through its own ElevenLabs
    /// key. A voice chosen from another provider's catalog is not compatible.
    public func walkieAgentVoice(_ voice: String?) -> String? {
        voiceProvider == .elevenlabs ? voice : nil
    }
}

// MARK: - Agent profiles, voices, routines, and notifications

public struct BotProfilePatch: Encodable, Sendable {
    /// `nil` means "leave the field alone". Profile actions deliberately send
    /// only the fields they own so an avatar upload cannot overwrite identity
    /// or voice values that changed on another client while the sheet was open.
    public var name: String?
    public var title: String?
    public var description: String?
    public var notifications: Bool?
    public var avatarUrl: AvatarURL?
    public var avatarCrop: AvatarCrop?
    public var mascotBody: String?
    public var voice: String?
    public var speakReplies: Bool?

    /// `avatarUrl` needs three wire states: omitted, a stored path, or JSON
    /// null to clear. A nested optional would technically represent that, but
    /// makes call sites easy to get wrong (`nil` is ambiguous at a glance).
    public enum AvatarURL: Equatable, Sendable {
        case set(String)
        case clear
    }

    public init(
        name: String? = nil,
        title: String? = nil,
        description: String? = nil,
        notifications: Bool? = nil,
        avatarUrl: AvatarURL? = nil,
        avatarCrop: AvatarCrop? = nil,
        mascotBody: String? = nil,
        voice: String? = nil,
        speakReplies: Bool? = nil
    ) {
        self.name = name
        self.title = title
        self.description = description
        self.notifications = notifications
        self.avatarUrl = avatarUrl
        self.avatarCrop = avatarCrop
        self.mascotBody = mascotBody
        self.voice = voice
        self.speakReplies = speakReplies
    }

    private enum CodingKeys: String, CodingKey {
        case name, title, description, notifications, avatarUrl, avatarCrop, mascotBody, voice, speakReplies
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encodeIfPresent(name, forKey: .name)
        try values.encodeIfPresent(title, forKey: .title)
        try values.encodeIfPresent(description, forKey: .description)
        try values.encodeIfPresent(notifications, forKey: .notifications)
        if let avatarUrl {
            switch avatarUrl {
            case let .set(path): try values.encode(path, forKey: .avatarUrl)
            case .clear: try values.encodeNil(forKey: .avatarUrl)
            }
        }
        try values.encodeIfPresent(avatarCrop, forKey: .avatarCrop)
        try values.encodeIfPresent(mascotBody, forKey: .mascotBody)
        try values.encodeIfPresent(voice, forKey: .voice)
        try values.encodeIfPresent(speakReplies, forKey: .speakReplies)
    }
}

public struct Voice: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var label: String
    public var description: String?
}

public struct RoutineSchedule: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case once, daily, interval
        /// A schedule introduced by a newer desktop. It remains visible but
        /// cannot be toggled or saved until the user chooses a supported kind.
        case unknown

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Self(rawValue: raw) ?? .unknown
        }

        public func encode(to encoder: Encoder) throws {
            var container = encoder.singleValueContainer()
            try container.encode(rawValue)
        }
    }
    public var type: Kind
    public var at: Double?
    public var time: String?
    public var weekdays: [Int]?
    public var everyMinutes: Int?
    public var anchorAt: Int64?

    public static func once(at: Date) -> Self {
        .init(type: .once, at: at.timeIntervalSince1970 * 1_000, time: nil, weekdays: nil)
    }

    public static func daily(time: String, weekdays: [Int]) -> Self {
        .init(type: .daily, at: nil, time: time, weekdays: weekdays)
    }

    public static func interval(everyMinutes: Int, anchorAt: Date) -> Self {
        .init(
            type: .interval,
            at: nil,
            time: nil,
            weekdays: nil,
            everyMinutes: everyMinutes,
            anchorAt: Int64((anchorAt.timeIntervalSince1970 * 1_000).rounded())
        )
    }
}

public struct Routine: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var prompt: String
    public var botId: String
    public var runOn: String
    public var enabled: Bool
    public var schedule: RoutineSchedule
    public var durationMinutes: Int
    public var timeoutMinutes: Int?
    public var nextRunAt: Double?
    public var createdAt: Double
    public var updatedAt: Double
}

public struct RoutineRun: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var routineId: String
    public var routineName: String
    public var prompt: String?
    public var durationMinutes: Int?
    public var timeoutMinutes: Int?
    public var botId: String
    public var runOn: String
    public var scheduledFor: Double
    public var status: String
    public var manual: Bool
    public var triggerSource: String?
    public var threadId: String?
    public var startedAt: Double?
    public var finishedAt: Double?
    public var output: String?
    public var error: String?
    public var createdAt: Double
    public var seenAt: Double?
}

public struct RoutineInput: Encodable, Sendable {
    public var name: String
    public var prompt: String
    public var botId: String
    public var runOn: String
    public var enabled: Bool?
    public var schedule: RoutineSchedule
    public var durationMinutes: Int
    /// A value replaces the stored limit; nil leaves it unchanged on PATCH.
    public var timeoutMinutes: Int?
    /// Explicitly writes JSON null when `timeoutMinutes` is nil.
    public var clearTimeout: Bool

    public init(
        name: String, prompt: String, botId: String, runOn: String = "maus",
        enabled: Bool? = nil, schedule: RoutineSchedule, durationMinutes: Int = 30,
        timeoutMinutes: Int? = nil, clearTimeout: Bool = false
    ) {
        self.name = name
        self.prompt = prompt
        self.botId = botId
        self.runOn = runOn
        self.enabled = enabled
        self.schedule = schedule
        self.durationMinutes = durationMinutes
        self.timeoutMinutes = timeoutMinutes
        self.clearTimeout = clearTimeout
    }

    private enum CodingKeys: String, CodingKey {
        case name, prompt, botId, runOn, enabled, schedule, durationMinutes, timeoutMinutes
    }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(name, forKey: .name)
        try values.encode(prompt, forKey: .prompt)
        try values.encode(botId, forKey: .botId)
        try values.encode(runOn, forKey: .runOn)
        try values.encodeIfPresent(enabled, forKey: .enabled)
        try values.encode(schedule, forKey: .schedule)
        try values.encode(durationMinutes, forKey: .durationMinutes)
        if let timeoutMinutes { try values.encode(timeoutMinutes, forKey: .timeoutMinutes) }
        else if clearTimeout { try values.encodeNil(forKey: .timeoutMinutes) }
    }
}

public enum RoutineRunLocation: String, CaseIterable, Codable, Hashable, Sendable {
    case maus
    case cloud
}

/// Desktop-equivalent run-location availability, derived only from paired-safe
/// status endpoints. Selecting Cloud VM requires both the host credential and
/// an available Box agent. An existing cloud routine remains editable without
/// silently changing where it runs if that VM is temporarily unavailable.
public struct RoutineRunAvailability: Equatable, Sendable {
    public var cloudConfigured: Bool
    public var cloudInstanceAvailable: Bool

    public init(config: ConfigStatus?, instances: [Instance]) {
        cloudConfigured = config?.box?.configured == true
        cloudInstanceAvailable = instances.contains {
            $0.driverKind == "boxAgent" && $0.snapshot.isAvailable
        }
    }

    public var cloudReady: Bool { cloudConfigured && cloudInstanceAvailable }

    public func canSelect(_ location: RoutineRunLocation, preserving current: RoutineRunLocation) -> Bool {
        location == .maus || cloudReady || current == .cloud
    }
}

public extension Routine {
    var runLocation: RoutineRunLocation {
        RoutineRunLocation(rawValue: runOn) ?? .maus
    }

    /// Mirrors the desktop `canToggleRoutine` policy. A one-time routine has
    /// no meaningful Resume action once its scheduled instant has passed.
    func canToggle(at date: Date = Date()) -> Bool {
        switch schedule.type {
        case .daily:
            true
        case .interval:
            (5...1_440).contains(schedule.everyMinutes ?? 0) && schedule.anchorAt != nil
        case .once:
            (schedule.at ?? -.infinity) > date.timeIntervalSince1970 * 1_000
        case .unknown:
            false
        }
    }
}

public struct NotificationTarget: Equatable, Sendable {
    public let botId: String
    public let threadId: String

    public init?(botId: String?, threadId: String?) {
        guard let botId, let threadId,
              !botId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              !threadId.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        else { return nil }
        self.botId = botId
        self.threadId = threadId
    }

    public init?(payload: [String: String]) {
        self.init(botId: payload["botId"], threadId: payload["threadId"])
    }

    public func requiresTaskSwitch(activeThreadId: String) -> Bool {
        threadId != activeThreadId
    }
}

/// The harness's error body. Every non-2xx response carries one.
public struct APIErrorBody: Codable, Sendable {
    public var error: String
    public var code: String? = nil
    /// `TurnErrorCategory` raw value; absent on older computers.
    public var category: String? = nil
}

/// One frame of a bot's computer, as it arrives on the stream.
public struct ScreenFrame: Hashable, Sendable {
    public var png: String
    public var mime: String

    public init(png: String, mime: String) {
        self.png = png
        self.mime = mime
    }

    /// Decoded pixels, or nil if the base64 was not what it claimed to be.
    /// Returning nil rather than throwing keeps the caller a view.
    public var data: Data? { Data(base64Encoded: png) }
}

/// `POST /api/bots/:id/computer/remote-frame`: a JPEG of the whole screen.
/// `width`/`height` are the coordinate space clicks use, which is larger than
/// the picture itself.
public struct RemoteFrame: Decodable, Sendable {
    public let image: Data
    public let width: Double
    public let height: Double
    /// The JPEG's own pixel size and the display it came from. Echoed back
    /// with every pointer event so the host can reject a stale picture
    /// (docs/computer-pointer-contract.md). Nil from a host without them.
    public let frameWidth: Int?
    public let frameHeight: Int?
    public let display: String?
    /// The host's operating system (Node's `process.platform`), which picks
    /// Cmd or Ctrl for the shortcut bar. Nil from an older host: a Mac.
    public let platform: String?

    private enum CodingKeys: String, CodingKey { case image, width, height, frameWidth, frameHeight, display, platform }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let raw = try container.decode(String.self, forKey: .image)
        let prefix = "data:image/jpeg;base64,"
        guard raw.hasPrefix(prefix), let image = Data(base64Encoded: String(raw.dropFirst(prefix.count))) else {
            throw DecodingError.dataCorruptedError(forKey: .image, in: container, debugDescription: "not a JPEG data URI")
        }
        self.image = image
        width = try container.decode(Double.self, forKey: .width)
        height = try container.decode(Double.self, forKey: .height)
        frameWidth = try container.decodeIfPresent(Int.self, forKey: .frameWidth)
        frameHeight = try container.decodeIfPresent(Int.self, forKey: .frameHeight)
        display = try container.decodeIfPresent(String.self, forKey: .display)
        platform = try container.decodeIfPresent(String.self, forKey: .platform)
    }

    public var hostOS: RemoteHostOS { RemoteHostOS(platform: platform) }

    /// A point in a picture shown `shown` big, in screen coordinates.
    public func screenPoint(_ point: CGPoint, in shown: CGSize) -> (x: Int, y: Int) {
        let clamp = { (v: Double, max: Double) in Int(Swift.min(Swift.max(v, 0), max - 1).rounded()) }
        return (clamp(point.x / shown.width * width, width), clamp(point.y / shown.height * height, height))
    }
}

/// `POST /api/bots` — the harness answers with the bot it made.
public struct CreatedBot: Codable, Sendable {
    public var bot: Bot
}

/// `POST /api/groups` — the harness answers with the room it made.
public struct CreatedRoom: Codable, Sendable {
    public var group: Room
}

struct SearchResponse: Codable, Sendable {
    var hits: [SearchHit]
}

struct MessageResponse: Codable, Sendable {
    var message: Message
}

struct ActiveBranchResponse: Codable, Sendable {
    var activeLeafId: String
}

struct BotResponse: Codable, Sendable {
    var bot: Bot
}
struct SidebarSectionResponse: Codable, Sendable {
    var section: String
    var bots: [Bot]
}
struct RoomResponse: Codable, Sendable {
    var group: Room
}
struct VoiceListResponse: Codable, Sendable {
    var voices: [Voice]
    var error: String?
}

struct AttachmentResponse: Codable, Sendable {
    var path: String
    var mime: String
    var bytes: Int
}

struct GeneratedAvatarResponse: Codable, Sendable {
    var avatarUrl: String
    var bot: Bot
}

struct RoutinesResponse: Codable, Sendable {
    var routines: [Routine]
    var runs: [RoutineRun]
}

struct RoutineResponse: Codable, Sendable { var routine: Routine }
struct RoutineRunResponse: Codable, Sendable { var run: RoutineRun }

// MARK: - Server sessions (pairing with a server directly)

/// What `POST /api/auth/pair` returns on a server: the bearer, the session
/// it opened, and the server's public descriptor.
public struct ServerPairResponse: Codable, Sendable {
    public var token: String
    public var session: ServerSession
    public var environment: ServerEnvironment
}

public struct ServerSession: Codable, Hashable, Sendable {
    public var id: String
    public var label: String
    public var scopes: [String]
    public var expiresAt: Double?

    public var isAdmin: Bool { scopes.contains("admin") }
}

/// `GET /.well-known/openmausbot/environment`, served without a session.
public struct ServerEnvironment: Codable, Hashable, Sendable {
    public var environmentId: String
    public var label: String
    public var platform: String?
    public var version: String?
}

/// Keep future attachment kinds decodable; only image entries are displayed.
public struct MessageImageAttachment: Codable, Hashable, Sendable {
    public var kind: String
    public var path: String?
    public var mime: String?
}

public struct CheckInData: Codable, Hashable, Sendable {
    public var headline: String
    public var items: [Item]
    public struct Item: Codable, Hashable, Identifiable, Sendable {
        public var id: String
        public var sentence: String
        public var resultId: String? = nil
        public var target: ThreadRef?
    }
}
