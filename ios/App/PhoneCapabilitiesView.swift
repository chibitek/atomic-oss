import AuthenticationServices
import SwiftUI
import UniformTypeIdentifiers
import CompanionCore

struct PhoneCapabilitiesView: View {
    @Environment(Session.self) private var session
    @Environment(\.webAuthenticationSession) private var browser
    @State private var importing = false
    @State private var serverName = ""
    @State private var address = ""
    @State private var token = ""
    @State private var error: String?
    @State private var showingServer = false

    private func addonLabel(_ addon: PhoneAddon, note: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(addon.name)
            Text(addon.description).font(.caption).foregroundStyle(.secondary)
            Text("\(note) · \(addon.version) · \(addon.license)").font(.caption2).foregroundStyle(.tertiary)
        }
    }

    var body: some View {
        Form {
            if let message = error ?? session.phoneCapabilities.error {
                Section { Text(message).foregroundStyle(.red) }
            }
            Section {
                ForEach(session.phoneCapabilities.servers) { server in
                    NavigationLink { PhoneServerDetailView(server: server) } label: {
                        HStack(spacing: 12) {
                            PhoneConnectorIcon(connector: server.connector)
                            VStack(alignment: .leading) {
                                Text(verbatim: server.name)
                                Text([server.connector == nil ? server.endpoint.host : nil, server.enabled ? session.phoneCapabilities.status[server.id] : String(localized: "Off")]
                                    .compactMap { $0 }.joined(separator: " · "))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                    .swipeActions { Button("Remove", role: .destructive) { perform { try session.phoneCapabilities.removeServer(server) } } }
                }
                NavigationLink { PhoneConnectorsView() } label: { Label("Add a service", systemImage: "plus") }
                    .accessibilityIdentifier("phone-add-service")
                Button("Add by address") { showingServer = true }
                    .accessibilityIdentifier("phone-add-mcp")
            } header: { Text("Services") } footer: {
                Text("Chibi uses these here and on Pocket Chibi. It looks things up on its own and asks you before a change, except for Mochii tasks you ask Pocket Chibi to change. Services you add by address always ask. Nexus and Mochii use your Chibitek sign-in.")
            }
            Section {
                ForEach(PhoneAddons.catalog) { addon in
                    if addon.id == "ponytail" {
                        Toggle(isOn: Binding(get: { session.phoneCapabilities.ponytailOn }, set: { session.phoneCapabilities.ponytailOn = $0 })) {
                            addonLabel(addon, note: "Cloud models. Adds /skill \(PhoneAddons.ponytailSkills.joined(separator: ", "))")
                        }
                        .accessibilityIdentifier("phone-addon-\(addon.id)")
                    } else if addon.id == "ui-skills" {
                        Toggle(isOn: Binding(get: { session.phoneCapabilities.uiSkillsOn }, set: { session.phoneCapabilities.uiSkillsOn = $0 })) {
                            addonLabel(addon, note: "\(PhoneAddons.uiSkills.count) skills, best with cloud models. Adds /skill \(PhoneAddons.uiSkills.joined(separator: ", "))")
                        }
                        .accessibilityIdentifier("phone-addon-\(addon.id)")
                    } else {
                        addonLabel(addon, note: "Runs on your Mac")
                    }
                }
            } header: { Text("Add-ons") } footer: {
                Text("The same add-ons as Atomic on your Mac. Ponytail and the UI design skills run here as instructions and don't count toward your 32 saved skills; the others need your Mac's shell or browser.")
            }
            PhoneCalendarSection(calendar: session.phoneCapabilities.calendar)
            PhoneWeatherSection(weather: session.phoneCapabilities.weather)
            PhoneTimerSection(access: .shared)
            Section {
                Toggle("Search the web", isOn: Binding(get: { session.phoneCapabilities.webSearchOn }, set: { session.phoneCapabilities.webSearchOn = $0 }))
                    .accessibilityIdentifier("phone-web-search")
            } header: { Text("Web") } footer: {
                Text("Chibi can look up news, scores and pages from this iPhone, with no computer. The search words go to Exa, a search service. Models that run on this iPhone don't use it.")
            }
            Section("Skills on this iPhone") {
                ForEach(session.phoneCapabilities.skills) { skill in
                    NavigationLink(skill.name) { PhoneSkillDetailView(skill: skill) }
                    .swipeActions { Button("Remove", role: .destructive) { perform { try session.phoneCapabilities.removeSkill(skill.name) } } }
                }
                Button("Import skill") { importing = true }
                    .accessibilityIdentifier("phone-import-skill")
                if let notice = session.phoneCapabilities.notice {
                    Text(notice).font(.footnote).foregroundStyle(.orange)
                }
                Text("Choose a SKILL.md file or a skill folder. Each skill is checked for hidden instructions and risky commands before it is saved. Instructions and text references are saved here. Desktop scripts cannot run on iPhone.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            Section {
                Text("Use /skills to list saved skills, or /skill followed by its name and your request. MCP needs an internet connection. Skills can be used offline with a downloaded model.")
            }
        }
        .navigationTitle("Skills & tools")
        .task { session.phoneCapabilities.load() }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.folder, .plainText, UTType(filenameExtension: "md") ?? .text]) { result in
            perform { try session.phoneCapabilities.importSkill(result.get()) }
        }
        .sheet(isPresented: $showingServer, onDismiss: { token = "" }) {
            NavigationStack {
                Form {
                    TextField("Service name", text: $serverName)
                    TextField("HTTPS MCP address", text: $address).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("Access token (optional)", text: $token).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Text("Leave the token empty for servers that use browser sign-in: you will be asked to sign in after saving. Tokens stay in this iPhone's Keychain and are sent only to this server. Redirects are refused.").font(.footnote)
                    if let error { Text(error).foregroundStyle(.red) }
                }
                .navigationTitle("Add MCP server")
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { showingServer = false; token = "" } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save") {
                            perform {
                                let server = try session.phoneCapabilities.addServer(name: serverName, address: address, token: token)
                                token = ""; serverName = ""; address = ""; showingServer = false
                                Task { await connect(server) }
                            }
                        }.disabled(serverName.isEmpty || address.isEmpty)
                    }
                }
            }
        }
    }
    private func perform(_ action: () throws -> Void) {
        do { try action(); error = nil } catch { self.error = error.localizedDescription }
    }
    /// After adding a server: check it, and open browser sign-in straight away when it asks for one.
    private func connect(_ server: PhoneMCPServer) async {
        let capabilities = session.phoneCapabilities
        await capabilities.test(server)
        guard capabilities.status[server.id] == PhoneCapabilities.signInRequired else { return }
        do { try await capabilities.signIn(server, browser: browser.signIn) }
        catch { if !error.isCancellation { self.error = error.localizedDescription } }
    }
}

extension WebAuthenticationSession {
    func signIn(_ url: URL) async throws -> URL {
        try await authenticate(using: url, callbackURLScheme: PhoneMCPOAuth.redirect.scheme!)
    }
}
extension Error {
    var isCancellation: Bool {
        self is CancellationError || (self as? ASWebAuthenticationSessionError)?.code == .canceledLogin
    }
}

struct PhoneSkillDetailView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    let skill: PhoneSkill
    @State private var instructions = ""
    @State private var error: String?
    var body: some View {
        Form {
            if let error { Section { Text(error).foregroundStyle(.red) } }
            Section("Instructions") {
                TextEditor(text: $instructions).font(.system(.body, design: .monospaced)).frame(minHeight: 320)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
            }
            if !skill.files.isEmpty {
                Section("Reference files") { ForEach(skill.files.keys.sorted(), id: \.self) { Text($0) } }
            }
            Section {
                Button("Remove skill", role: .destructive) {
                    do { try session.phoneCapabilities.removeSkill(skill.name); dismiss() }
                    catch { self.error = error.localizedDescription }
                }
            }
        }
        .navigationTitle(skill.name)
        .onAppear { instructions = skill.instructions }
        .toolbar {
            Button("Save") {
                do { try session.phoneCapabilities.updateSkill(skill.name, instructions: instructions); dismiss() }
                catch { self.error = error.localizedDescription }
            }.disabled(instructions == skill.instructions || instructions.isEmpty)
        }
    }
}

struct PhoneServerDetailView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var browser
    let server: PhoneMCPServer
    @State private var name = ""
    @State private var address = ""
    @State private var token = ""
    @State private var enabled = true
    @State private var busy = false
    @State private var signedIn = false
    @State private var error: String?
    private var current: PhoneMCPServer { session.phoneCapabilities.servers.first { $0.id == server.id } ?? server }
    private var edited: Bool { name != current.name || address != current.endpoint.absoluteString || enabled != current.enabled || !token.isEmpty }
    var body: some View {
        Form {
            if let error { Section { Text(error).foregroundStyle(.red) } }
            Section {
                if current.connector == nil {
                    TextField("Service name", text: $name, axis: .vertical)
                    TextField("HTTPS MCP address", text: $address).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                Toggle("Use in chats", isOn: $enabled)
            } footer: { if let connector = current.connector { Text(verbatim: connector.about) } }
            Section {
                if let status = session.phoneCapabilities.status[server.id] { LabeledContent("Status", value: status) }
                if session.phoneCapabilities.usesChibitekSignIn(current) {
                    Text("Uses your Chibitek sign-in")
                } else if current.connector?.signsIn == false {
                    Text("No sign-in needed")
                } else if signedIn {
                    Button("Sign out", role: .destructive) { session.phoneCapabilities.signOut(current); signedIn = false }
                } else {
                    Button("Sign in with browser") { run { try await session.phoneCapabilities.signIn(current, browser: browser.signIn) } }
                        .accessibilityIdentifier("phone-mcp-sign-in")
                }
                Button("Test connection") { run { await session.phoneCapabilities.test(current) } }
            } header: { Text("Sign-in") } footer: {
                if current.connector == nil { Text("Browser sign-in works with servers that support MCP authorization. Otherwise paste an access token below.") }
            }
            if current.connector == nil {
                Section("Access token") {
                    SecureField("Replace access token", text: $token).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
            }
            if let allowed = current.allowed, !allowed.isEmpty {
                Section("Always allowed") {
                    ForEach(allowed, id: \.self) { Text(verbatim: PhoneToolApprovalView.plain($0)) }
                    Button("Ask me again") {
                        do { try session.phoneCapabilities.remember(nil, for: server.id) } catch { self.error = error.localizedDescription }
                    }
                }
            }
            Section {
                Button("Remove service", role: .destructive) {
                    do { try session.phoneCapabilities.removeServer(current); dismiss() }
                    catch { self.error = error.localizedDescription }
                }
            }
        }
        .disabled(busy)
        .navigationTitle(current.name)
        .onAppear {
            name = current.name; address = current.endpoint.absoluteString; enabled = current.enabled
            signedIn = session.phoneCapabilities.signedIn(current)
        }
        .toolbar {
            Button("Save") {
                do {
                    try session.phoneCapabilities.updateServer(server.id, name: name, address: address, token: token, enabled: enabled)
                    token = ""; error = nil
                    signedIn = session.phoneCapabilities.signedIn(current)
                } catch { self.error = error.localizedDescription }
            }.disabled(!edited || name.isEmpty || address.isEmpty)
        }
    }
    private func run(_ action: @escaping () async throws -> Void) {
        busy = true
        Task { @MainActor in
            defer { busy = false; signedIn = session.phoneCapabilities.signedIn(current) }
            do { try await action(); error = nil }
            catch { if !error.isCancellation { self.error = error.localizedDescription } }
        }
    }
}

struct PhoneToolApprovalView: View {
    let request: PhoneToolApproval
    let decide: (PhoneToolDecision) -> Void
    @State private var authenticating = false
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    LabeledContent(request.server) { Text(verbatim: Self.plain(request.tool)) }
                    ForEach(request.arguments.keys.sorted(), id: \.self) { name in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(verbatim: Self.plain(name)).font(.footnote).foregroundStyle(.secondary)
                            Text(verbatim: Self.value(request.arguments[name])).textSelection(.enabled)
                        }
                    }
                } footer: { Text("This can change something in your account, so Chibi needs your OK.") }
                Button("Allow") { allow(.once) }.disabled(authenticating).accessibilityIdentifier("phone-allow-tool")
                if request.canRemember {
                    Button("Always allow this in \(request.server)") { allow(.always) }.disabled(authenticating).accessibilityIdentifier("phone-always-allow-tool")
                }
                Button("Don't allow", role: .cancel) { decide(.no) }
            }
            .navigationTitle("Let Chibi do this?")
        }
        .interactiveDismissDisabled()
    }
    private func allow(_ decision: PhoneToolDecision) {
        authenticating = true
        Task { @MainActor in
            defer { authenticating = false }
            if await BiometricApproval.authorize(reason: "Allow this tool to act on your request") { decide(decision) }
        }
    }
    /// "create_task" as "Create task".
    static func plain(_ name: String) -> String {
        let words = name.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
        return words.prefix(1).uppercased() + words.dropFirst()
    }
    /// The whole value, so nothing that will be sent is left out.
    private static func value(_ value: PhoneToolJSON?) -> String {
        if let text = value?.stringValue { return text }
        let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }
}
