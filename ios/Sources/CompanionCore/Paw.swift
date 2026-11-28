// PAW (Personal AI Workspace, docs/chibitek/paw.md) on the phone: the same
// status, About me and "suggest a change" the desktop's Settings > PAW shows
// (src/components/PawSettings.tsx), read and written through the paired
// computer (GET /api/paw and friends, allowed in companion/src/routes.ts).
// The workspace itself stays on the computer; nothing here is cached.
import Foundation

public struct PawDepartment: Codable, Hashable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var joined: Bool
}

public struct PawLayers: Codable, Hashable, Sendable {
    public var org: Int
    public var departments: Int
    public var me: Int
}

public struct PawLastSync: Codable, Hashable, Sendable {
    /** Milliseconds since 1970, as the server sends it. */
    public var at: Double
    public var ok: Bool
    public var message: String
    public var source: String?
}

/** GET /api/paw. Every field is optional on the wire so an older or newer
 * computer never makes the screen fail to load. */
public struct PawStatus: Decodable, Hashable, Sendable {
    public var enabled: Bool
    public var root: String
    public var exists: Bool
    public var organization: String
    public var interviewed: Bool
    public var departments: [PawDepartment]
    public var layers: PawLayers
    public var lastSync: PawLastSync?
    public var stale: Int
    public var pendingChanges: Int
    public var filedChanges: Int
    public var aboutMe: String

    enum CodingKeys: String, CodingKey {
        case enabled, root, exists, organization, interviewed, departments, layers, lastSync, stale, pendingChanges, filedChanges, aboutMe
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        enabled = (try? c.decode(Bool.self, forKey: .enabled)) ?? false
        root = (try? c.decode(String.self, forKey: .root)) ?? ""
        exists = (try? c.decode(Bool.self, forKey: .exists)) ?? false
        organization = (try? c.decode(String.self, forKey: .organization)) ?? ""
        interviewed = (try? c.decode(Bool.self, forKey: .interviewed)) ?? false
        departments = (try? c.decode([PawDepartment].self, forKey: .departments)) ?? []
        layers = (try? c.decode(PawLayers.self, forKey: .layers)) ?? PawLayers(org: 0, departments: 0, me: 0)
        lastSync = try? c.decode(PawLastSync.self, forKey: .lastSync)
        stale = (try? c.decode(Int.self, forKey: .stale)) ?? 0
        pendingChanges = (try? c.decode(Int.self, forKey: .pendingChanges)) ?? 0
        filedChanges = (try? c.decode(Int.self, forKey: .filedChanges)) ?? 0
        aboutMe = (try? c.decode(String.self, forKey: .aboutMe)) ?? ""
    }
}

/** A shared file a person may suggest a change to (GET /api/paw/suggestable). */
public struct PawSuggestable: Codable, Hashable, Sendable, Identifiable {
    public var path: String
    public var layer: String
    public var name: String
    public var id: String { path }
}

struct PawSuggestableList: Decodable { let files: [PawSuggestable] }
struct PawSyncResponse: Decodable { let status: PawStatus }
struct PawSuggestionResponse: Decodable { let status: PawStatus? }

/** The interview the desktop runs on first setup (PUT /api/paw/interview). */
public struct PawInterview: Encodable, Hashable, Sendable {
    public var name: String
    public var role: String
    public var department: String
    public var company: String
    public var goals: String
    public var workingStyle: String
    public var chibitek: Bool

    public init(name: String = "", role: String = "", department: String = "", company: String = "",
                goals: String = "", workingStyle: String = "", chibitek: Bool = false) {
        self.name = name
        self.role = role
        self.department = department
        self.company = company
        self.goals = goals
        self.workingStyle = workingStyle
        self.chibitek = chibitek
    }
}

/** The status rows, pure so they are tested without a server: the same rows
 * and order as pawStatusLines in src/components/PawSettings.tsx. */
public enum PawStatusLines {
    public struct Line: Hashable, Sendable {
        public let label: String
        public let value: String
    }

    public static func lines(_ status: PawStatus, now: Date = Date()) -> [Line] {
        let joined = status.departments.filter(\.joined).map(\.name)
        var lines = [
            Line(label: "Location", value: status.root),
            Line(label: "Organization", value: status.organization.isEmpty ? "Not set" : status.organization),
            Line(label: "Your department", value: joined.isEmpty ? "Not set" : joined.joined(separator: ", ")),
            Line(label: "Files", value: "\(status.layers.org) company, \(status.layers.departments) department, \(status.layers.me) yours"),
            Line(label: "Last synced", value: synced(status.lastSync, now: now)),
        ]
        if status.stale > 0 { lines.append(Line(label: "To review", value: "\(status.stale) file(s) not reviewed in 90 days")) }
        if status.pendingChanges > 0 || status.filedChanges > 0 {
            lines.append(Line(label: "Change requests", value: "\(status.pendingChanges) waiting to send, \(status.filedChanges) sent to Mochii"))
        }
        return lines
    }

    static func synced(_ sync: PawLastSync?, now: Date) -> String {
        guard let sync else { return "Not synced yet" }
        guard sync.ok else { return sync.message }
        let minutes = max(0, Int((now.timeIntervalSince1970 * 1_000 - sync.at) / 60_000 + 0.5))
        if minutes < 1 { return "just now" }
        if minutes < 60 { return "\(minutes) min ago" }
        return "\(Int(Double(minutes) / 60 + 0.5)) h ago"
    }
}

/** The phone's Frontier models screen: what each provider's dedicated bot
 * starts on (FrontierModelDefaults), whether that subscription is signed in
 * on the paired computer, and what the provider allows on a phone. */
public enum FrontierModelsReport {
    public struct Row: Hashable, Sendable, Identifiable {
        public let provider: String
        public let name: String
        public let model: String?
        public let effort: String?
        /** An engine of this provider is installed and signed in on the computer. */
        public let signedIn: Bool
        public let summary: String
        public let sources: [String]
        public var id: String { provider }
    }

    public static func rows(instances: [Instance], defaults: [FrontierModelDefault] = FrontierModelDefaults.all) -> [Row] {
        defaults.map { entry in
            let signedIn = instances.contains { instance in
                entry.driverKinds.contains(instance.driverKind) && instance.snapshot.isAvailable && instance.snapshot.authenticated != false
            }
            return Row(provider: entry.provider, name: entry.name, model: entry.label ?? entry.model, effort: entry.effort,
                       signedIn: signedIn, summary: entry.ios.summary, sources: entry.ios.sources)
        }
    }
}

/** GET /api/mcp/defaults: the default Chibitek MCP servers on the computer. */
public struct McpDefaultStatus: Codable, Hashable, Sendable, Identifiable {
    public var name: String
    public var label: String
    public var url: String
    public var configured: Bool
    public var enabled: Bool
    public var unavailable: String?
    public var id: String { name }
}

struct McpDefaultsResponse: Decodable { let servers: [McpDefaultStatus] }
