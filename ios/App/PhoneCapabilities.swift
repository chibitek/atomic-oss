import SwiftUI
import CompanionCore

struct PhoneMCPServer: Codable, Identifiable, Equatable {
    let id: UUID
    var name: String
    var endpoint: URL
    var enabled: Bool
    /// Chibitek's own servers, added on first run. They sit quietly until
    /// signed in instead of interrupting every chat.
    var builtIn: Bool?
    /// Tools the person allowed for good, by name.
    var allowed: [String]?
    /// The Marketplace service at this address, if it is one.
    var connector: PhoneConnector? { PhoneConnector.at(endpoint) }
    var credentialID: String { "phone-mcp-\(id.uuidString)" }
    var signInID: String { "phone-mcp-oauth-\(id.uuidString)" }
}
struct PhoneToolApproval: Identifiable {
    let id = UUID()
    let server: String
    let tool: String
    let arguments: [String: PhoneToolJSON]
    var fromPocketChibi = false
    /// Whether the person may allow this tool for good.
    var canRemember = false
}
enum PhoneToolDecision { case no, once, always }

/// Who answers for a remote tool call.
enum PhoneToolPolicy {
    /// Lookups on the fixed read-only list run; for anything else the person decides, on screen.
    case askOnScreen
    /// Pocket Chibi: the same, and the listed Mochii task changes also run.
    case pocketChibi

    func always(_ server: PhoneMCPServer, tool: String) -> Bool {
        self == .pocketChibi && PocketChibiToolPolicy.always(endpoint: server.endpoint, tool: tool)
    }
}

/// A tool this app runs itself, with no server involved.
struct PhoneLocalTool {
    let tool: PhoneAgentTool
    var progress: String? = nil
    let run: @MainActor ([String: PhoneToolJSON]) async -> String
}

extension PhoneLocalTool {
    @MainActor static func web(_ web: PhoneWebSearch) -> [PhoneLocalTool] {
        zip(PhoneWebSearch.tools, [web.search, web.page]).map { tool, run in
            .init(tool: tool, progress: String(localized: "Searching the web"), run: run)
        }
    }
}

@MainActor @Observable
final class PhoneCapabilities {
    private(set) var skills: [PhoneSkill] = []
    private(set) var servers: [PhoneMCPServer] = []
    private(set) var error: String?
    /// What the safety check reported about the last imported skill, when it was still saved.
    private(set) var notice: String?
    /// Last connection result per server, shown in Settings ("Sign-in required", "3 tools").
    private(set) var status: [UUID: String] = [:]
    /// Connections and tool lists kept between messages, so a chat does not reconnect every time.
    private struct Connected { let client: PhoneMCPClient; let tools: [PhoneMCPTool]; let at: ContinuousClock.Instant; let account: String? }
    private var connected: [UUID: Connected] = [:]
    /// Tool lists outlive their connections. A list read a while ago answers now and is read again for the next question.
    private struct Listed { let tools: [PhoneMCPTool]; let at: ContinuousClock.Instant; let account: String? }
    private var listed: [UUID: Listed] = [:]
    private var connecting: [UUID: Task<Connected, Error>] = [:]
    private static let connectionAge = Duration.seconds(600)
    private static let listAge = Duration.seconds(24 * 3600)
    /// A service that is slow to connect joins the next question instead of holding up this one.
    private static let patience = Duration.seconds(5)
    static let mostServers = 32
    private(set) var approval: PhoneToolApproval?
    private var approvalResult: CheckedContinuation<PhoneToolDecision, Never>?
    let calendar = PhoneCalendarAccess()
    let weather = PhoneWeatherAccess()
    /// On unless the person switched it off.
    var webSearchOn = UserDefaults.standard.object(forKey: "phone.webSearch") as? Bool ?? true {
        didSet { UserDefaults.standard.set(webSearchOn, forKey: "phone.webSearch") }
    }
    @ObservationIgnored let pocketChibiApproval = PocketChibiApproval()
    private var loaded = false
    private struct Saved: Codable { var skills: [PhoneSkill]; var servers: [PhoneMCPServer]; var defaultsAdded: Bool? }
    /// Nexus and Mochii come with the app. Added once; removing one sticks.
    static let builtInServers: [(name: String, endpoint: URL)] = [
        ("Nexus", PocketChibiToolPolicy.nexus),
        ("Mochii", PocketChibiToolPolicy.mochii),
    ]
    private var defaultsAdded = false
    private let file = LocalChatStore.applicationSupport(fileName: "phone-capabilities.json").url

    func load() {
        guard !loaded else { return }
        do {
            if FileManager.default.fileExists(atPath: file.path) {
                let data = try Data(contentsOf: file)
                guard data.count <= 2 * 1024 * 1024 else { throw PhoneAgentError.tooLarge }
                let saved = try JSONDecoder().decode(Saved.self, from: data)
                guard saved.skills.count <= 32, saved.servers.count <= Self.mostServers,
                      Set(saved.skills.map(\.name)).count == saved.skills.count,
                      Set(saved.servers.map(\.id)).count == saved.servers.count else { throw PhoneAgentError.tooLarge }
                let validatedSkills = try saved.skills.map { try PhoneSkill(name: $0.name, instructions: $0.instructions, files: $0.files) }
                for server in saved.servers { try PhoneMCPClient.validate(endpoint: server.endpoint, token: nil) }
                skills = validatedSkills; servers = saved.servers; defaultsAdded = saved.defaultsAdded == true
            }
            loaded = true; error = nil
        } catch { self.error = "Couldn't open this iPhone's skills and tools. Your saved settings have not been replaced."; return }
        addBuiltInServers()
    }
    private func addBuiltInServers() {
        guard !defaultsAdded else { return }
        let missing = Self.builtInServers.filter { builtIn in !servers.contains { $0.endpoint == builtIn.endpoint } }
        let added = missing.map { PhoneMCPServer(id: UUID(), name: $0.name, endpoint: $0.endpoint, enabled: true, builtIn: true) }
        guard servers.count + added.count <= Self.mostServers else { return }
        // Not saved means not added: the next launch tries again.
        try? save(skills: skills, servers: servers + added, markDefaultsAdded: true)
    }
    /// A built-in server joins chats once it has a sign-in or a key, or the person is signed in with Chibitek.
    func ready(_ server: PhoneMCPServer) -> Bool {
        guard server.enabled else { return false }
        return server.builtIn != true || hasOwnSignIn(server) || usesChibitekSignIn(server)
    }
    private func hasOwnSignIn(_ server: PhoneMCPServer) -> Bool {
        signedIn(server) || (try? Keychain.token(for: server.credentialID)) != nil
    }
    /// Nexus and Mochii accept the sign-in Atomic already has, as on the Mac. A sign-in or key of their own goes first.
    func usesChibitekSignIn(_ server: PhoneMCPServer) -> Bool {
        PocketChibiToolPolicy.acceptsChibitekSignIn(server.endpoint) && StikiAccount.shared.isSignedIn && !hasOwnSignIn(server)
    }
    var hasCapabilities: Bool { calendar.allowed || weather.allowed || !skills.isEmpty || servers.contains(where: ready) }

    /// Ponytail ships inside the app, off until switched on. Its instructions go only
    /// to cloud models; Apple Intelligence and downloaded models are too small, as on the Mac.
    var ponytailOn = UserDefaults.standard.bool(forKey: "addon.ponytail") {
        didSet { UserDefaults.standard.set(ponytailOn, forKey: "addon.ponytail") }
    }
    /// UI design skills ship inside the app too, off until switched on. Like Ponytail's
    /// skills they are used with /skill and do not count toward the 32 saved skills.
    var uiSkillsOn = UserDefaults.standard.bool(forKey: "addon.ui-skills") {
        didSet { UserDefaults.standard.set(uiSkillsOn, forKey: "addon.ui-skills") }
    }
    private static func bundledSkill(_ name: String) -> String? {
        guard let url = Bundle.main.url(forResource: "SKILL", withExtension: "md", subdirectory: "Addons/ponytail/skills/\(name)") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }
    /// A bundled UI skill with its markdown references, keyed by path inside the skill folder.
    private static func bundledUISkill(_ name: String) -> PhoneSkill? {
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("Addons/ui-skills/skills/\(name)"),
              let main = try? String(contentsOf: root.appendingPathComponent("SKILL.md"), encoding: .utf8) else { return nil }
        var files: [String: String] = [:]
        for case let item as URL in FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil) ?? .init()
        where item.pathExtension == "md" && item.lastPathComponent != "SKILL.md" {
            files[String(item.standardizedFileURL.path.dropFirst(root.standardizedFileURL.path.count + 1))] = try? String(contentsOf: item, encoding: .utf8)
        }
        return try? PhoneSkill(name: name, instructions: PhoneAddons.body(main), files: files)
    }
    /// Instructions to add for a cloud model, or nil when Ponytail is off.
    var addonInstructions: String? {
        guard ponytailOn, let text = Self.bundledSkill("ponytail") else { return nil }
        return PhoneAddons.ponytailInstructions(text)
    }
    /// Skills from switched-on add-ons, usable with /skill.
    var addonSkills: [PhoneSkill] {
        let ponytail = !ponytailOn ? [] : PhoneAddons.ponytailSkills.compactMap { name in
            Self.bundledSkill(name).flatMap { try? PhoneSkill(name: name, instructions: PhoneAddons.body($0)) }
        }
        return ponytail + (uiSkillsOn ? PhoneAddons.uiSkills.compactMap(Self.bundledUISkill) : [])
    }
    private func save(skills: [PhoneSkill], servers: [PhoneMCPServer], markDefaultsAdded: Bool = false) throws {
        guard loaded else { throw PhoneAgentError.invalidTool }
        guard skills.count <= 32, servers.count <= Self.mostServers else { throw PhoneAgentError.tooLarge }
        let added = defaultsAdded || markDefaultsAdded
        let data = try JSONEncoder().encode(Saved(skills: skills, servers: servers, defaultsAdded: added ? true : nil))
        guard data.count <= 2 * 1024 * 1024 else { throw PhoneAgentError.tooLarge }
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        self.skills = skills; self.servers = servers; defaultsAdded = added
    }
    func importSkill(_ url: URL) throws {
        let access = url.startAccessingSecurityScopedResource()
        defer { if access { url.stopAccessingSecurityScopedResource() } }
        let directory = (try url.resourceValues(forKeys: [.isDirectoryKey])).isDirectory == true
        let root = directory ? url : url.deletingLastPathComponent()
        let main = directory ? url.appendingPathComponent("SKILL.md") : url
        guard try main.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink != true,
              !directory || main.resolvingSymlinksInPath().path.hasPrefix(root.resolvingSymlinksInPath().path + "/") else { throw PhoneAgentError.invalidSkill }
        guard (try main.resourceValues(forKeys: [.fileSizeKey])).fileSize ?? Int.max <= 64 * 1024 else { throw PhoneAgentError.tooLarge }
        let instructions = try String(contentsOf: main, encoding: .utf8)
        let name = instructions.split(separator: "\n").first(where: { $0.hasPrefix("name:") })?
            .dropFirst(5).trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
            ?? root.lastPathComponent.lowercased()
        var files: [String: String] = [:]
        var skipped: [String] = []
        if directory, let iterator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey], options: [.skipsHiddenFiles]) {
            let canonical = root.resolvingSymlinksInPath().path + "/"
            for case let item as URL in iterator {
                let values = try item.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                guard values.isSymbolicLink != true, values.isRegularFile == true,
                      item.resolvingSymlinksInPath().path.hasPrefix(canonical), item != main else { continue }
                guard ["md", "txt", "json", "yaml", "yml"].contains(item.pathExtension.lowercased()) else {
                    skipped.append(String(item.path.dropFirst(root.path.count + 1))); continue
                }
                guard files.count < 64, values.fileSize ?? Int.max <= 64 * 1024 else { throw PhoneAgentError.tooLarge }
                let relative = String(item.path.dropFirst(root.path.count + 1))
                files[relative] = try String(contentsOf: item, encoding: .utf8)
            }
        }
        let skill = try PhoneSkill(name: name, instructions: instructions, files: files)
        guard !skills.contains(where: { $0.name == name }) else { throw PhoneAgentError.invalidSkill }
        let findings = PhoneSkillSafety.check(skill, skippedFiles: skipped)
        if let reason = Self.summary(PhoneSkillSafety.blocking(findings)) { throw PhoneAgentError.unsafeSkill(reason) }
        try save(skills: skills + [skill], servers: servers)
        notice = Self.summary(findings)
    }
    /// One line per finding, "file: reason".
    private static func summary(_ findings: [PhoneSkillSafety.Finding]) -> String? {
        findings.isEmpty ? nil : findings.map { "\($0.file): \($0.reason)" }.joined(separator: "\n")
    }
    func removeSkill(_ name: String) throws { try save(skills: skills.filter { $0.name != name }, servers: servers) }
    func updateSkill(_ name: String, instructions: String) throws {
        guard let index = skills.firstIndex(where: { $0.name == name }) else { throw PhoneAgentError.unknownSkill }
        var updated = skills
        updated[index] = try PhoneSkill(name: name, instructions: instructions, files: skills[index].files)
        if let reason = Self.summary(PhoneSkillSafety.blocking(PhoneSkillSafety.check(updated[index]))) { throw PhoneAgentError.unsafeSkill(reason) }
        try save(skills: updated, servers: servers)
    }
    @discardableResult
    func addServer(name: String, address: String, token: String) throws -> PhoneMCPServer {
        let (name, endpoint, key) = try Self.validated(name: name, address: address, token: token)
        let server = PhoneMCPServer(id: UUID(), name: name, endpoint: endpoint, enabled: true)
        if !key.isEmpty { try Keychain.save(key, for: server.credentialID) }
        do { try save(skills: skills, servers: servers + [server]) }
        catch { Keychain.remove(server.credentialID); throw error }
        return server
    }
    /// An empty token keeps the saved one. A new address drops credentials issued for the old one.
    func updateServer(_ id: UUID, name: String, address: String, token: String, enabled: Bool) throws {
        guard let index = servers.firstIndex(where: { $0.id == id }) else { throw PhoneMCPClient.Failure.address }
        let (name, endpoint, key) = try Self.validated(name: name, address: address, token: token)
        var updated = servers
        let moved = updated[index].endpoint != endpoint
        updated[index].name = name; updated[index].endpoint = endpoint; updated[index].enabled = enabled
        try save(skills: skills, servers: updated)
        let server = updated[index]
        if moved { try? remember(nil, for: id); Keychain.remove(server.credentialID); Keychain.remove(server.signInID); status[id] = nil }
        if !key.isEmpty { try Keychain.save(key, for: server.credentialID); status[id] = nil }
        forget(id)
    }
    func removeServer(_ server: PhoneMCPServer) throws {
        try save(skills: skills, servers: servers.filter { $0.id != server.id })
        Keychain.remove(server.credentialID); Keychain.remove(server.signInID)
        status[server.id] = nil; forget(server.id)
        decide(.no)
    }
    private static func validated(name: String, address: String, token: String) throws -> (String, URL, String) {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let endpoint = URL(string: address.trimmingCharacters(in: .whitespacesAndNewlines)), !name.isEmpty else { throw PhoneMCPClient.Failure.address }
        let key = token.trimmingCharacters(in: .whitespacesAndNewlines)
        try PhoneMCPClient.validate(endpoint: endpoint, token: key)
        return (String(name.prefix(100)), endpoint, key)
    }

    func signedIn(_ server: PhoneMCPServer) -> Bool { (try? Keychain.token(for: server.signInID)) != nil }
    /// Browser sign-in. `browser` opens the authorization page and returns the chibi://mcp-oauth callback.
    func signIn(_ server: PhoneMCPServer, browser: (URL) async throws -> URL) async throws {
        let grant = try await grant(for: server.endpoint, browser: browser)
        guard servers.contains(where: { $0.id == server.id && $0.endpoint == server.endpoint }) else { throw CancellationError() }
        try store(grant, for: server)
        forget(server.id)
        await test(server)
    }
    private func grant(for endpoint: URL, browser: (URL) async throws -> URL) async throws -> PhoneMCPOAuth.Grant {
        let back = try await PhoneSignInReturn.open()
        defer { back.close() }
        let request = try await PhoneMCPOAuth.begin(endpoint: endpoint, redirect: back.redirect)
        return try await PhoneMCPOAuth.finish(request, callback: try await browser(request.url))
    }
    func server(for connector: PhoneConnector) -> PhoneMCPServer? { servers.first { $0.endpoint == connector.endpoint } }
    /// Signs in to a Marketplace service, then adds it. Closing the sign-in page leaves nothing behind.
    func connect(_ connector: PhoneConnector, browser: (URL) async throws -> URL) async throws {
        if let existing = server(for: connector) {
            if connector.signsIn { try await signIn(existing, browser: browser) }
            try await check(existing)
            return
        }
        guard loaded, servers.count < Self.mostServers else { throw PhoneAgentError.tooManyServers }
        let server = PhoneMCPServer(id: UUID(), name: connector.name, endpoint: connector.endpoint, enabled: true)
        if connector.signsIn { try store(try await grant(for: connector.endpoint, browser: browser), for: server) }
        do {
            try await check(server)
            guard self.server(for: connector) == nil else { throw CancellationError() }
            try save(skills: skills, servers: servers + [server])
        } catch {
            status[server.id] = nil
            Keychain.remove(server.signInID)
            throw error
        }
    }
    /// What this server may do without asking, by tool name. Nil forgets it all.
    func remember(_ tool: String?, for id: UUID) throws {
        guard let index = servers.firstIndex(where: { $0.id == id }) else { return }
        var updated = servers
        updated[index].allowed = tool.map { Array(Set((updated[index].allowed ?? []) + [$0])).sorted() }
        try save(skills: skills, servers: updated)
    }
    private func forget(_ id: UUID) { connected[id] = nil; listed[id] = nil }
    /// Whether it is still there, unchanged where it matters for a call.
    private func present(_ server: PhoneMCPServer) -> Bool {
        servers.contains { $0.id == server.id && $0.endpoint == server.endpoint && $0.enabled }
    }
    /// Marketplace services say which tools only look things up, and those run right away. Nexus and Mochii
    /// keep their own fixed list, and an address the person typed in always asks.
    private func runs(_ tool: PhoneMCPTool, on server: PhoneMCPServer) -> Bool {
        if PocketChibiToolPolicy.allows(endpoint: server.endpoint, tool: tool.name) { return true }
        guard server.connector != nil else { return false }
        return tool.isLookup || (canRemember(tool, on: server) && servers.first { $0.id == server.id }?.allowed?.contains(tool.name) == true)
    }
    private func canRemember(_ tool: PhoneMCPTool, on server: PhoneMCPServer) -> Bool {
        server.connector.map { !$0.handlesMoney && !tool.isDestructive } ?? false
    }
    func signOut(_ server: PhoneMCPServer) {
        Keychain.remove(server.signInID)
        status[server.id] = nil; forget(server.id)
    }
    func test(_ server: PhoneMCPServer) async {
        do { try await check(server) } catch PhoneMCPClient.Failure.authentication {
            status[server.id] = Self.signInRequired
        } catch { status[server.id] = error.localizedDescription }
    }
    private func check(_ server: PhoneMCPServer) async throws {
        let count = try await authorized(server) { try await PhoneMCPClient(endpoint: server.endpoint, token: $0).tools().count }
        status[server.id] = count == 1 ? "Connected, 1 tool" : "Connected, \(count) tools"
    }
    /// Added, and nothing has gone wrong with it since Atomic opened.
    func isConnected(_ server: PhoneMCPServer) -> Bool { status[server.id].map { $0.hasPrefix("Connected,") } ?? true }
    static let signInRequired = "Sign in again"
    private static let declined = "The person said no. Nothing was changed."
    /// Runs `operation` with the browser sign-in token (renewed quietly when it
    /// expires or the server refuses it), else the pasted token. A sign-in the
    /// server will not renew is removed, so the server shows "Sign-in required"
    /// once instead of failing the same way every turn.
    private func authorized<T>(_ server: PhoneMCPServer, _ operation: (String?) async throws -> T) async throws -> T {
        let grant = (try Keychain.token(for: server.signInID)).flatMap { try? JSONDecoder().decode(PhoneMCPOAuth.Grant.self, from: Data($0.utf8)) }
        let pasted = grant == nil ? try Keychain.token(for: server.credentialID) : nil
        if grant == nil, pasted == nil, usesChibitekSignIn(server) {
            return try await PhoneMCPSignIn.withChibitek(token: { await StikiAccount.shared.hostedToken(refresh: $0) }, operation: operation)
        }
        return try await PhoneMCPSignIn.withToken(
            grant: grant, pastedToken: pasted,
            refresh: { try await PhoneMCPOAuth.refresh($0) },
            save: { fresh in
                if let fresh { try Keychain.save(String(decoding: try JSONEncoder().encode(fresh), as: UTF8.self), for: server.signInID) }
                else { _ = Keychain.remove(server.signInID) }
            },
            operation: operation)
    }
    private func store(_ grant: PhoneMCPOAuth.Grant, for server: PhoneMCPServer) throws {
        try Keychain.save(String(decoding: try JSONEncoder().encode(grant), as: UTF8.self), for: server.signInID)
    }
    func decide(_ decision: PhoneToolDecision, requestID: UUID? = nil) {
        if let requestID, approval?.id != requestID { return }
        let result = approvalResult
        if approval?.fromPocketChibi == true { pocketChibiApproval.close() }
        approvalResult = nil; approval = nil
        result?.resume(returning: decision)
    }
    /// The same OK for a question from Pocket Chibi, or nil when nobody answers. iOS gives Atomic
    /// about half a minute in the background, so the wait is short unless it is on screen.
    private func approveForPocketChibi(_ request: PhoneToolApproval) async -> PhoneToolDecision? {
        guard approval == nil else { return nil }
        var expired = false
        let patience = Task { @MainActor in
            try await Task.sleep(for: .seconds(20))
            if UIApplication.shared.applicationState != .background { try await Task.sleep(for: .seconds(40)) }
            guard approval?.id == request.id else { return }
            expired = true
            decide(.no, requestID: request.id)
        }
        defer { patience.cancel() }
        let decision = await approve(request) { pocketChibiApproval.ask(request, for: self) }
        return expired ? nil : decision
    }
    private func approve(_ request: PhoneToolApproval, shown: () -> Void = {}) async -> PhoneToolDecision {
        guard approval == nil else { return .no }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                guard !Task.isCancelled else { continuation.resume(returning: .no); return }
                approvalResult = continuation; approval = request
                shown()
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                if self?.approval?.id == request.id { self?.decide(.no) }
            }
        }
    }
    func run(question: String, promptLimit: Int, instructions: String? = nil, policy: PhoneToolPolicy = .askOnScreen, local: [PhoneLocalTool] = [], web: Bool = false, stillAuthorized: () -> Bool, model: (String) async throws -> String,
             needsOK: @MainActor () -> Void = {}, working: @escaping @MainActor (String?) -> Void = { _ in }) async throws -> String {
        load()
        guard loaded else { throw PhoneAgentError.invalidTool }
        let savedSkills = skills + addonSkills.filter { addon in !skills.contains { $0.name == addon.name } }
        var tools: [PhoneAgentTool] = []
        var remote: [String: (PhoneMCPServer, PhoneMCPClient, PhoneMCPTool)] = [:]
        // Skills are local reads. Remote calls ask the person, except the fixed read-only list.
        let schema: PhoneToolJSON = .object(["type": .string("object"), "properties": .object([
            "name": .object(["type": .string("string")]), "file": .object(["type": .string("string")])
        ]), "required": .array([.string("name")])])
        if !savedSkills.isEmpty { tools.append(.init(id: "skill_read", description: "Read a saved skill by name; optionally read one of its relative text files.", schema: schema)) }
        let listing = PhoneAgent.skillListing(question, skills: savedSkills) != nil
        var local = local
        /// What the model should know about services it cannot reach right now.
        var unavailable: [String] = []
        // Said to Pocket Chibi, "okay" can be the yes to a change.
        if !listing && (policy == .pocketChibi || !PhoneAgent.isSmallTalk(question)) {
            local += calendar.tools(for: policy) + [weather.tool(for: policy)] + PhoneTimerCenter.shared.tools(for: policy)
            // Never for a model on this iPhone, whose chats stay here.
            if web, webSearchOn { local += PhoneLocalTool.web(PhoneWebSearch(question: question)) }
            let wanted = servers.filter(\.enabled)
            // Together, so one slow service does not hold up the others.
            let tasks = Dictionary(uniqueKeysWithValues: wanted.filter(ready).map { ($0.id, connection(to: $0)) })
            let deadline = ContinuousClock.now + Self.patience
            for server in wanted {
                try Task.checkCancellation()
                guard let task = tasks[server.id] else {
                    status[server.id] = Self.signInRequired
                    unavailable.append("\(server.name) needs the person to sign in with Chibitek in Atomic, Settings.")
                    continue
                }
                do {
                    guard let ready = try await Self.value(of: task, by: deadline) else {
                        unavailable.append("\(server.name) is still connecting. The person can ask again in a moment.")
                        continue
                    }
                    let client = ready.client
                    try Task.checkCancellation()
                    for tool in ready.tools {
                        let id = "mcp_\(remote.count)"
                        tools.append(.init(id: id, description: "\(server.name): \(tool.name). \(tool.description ?? "")", schema: policy == .pocketChibi ? PocketChibiToolPolicy.schema(tool.inputSchema, endpoint: server.endpoint, tool: tool.name) : tool.inputSchema))
                        remote[id] = (server, client, tool)
                    }
                } catch is CancellationError { throw CancellationError() }
                catch PhoneMCPClient.Failure.authentication {
                    status[server.id] = Self.signInRequired
                    unavailable.append("\(server.name) needs the person to sign in again in Atomic, Settings, Skills & tools.")
                } catch { unavailable.append("\(server.name) can't be reached right now.") }
            }
            for connector in PhoneConnector.named(in: question) where server(for: connector) == nil {
                unavailable.append("\(connector.name) isn't connected yet. The person can connect it in Atomic, Settings, Skills & tools, Add a service.")
            }
        }
        // Half the prompt describes tools; the rest holds instructions, the question and results.
        let offered = tools
        tools = try PhoneAgent.selectTools(offered, question: question, catalogLimit: promptLimit / 2, always: Set(remote.filter { policy.always($0.value.0, tool: $0.value.2.name) }.keys))
        tools += local.map(\.tool)
        let keptIDs = Set(tools.map(\.id))
        remote = remote.filter { keptIDs.contains($0.key) }
        if policy == .pocketChibi {
            trace("tools=\(tools.count) of \(offered.count + local.count) mochii changes=\(remote.values.count { PocketChibiToolPolicy.changes(endpoint: $0.0.endpoint, tool: $0.2.name) }) unreachable=\(unavailable.count) signed out=\(servers.count { $0.enabled && !ready($0) })")
        }
        let notes = unavailable.isEmpty ? nil : "Mention this only if the task needs it: " + unavailable.joined(separator: " ")
        let instructions = [instructions, notes].compactMap { $0 }.joined(separator: "\n")
        var changed: [(tool: String, arguments: [String: PhoneToolJSON])] = []
        return try await PhoneAgent.run(question: question, skills: savedSkills, tools: tools, promptLimit: promptLimit, instructions: instructions.isEmpty ? nil : instructions, model: model, execute: { call in
            guard stillAuthorized(), !Task.isCancelled else { throw CancellationError() }
            if call.tool == "skill_read" {
                guard let name = call.arguments["name"]?.stringValue, let skill = savedSkills.first(where: { $0.name == name }) else { throw PhoneAgentError.unknownSkill }
                if let file = call.arguments["file"]?.stringValue {
                    guard let text = skill.files[file] else { throw PhoneAgentError.invalidSkill }
                    return text
                }
                return skill.instructions + "\nReference files: " + skill.files.keys.sorted().joined(separator: ", ")
            }
            if policy == .pocketChibi { trace("used \(remote[call.tool]?.2.name ?? call.tool)") }
            if let own = local.first(where: { $0.tool.id == call.tool }) { return await own.run(call.arguments) }
            guard let (server, client, found) = remote[call.tool], self.present(server) else { throw PhoneAgentError.invalidTool }
            let tool = found.name
            if !self.runs(found, on: server) {
                let request = PhoneToolApproval(server: server.name, tool: tool, arguments: call.arguments, fromPocketChibi: policy == .pocketChibi, canRemember: self.canRemember(found, on: server))
                switch policy {
                case .askOnScreen:
                    let decision = await self.approve(request)
                    guard decision != .no else { return Self.declined }
                    if decision == .always { try? self.remember(tool, for: server.id) }
                case .pocketChibi where !PocketChibiToolPolicy.allowsChange(endpoint: server.endpoint, tool: tool, arguments: call.arguments):
                    needsOK()
                    guard let decision = await self.approveForPocketChibi(request) else { return PocketChibiToolPolicy.unanswered }
                    guard decision != .no else { return Self.declined }
                    if decision == .always { try? self.remember(tool, for: server.id) }
                case .pocketChibi:
                    guard !changed.contains(where: { $0.tool == tool && $0.arguments == call.arguments }) else { return PocketChibiToolPolicy.repeated }
                    changed.append((tool, call.arguments))
                }
            }
            guard stillAuthorized(), !Task.isCancelled, self.present(server) else { throw CancellationError() }
            do {
                do { return try await client.call(tool, arguments: call.arguments) }
                catch PhoneMCPClient.Failure.authentication {
                    // The token expired mid-chat: renew it and run the call once more.
                    self.connected[server.id] = nil
                    return try await self.authorized(server) { try await PhoneMCPClient(endpoint: server.endpoint, token: $0).call(tool, arguments: call.arguments) }
                }
            } catch PhoneMCPClient.Failure.authentication { throw PhoneMCPClient.Failure.authentication }
            catch where !(error is CancellationError) && !Task.isCancelled && policy == .pocketChibi && PocketChibiToolPolicy.changes(endpoint: server.endpoint, tool: tool) {
                return PocketChibiToolPolicy.unclear
            }
        }, working: { call in
            guard let call else { working(nil); return }
            let own = local.first { $0.tool.id == call.tool }?.progress
            working(remote[call.tool].map { String(localized: "Checking \($0.0.name)") } ?? own ?? String(localized: "Working on it"))
        })
    }
    /// Opens the connections a question from Pocket Chibi will need while the person is still talking.
    func prepareForPocketChibi() {
        for server in servers where ready(server) { _ = connection(to: server) }
    }
    /// Connections do not survive iOS suspending the app.
    func forgetConnections() { connected = [:] }
    /// The kept connection, or the one being made. Questions share it, so none of them cancels it.
    private func connection(to server: PhoneMCPServer) -> Task<Connected, Error> {
        let account = usesChibitekSignIn(server) ? StikiAccount.shared.hostedAccount?.scope : nil
        if let kept = connected[server.id], .now - kept.at < Self.connectionAge, kept.account == account { return Task { kept } }
        if let already = connecting[server.id] { return already }
        if let known = listed[server.id], .now - known.at < Self.listAge, known.account == account {
            let refresh = .now - known.at > Self.connectionAge
            return Task {
                // Nothing is sent here: the client connects when a tool is used.
                let client = try await authorized(server) { try PhoneMCPClient(endpoint: server.endpoint, token: $0) }
                if refresh { _ = open(server, account: account) }
                let made = Connected(client: client, tools: known.tools, at: .now, account: account)
                if !refresh, present(server) { connected[server.id] = made }
                return made
            }
        }
        return open(server, account: account)
    }
    private func open(_ server: PhoneMCPServer, account: String?) -> Task<Connected, Error> {
        if let already = connecting[server.id] { return already }
        let task = Task {
            defer { connecting[server.id] = nil }
            let (client, tools): (PhoneMCPClient, [PhoneMCPTool])
            do {
                (client, tools) = try await authorized(server) { token in
                    let client = try PhoneMCPClient(endpoint: server.endpoint, token: token)
                    return (client, try await client.tools())
                }
            } catch {
                trace("could not connect \(server.name): \(error.localizedDescription)")
                throw error
            }
            let made = Connected(client: client, tools: tools, at: .now, account: account)
            if present(server) {
                connected[server.id] = made
                listed[server.id] = Listed(tools: tools, at: .now, account: account)
            }
            trace("connected \(server.name) tools=\(tools.count)")
            return made
        }
        connecting[server.id] = task
        return task
    }
    /// The connection, or nil when it is not ready in time. It goes on connecting for the next question.
    private static func value(of task: Task<Connected, Error>, by deadline: ContinuousClock.Instant) async throws -> Connected? {
        let (results, continuation) = AsyncThrowingStream<Connected?, Error>.makeStream()
        let waiting = Task { do { continuation.yield(try await task.value); continuation.finish() } catch { continuation.finish(throwing: error) } }
        let timer = Task { try await Task.sleep(until: deadline, clock: .continuous); continuation.yield(nil); continuation.finish() }
        defer { waiting.cancel(); timer.cancel() }
        for try await result in results { return result }
        throw CancellationError()
    }
}
