// What the desktop shows around a conversation that the phone mirrors
// read-only: GOD MODE, the model class chip, a thread's linked repos, the
// built-in Chibi, and the notice when a turn moves to another engine.
import Foundation

public struct GodModeStatus: Codable, Hashable, Sendable {
    public var enabled: Bool
    public var available: Bool?
}

public extension Bot {
    /// The built-in orchestrator (`server/builtin-chibi.ts`). Its avatar is
    /// fixed and ships with the app instead of being fetched.
    var isBuiltinChibi: Bool { builtin == "chibi" }
}

// MARK: - Model classes

/// `shared/engine-tiers.ts` MODEL_CLASSES, spelled exactly as shown.
public enum ModelClass: String, Codable, CaseIterable, Sendable {
    case mezcal = "Mezcal"
    case plata = "Plata"
    case reposado = "Reposado"
    case anejo = "Añejo"
}

/// The part of GET /api/model-levels the phone reads.
public struct ModelClassesReport: Decodable, Sendable {
    public struct Run: Decodable, Sendable {
        public var driverKind: String
        public var model: String
        public var effort: String?
    }

    public struct Graded: Decodable, Sendable {
        public struct Grade: Decodable, Sendable {
            public var modelClass: String
        }
        public var id: String
        public var runs: [Run]
        public var modelClass: Grade
    }

    public var models: [Graded]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        models = try container.decodeIfPresent([Lossy<Graded>].self, forKey: .models)?.compactMap(\.value) ?? []
    }

    private enum CodingKeys: String, CodingKey { case models }
}

/// `src/lib/model-classes.ts` buildClassLookup / classOfModel.
public struct ModelClassLookup: Sendable {
    public struct Hit: Equatable, Sendable {
        public var modelClass: ModelClass
        public var effort: String?
    }

    private var byRun: [String: Hit] = [:]
    private var byModel: [String: ModelClass] = [:]

    /// Bundled from the same baseline and grading code as the desktop.
    public static let bundled: ModelClassLookup? = {
        guard let url = Bundle.module.url(forResource: "model-classes", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let report = try? JSONDecoder().decode(ModelClassesReport.self, from: data) else { return nil }
        return ModelClassLookup(report: report)
    }()

    public init(report: ModelClassesReport) {
        for model in report.models {
            guard let modelClass = ModelClass(rawValue: model.modelClass.modelClass) else { continue }
            byModel[model.id] = modelClass
            for run in model.runs {
                byRun[Self.key(run.driverKind, run.model)] = Hit(modelClass: modelClass, effort: run.effort)
                if byModel[run.model] == nil { byModel[run.model] = modelClass }
            }
        }
    }

    /// A local model nothing grades is Añejo.
    public func classOf(driverKind: String?, model: String) -> Hit? {
        if let driverKind, let hit = byRun[Self.key(driverKind, model)] { return hit }
        if let modelClass = byModel[model] { return Hit(modelClass: modelClass) }
        if model.hasPrefix("ollama::") || model.hasPrefix("ollama-launch::") { return Hit(modelClass: .anejo) }
        return nil
    }

    /// "Mezcal (Med)": the effort the bot asks for, else the one the model id names.
    public func chipLabel(driverKind: String?, selection: ModelSelection) -> String? {
        guard let hit = classOf(driverKind: driverKind, model: selection.model) else { return nil }
        return Self.chipLabel(hit.modelClass, effort: selection.effort ?? hit.effort)
    }

    public static func chipLabel(_ modelClass: ModelClass, effort: String?) -> String {
        guard let short = effortShort(effort) else { return modelClass.rawValue }
        return "\(modelClass.rawValue) (\(short))"
    }

    public static func effortShort(_ effort: String?) -> String? {
        switch effort {
        case "low": "Low"
        case "medium": "Med"
        case "high": "High"
        case "xhigh": "X-High"
        case "max": "Max"
        case "minimal": "Min"
        default: nil
        }
    }

    private static func key(_ driverKind: String, _ model: String) -> String { "\(driverKind)\u{0}\(model)" }
}

/// `shared/engine-tiers.ts` EngineMode: how a bot or thread picks its engine.
public struct EngineMode: Codable, Hashable, Sendable {
    /// "tier" (Automatic), "class", or "pinned".
    public var kind: String
    public var modelClass: ModelClass?

    public init(kind: String, modelClass: ModelClass? = nil) {
        self.kind = kind
        self.modelClass = modelClass
    }
}

/// GET /api/bots/:id/model-classes: each class with the model it would run
/// the bot on now, and how the bot and the thread choose today.
public struct BotClassChoices: Decodable, Hashable, Sendable {
    public struct Option: Decodable, Hashable, Sendable {
        public var modelClass: ModelClass
        /// "Claude · Claude Opus 5.5"; nil when nothing in the class is ready.
        public var label: String?

        public init(modelClass: ModelClass, label: String? = nil) {
            self.modelClass = modelClass
            self.label = label
        }
    }

    public var tierClass: ModelClass
    public var bot: EngineMode
    public var thread: EngineMode?
    public var options: [Option]
    /// Hosted workspaces choose models centrally: no class choice.
    public var disabled: Bool?
    /// "Allow free models" (engineTiers.includeFree); nil from servers that predate it.
    public var includeFree: Bool?

    public init(tierClass: ModelClass, bot: EngineMode, thread: EngineMode? = nil, options: [Option], disabled: Bool? = nil, includeFree: Bool? = nil) {
        self.tierClass = tierClass
        self.bot = bot
        self.thread = thread
        self.options = options
        self.disabled = disabled
        self.includeFree = includeFree
    }

    /// The mode the thread runs in: its own, else the bot's.
    public var threadMode: EngineMode { thread ?? bot }

    /// The model Automatic runs: the tier's class's.
    public var automaticLabel: String? { options.first { $0.modelClass == tierClass }?.label }

    /// The class the open thread follows. A pinned model keeps the class the
    /// catalog resolved for it, while Automatic and explicit classes do not
    /// depend on that catalog being loaded on the phone first.
    public func effectiveClass(fallback: ModelClass? = nil) -> ModelClass? {
        switch threadMode.kind {
        case "tier": tierClass
        case "class": threadMode.modelClass
        default: fallback
        }
    }
}

public extension Chat {
    /// The model the open thread runs: the thread's own pick, else the bot's.
    /// A group chat has no one model; each member runs its own.
    var modelSelection: ModelSelection? {
        guard case let .bot(bot) = self else { return nil }
        return currentTask?.modelSelection ?? bot.modelSelection
    }
}

// MARK: - Linked repos

public struct LinkedRepo: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
}

/// GET /api/repos. Worktrees are Settings' business, not the phone's.
public struct RepoList: Decodable, Sendable {
    public var repos: [LinkedRepo]

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        repos = try container.decodeIfPresent([Lossy<LinkedRepo>].self, forKey: .repos)?.compactMap(\.value) ?? []
    }

    private enum CodingKeys: String, CodingKey { case repos }
}

/// GET /api/repos/discover: a git folder one level under ~/repos.
public struct DiscoveredRepo: Decodable, Hashable, Identifiable, Sendable {
    public var name: String
    public var path: String
    /// Set when the folder is already one of your repos.
    public var repoId: String?
    public var id: String { path }
}

public struct DiscoveredRepoList: Decodable, Sendable {
    public var folder: String
    public var repos: [DiscoveredRepo]
}

/// GET /api/repos/github: a repo the signed-in GitHub account can reach.
public struct GitHubRepo: Decodable, Hashable, Identifiable, Sendable {
    public var nameWithOwner: String
    public var description: String?
    public var `private`: Bool
    /// Set when its clone is already one of your repos.
    public var repoId: String?
    public var id: String { nameWithOwner }
}

/// A clone the computer is running (or finished) for `nameWithOwner`.
public struct CloneJob: Decodable, Hashable, Identifiable, Sendable {
    public var nameWithOwner: String
    public var state: String
    public var threadId: String?
    public var repoId: String?
    public var error: String?
    public var id: String { nameWithOwner }
}

public struct GitHubRepoList: Decodable, Sendable {
    public var repos: [GitHubRepo]
    public var clones: [CloneJob]
    /// The GitHub CLI is missing or signed out; `repos` is then empty.
    public var error: String?

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        repos = try container.decodeIfPresent([Lossy<GitHubRepo>].self, forKey: .repos)?.compactMap(\.value) ?? []
        clones = try container.decodeIfPresent([Lossy<CloneJob>].self, forKey: .clones)?.compactMap(\.value) ?? []
        error = try container.decodeIfPresent(String.self, forKey: .error)
    }

    private enum CodingKeys: String, CodingKey { case repos, clones, error }
}

public enum RepoLinks {
    /// "atomic", or "atomic +2" when more repos are linked. Ids the registry
    /// no longer knows are skipped.
    public static func label(for ids: [String], in repos: [LinkedRepo]) -> String? {
        let names = ids.compactMap { id in repos.first { $0.id == id }?.name }
        guard let primary = names.first else { return nil }
        return names.count > 1 ? "\(primary) +\(names.count - 1)" : primary
    }
}

public extension Chat {
    /// `effectiveRepoIds` in `shared/repos.ts`: the thread's own list, else
    /// its bot's or group's.
    func repoIds(for task: BotTask?) -> [String] {
        if let own = task?.repoIds { return own }
        switch self {
        case let .bot(bot): return bot.repoIds ?? []
        case let .room(room): return room.repoIds ?? []
        }
    }

    var currentTask: BotTask? {
        switch self {
        case let .bot(bot): return bot.tasks?.first { $0.threadId == bot.threadId }
        case let .room(room): return room.tasks?.first { $0.threadId == room.threadId }
        }
    }

    func repoLabel(in repos: [LinkedRepo]) -> String? {
        RepoLinks.label(for: repoIds(for: currentTask), in: repos)
    }
}

// MARK: - Pay-per-use

/// `engines.pay_per_use`: every subscription that could serve a turn is
/// resting, so Atomic is on pay-per-use API keys (`PayPerUseEpisode` in
/// `shared/engine-tiers.ts`). The one thing the app says about engines and
/// billing, once per episode; moving between engines otherwise is silent.
public struct PayPerUseEpisode: Codable, Hashable, Sendable {
    public var id: String
    public var startedAt: Double
    /// When the soonest subscription is expected back (epoch ms), if known.
    public var resumesAt: Double?
    /// That subscription's engine, as Settings names it ("Claude").
    public var resumesLabel: String?
    /// Paused until then: turns stop instead of spending.
    public var pausedUntil: Double?
    /// On local models (free) until then.
    public var localUntil: Double?
    public var endedAt: Double?
    public var turns: Int?

    public init(id: String, startedAt: Double, resumesAt: Double? = nil, resumesLabel: String? = nil,
                pausedUntil: Double? = nil, localUntil: Double? = nil, endedAt: Double? = nil, turns: Int? = nil) {
        self.id = id
        self.startedAt = startedAt
        self.resumesAt = resumesAt
        self.resumesLabel = resumesLabel
        self.pausedUntil = pausedUntil
        self.localUntil = localUntil
        self.endedAt = endedAt
        self.turns = turns
    }

    /// Open, and turns are spending on keys right now: not paused, not on
    /// local models. `spendingOnKeys` in `src/lib/pay-per-use.ts`.
    public func spendingOnKeys(now: Date) -> Bool {
        let nowMs = now.timeIntervalSince1970 * 1000
        return endedAt == nil && !((pausedUntil ?? 0) > nowMs) && !((localUntil ?? 0) > nowMs)
    }

    /// A later frame that takes the notice down: it ended, or someone paused
    /// it or chose local models.
    public var closesNotice: Bool {
        endedAt != nil || pausedUntil != nil || localUntil != nil
    }

    public var resumesDate: Date? {
        resumesAt.map { Date(timeIntervalSince1970: $0 / 1000) }
    }
}

/// The episodes this phone has already announced, newest first, so a replay
/// after a reconnect (or a second pairing) does not announce one twice.
/// Persisted by the app as JSON; the server keeps 50 episodes, so do we.
public struct PayPerUseShown: Codable, Hashable, Sendable {
    public private(set) var ids: [String] = []
    static let limit = 50

    public init(ids: [String] = []) {
        self.ids = Array(ids.prefix(Self.limit))
    }

    /// True the first time an episode is seen, and remembers it.
    public mutating func claim(_ id: String) -> Bool {
        guard !ids.contains(id) else { return false }
        ids = Array(([id] + ids).prefix(Self.limit))
        return true
    }

    public var json: String {
        (try? JSONEncoder().encode(ids)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
    }

    public init(json: String) {
        let ids = json.data(using: .utf8).flatMap { try? JSONDecoder().decode([String].self, from: $0) } ?? []
        self.init(ids: ids)
    }
}

/// When a subscription is back, in the phone's local time: the pieces the
/// app words as "at 9:00 AM" today, "tomorrow at 9:00 AM", "Thursday at
/// 9:00 AM" within a week, else "Oct 12 at 9:00 AM" (`formatWhen` in
/// `src/lib/pay-per-use.ts`). The words themselves live in the app's string
/// catalog; this decides which and fills in the day and time.
public enum PayPerUseWhen: Hashable, Sendable {
    case today(time: String)
    case tomorrow(time: String)
    case weekday(day: String, time: String)
    case date(date: String, time: String)

    /// Calendar days in the calendar's zone, not 24-hour windows.
    public init(_ date: Date, now: Date = .now, calendar: Calendar = .current, locale: Locale = .current) {
        let time = Self.format(date, template: "jmm", calendar: calendar, locale: locale)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
        switch days {
        case 0: self = .today(time: time)
        case 1: self = .tomorrow(time: time)
        case 2...6: self = .weekday(day: Self.format(date, template: "EEEE", calendar: calendar, locale: locale), time: time)
        default: self = .date(date: Self.format(date, template: "MMMd", calendar: calendar, locale: locale), time: time)
        }
    }

    private static func format(_ date: Date, template: String, calendar: Calendar, locale: Locale) -> String {
        let formatter = DateFormatter()
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.locale = locale
        formatter.setLocalizedDateFormatFromTemplate(template)
        return formatter.string(from: date)
    }
}
