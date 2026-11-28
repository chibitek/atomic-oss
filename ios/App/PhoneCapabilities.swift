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
    var credentialID: String { "phone-mcp-\(id.uuidString)" }
    var signInID: String { "phone-mcp-oauth-\(id.uuidString)" }
}
struct PhoneToolApproval: Identifiable {
    let id = UUID()
    let server: String
    let tool: String
    let arguments: String
}

@MainActor @Observable
final class PhoneCapabilities {
    private(set) var skills: [PhoneSkill] = []
    private(set) var servers: [PhoneMCPServer] = []
    private(set) var error: String?
    /// Last connection result per server, shown in Settings ("Sign-in required", "3 tools").
    private(set) var status: [UUID: String] = [:]
    /// Servers whose "sign in again" notice this chat session already showed.
    /// One notice per sign-in, not one per turn.
    private var signInNoticeShown: Set<UUID> = []
    private(set) var approval: PhoneToolApproval?
    private var approvalResult: CheckedContinuation<Bool, Never>?
    private var loaded = false
    private struct Saved: Codable { var skills: [PhoneSkill]; var servers: [PhoneMCPServer]; var defaultsAdded: Bool? }
    /// Nexus and Mochii come with the app. Added once; removing one sticks.
    static let builtInServers: [(name: String, endpoint: URL)] = [
        ("Nexus", URL(string: "https://api.nexus.example.invalid/mcp")!),
        ("Mochii", URL(string: "https://mochii-mcp.example.invalid/api/mcp")!),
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
                guard saved.skills.count <= 32, saved.servers.count <= 16,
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
        guard servers.count + added.count <= 16 else { return }
        // Not saved means not added: the next launch tries again.
        try? save(skills: skills, servers: servers + added, markDefaultsAdded: true)
    }
    /// A built-in server joins chats once it has a sign-in or a key.
    func ready(_ server: PhoneMCPServer) -> Bool {
        guard server.enabled else { return false }
        return server.builtIn != true || signedIn(server) || (try? Keychain.token(for: server.credentialID)) != nil
    }
    var hasCapabilities: Bool { !skills.isEmpty || servers.contains(where: ready) }

    /// Ponytail ships inside the app, off until switched on. Its instructions go only
    /// to cloud models; Apple Intelligence and downloaded models are too small, as on the Mac.
    var ponytailOn = UserDefaults.standard.bool(forKey: "addon.ponytail") {
        didSet { UserDefaults.standard.set(ponytailOn, forKey: "addon.ponytail") }
    }
    private static func bundledSkill(_ name: String) -> String? {
        guard let url = Bundle.main.url(forResource: "SKILL", withExtension: "md", subdirectory: "Addons/ponytail/skills/\(name)") else { return nil }
        return try? String(contentsOf: url, encoding: .utf8)
    }
    /// Instructions to add for a cloud model, or nil when Ponytail is off.
    var addonInstructions: String? {
        guard ponytailOn, let text = Self.bundledSkill("ponytail") else { return nil }
        return PhoneAddons.ponytailInstructions(text)
    }
    /// Ponytail's review, audit and help skills, usable with /skill while it is on.
    var addonSkills: [PhoneSkill] {
        guard ponytailOn else { return [] }
        return PhoneAddons.ponytailSkills.compactMap { name in
            Self.bundledSkill(name).flatMap { try? PhoneSkill(name: name, instructions: PhoneAddons.body($0)) }
        }
    }
    private func save(skills: [PhoneSkill], servers: [PhoneMCPServer], markDefaultsAdded: Bool = false) throws {
        guard loaded else { throw PhoneAgentError.invalidTool }
        guard skills.count <= 32, servers.count <= 16 else { throw PhoneAgentError.tooLarge }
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
        if directory, let iterator = FileManager.default.enumerator(at: root, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey], options: [.skipsHiddenFiles]) {
            let canonical = root.resolvingSymlinksInPath().path + "/"
            for case let item as URL in iterator {
                let values = try item.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
                guard values.isSymbolicLink != true, values.isRegularFile == true,
                      item.resolvingSymlinksInPath().path.hasPrefix(canonical), item != main,
                      ["md", "txt", "json", "yaml", "yml"].contains(item.pathExtension.lowercased()) else { continue }
                guard files.count < 64, values.fileSize ?? Int.max <= 64 * 1024 else { throw PhoneAgentError.tooLarge }
                let relative = String(item.path.dropFirst(root.path.count + 1))
                files[relative] = try String(contentsOf: item, encoding: .utf8)
            }
        }
        let skill = try PhoneSkill(name: name, instructions: instructions, files: files)
        guard !skills.contains(where: { $0.name == name }) else { throw PhoneAgentError.invalidSkill }
        try save(skills: skills + [skill], servers: servers)
    }
    func removeSkill(_ name: String) throws { try save(skills: skills.filter { $0.name != name }, servers: servers) }
    func updateSkill(_ name: String, instructions: String) throws {
        guard let index = skills.firstIndex(where: { $0.name == name }) else { throw PhoneAgentError.unknownSkill }
        var updated = skills
        updated[index] = try PhoneSkill(name: name, instructions: instructions, files: skills[index].files)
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
        if moved { Keychain.remove(server.credentialID); Keychain.remove(server.signInID); status[id] = nil }
        if !key.isEmpty { try Keychain.save(key, for: server.credentialID); status[id] = nil; signInNoticeShown.remove(id) }
    }
    func removeServer(_ server: PhoneMCPServer) throws {
        try save(skills: skills, servers: servers.filter { $0.id != server.id })
        Keychain.remove(server.credentialID); Keychain.remove(server.signInID)
        status[server.id] = nil
        decide(false)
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
        let request = try await PhoneMCPOAuth.begin(endpoint: server.endpoint)
        let grant = try await PhoneMCPOAuth.finish(request, callback: try await browser(request.url))
        guard servers.contains(where: { $0.id == server.id && $0.endpoint == server.endpoint }) else { throw CancellationError() }
        try store(grant, for: server)
        signInNoticeShown.remove(server.id)
        await test(server)
    }
    func signOut(_ server: PhoneMCPServer) {
        Keychain.remove(server.signInID)
        status[server.id] = nil
    }
    func test(_ server: PhoneMCPServer) async {
        do {
            let count = try await authorized(server) { try await PhoneMCPClient(endpoint: server.endpoint, token: $0).tools().count }
            status[server.id] = count == 1 ? "Connected, 1 tool" : "Connected, \(count) tools"
        } catch PhoneMCPClient.Failure.authentication {
            status[server.id] = Self.signInRequired
        } catch { status[server.id] = error.localizedDescription }
    }
    static let signInRequired = "Sign in again"
    /// Runs `operation` with the browser sign-in token (renewed quietly when it
    /// expires or the server refuses it), else the pasted token. A sign-in the
    /// server will not renew is removed, so the server shows "Sign-in required"
    /// once instead of failing the same way every turn.
    private func authorized<T>(_ server: PhoneMCPServer, _ operation: (String?) async throws -> T) async throws -> T {
        let grant = (try Keychain.token(for: server.signInID)).flatMap { try? JSONDecoder().decode(PhoneMCPOAuth.Grant.self, from: Data($0.utf8)) }
        let pasted = grant == nil ? try Keychain.token(for: server.credentialID) : nil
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
    func decide(_ allow: Bool, requestID: UUID? = nil) {
        if let requestID, approval?.id != requestID { return }
        let result = approvalResult
        approvalResult = nil; approval = nil
        result?.resume(returning: allow)
    }
    private func approve(server: PhoneMCPServer, tool: String, arguments: String) async -> Bool {
        guard approval == nil else { return false }
        let request = PhoneToolApproval(server: server.name, tool: tool, arguments: arguments)
        return await withTaskCancellationHandler {
            await withCheckedContinuation { continuation in
                guard !Task.isCancelled else { continuation.resume(returning: false); return }
                approvalResult = continuation; approval = request
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                if self?.approval?.id == request.id { self?.decide(false) }
            }
        }
    }
    func run(question: String, promptLimit: Int, instructions: String? = nil, stillAuthorized: () -> Bool, model: (String) async throws -> String,
             event: @escaping (String) async -> Void) async throws -> String {
        load()
        guard loaded else { throw PhoneAgentError.invalidTool }
        let savedSkills = skills + addonSkills.filter { addon in !skills.contains { $0.name == addon.name } }
        var tools: [PhoneAgentTool] = []
        var remote: [String: (PhoneMCPServer, PhoneMCPClient, String)] = [:]
        // Skills are local reads; remote MCP execution always requests approval.
        let schema: PhoneToolJSON = .object(["type": .string("object"), "properties": .object([
            "name": .object(["type": .string("string")]), "file": .object(["type": .string("string")])
        ]), "required": .array([.string("name")])])
        if !savedSkills.isEmpty { tools.append(.init(id: "skill_read", description: "Read a saved skill by name; optionally read one of its relative text files.", schema: schema)) }
        let listing = PhoneAgent.skillListing(question, skills: savedSkills) != nil
        if !listing {
            for server in servers where server.enabled {
                try Task.checkCancellation()
                guard ready(server) else { status[server.id] = Self.signInRequired; continue }
                do {
                    let (client, listed) = try await authorized(server) { token in
                        let client = try PhoneMCPClient(endpoint: server.endpoint, token: token)
                        return (client, try await client.tools())
                    }
                    for tool in listed {
                        let id = "mcp_\(remote.count)"
                        tools.append(.init(id: id, description: "\(server.name): \(tool.name). \(tool.description ?? "")", schema: tool.inputSchema))
                        remote[id] = (server, client, tool.name)
                    }
                } catch is CancellationError { throw CancellationError() }
                catch PhoneMCPClient.Failure.authentication {
                    status[server.id] = Self.signInRequired
                    if signInNoticeShown.insert(server.id).inserted {
                        await event("\(server.name): sign in again. Open Settings, Skills & tools, and tap the server to sign in.")
                    }
                } catch { await event("\(server.name): \(error.localizedDescription)") }
            }
        }
        // Half the prompt describes tools; the rest holds instructions, the question and results.
        let offered = tools
        tools = try PhoneAgent.selectTools(offered, question: question, catalogLimit: promptLimit / 2)
        let keptIDs = Set(tools.map(\.id))
        remote = remote.filter { keptIDs.contains($0.key) }
        for server in servers where server.enabled {
            let total = offered.filter { $0.description.hasPrefix("\(server.name): ") }.count
            let kept = tools.filter { $0.description.hasPrefix("\(server.name): ") }.count
            if kept < total { await event("\(server.name): using \(kept) of \(total) tools that fit this model. Name what you need to reach the others.") }
        }
        return try await PhoneAgent.run(question: question, skills: savedSkills, tools: tools, promptLimit: promptLimit, instructions: instructions, model: model, execute: { call in
            guard stillAuthorized(), !Task.isCancelled else { throw CancellationError() }
            if call.tool == "skill_read" {
                guard let name = call.arguments["name"]?.stringValue, let skill = savedSkills.first(where: { $0.name == name }) else { throw PhoneAgentError.unknownSkill }
                if let file = call.arguments["file"]?.stringValue {
                    guard let text = skill.files[file] else { throw PhoneAgentError.invalidSkill }
                    return text
                }
                return skill.instructions + "\nReference files: " + skill.files.keys.sorted().joined(separator: ", ")
            }
            guard let (server, client, tool) = remote[call.tool], self.servers.contains(server) else { throw PhoneAgentError.invalidTool }
            let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            let arguments = String(decoding: try encoder.encode(call.arguments), as: UTF8.self)
            guard await self.approve(server: server, tool: tool, arguments: arguments) else { return "Tool call denied. No action was taken." }
            guard stillAuthorized(), !Task.isCancelled, self.servers.contains(server) else { throw CancellationError() }
            do { return try await client.call(tool, arguments: call.arguments) }
            catch PhoneMCPClient.Failure.authentication {
                // The token expired mid-chat: renew it and run the call once more.
                return try await self.authorized(server) { try await PhoneMCPClient(endpoint: server.endpoint, token: $0).call(tool, arguments: call.arguments) }
            }
        }, event: event)
    }
}
