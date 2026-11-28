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
                ForEach(PhoneAddons.catalog) { addon in
                    if addon.onPhone {
                        Toggle(isOn: Binding(get: { session.phoneCapabilities.ponytailOn }, set: { session.phoneCapabilities.ponytailOn = $0 })) {
                            addonLabel(addon, note: "Cloud models. Adds /skill \(PhoneAddons.ponytailSkills.joined(separator: ", "))")
                        }
                        .accessibilityIdentifier("phone-addon-\(addon.id)")
                    } else {
                        addonLabel(addon, note: "Runs on your Mac")
                    }
                }
            } header: { Text("Add-ons") } footer: {
                Text("The same add-ons as Atomic on your Mac. Ponytail runs here as instructions; the others need your Mac's shell or browser.")
            }
            Section("Skills on this iPhone") {
                ForEach(session.phoneCapabilities.skills) { skill in
                    NavigationLink(skill.name) { PhoneSkillDetailView(skill: skill) }
                    .swipeActions { Button("Remove", role: .destructive) { perform { try session.phoneCapabilities.removeSkill(skill.name) } } }
                }
                Button("Import skill") { importing = true }
                    .accessibilityIdentifier("phone-import-skill")
                Text("Choose a SKILL.md file or a skill folder. Instructions and text references are saved here. Desktop scripts cannot run on iPhone.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            Section("MCP servers") {
                ForEach(session.phoneCapabilities.servers) { server in
                    NavigationLink { PhoneServerDetailView(server: server) } label: {
                        VStack(alignment: .leading) {
                            Text(server.name)
                            Text([server.endpoint.host, server.enabled ? session.phoneCapabilities.status[server.id] : "Off"]
                                .compactMap { $0 }.joined(separator: " · "))
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .swipeActions { Button("Remove", role: .destructive) { perform { try session.phoneCapabilities.removeServer(server) } } }
                }
                Button("Add MCP server") { showingServer = true }
                    .accessibilityIdentifier("phone-add-mcp")
                Text("Connect directly to an HTTPS server operated by the service you use. Each tool call shows its arguments for your approval. Tap a server to edit it, sign in, or remove it.")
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
private extension Error {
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
            Section("Server") {
                TextField("Service name", text: $name)
                TextField("HTTPS MCP address", text: $address).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                Toggle("Use in chats", isOn: $enabled)
            }
            Section {
                if let status = session.phoneCapabilities.status[server.id] { LabeledContent("Status", value: status) }
                if signedIn {
                    Button("Sign out", role: .destructive) { session.phoneCapabilities.signOut(current); signedIn = false }
                } else {
                    Button("Sign in with browser") { run { try await session.phoneCapabilities.signIn(current, browser: browser.signIn) } }
                        .accessibilityIdentifier("phone-mcp-sign-in")
                }
                Button("Test connection") { run { await session.phoneCapabilities.test(current) } }
            } header: { Text("Sign-in") } footer: {
                Text("Browser sign-in works with servers that support MCP authorization. Otherwise paste an access token below.")
            }
            Section("Access token") {
                SecureField("Replace access token", text: $token).textInputAutocapitalization(.never).autocorrectionDisabled()
            }
            Section {
                Button("Remove server", role: .destructive) {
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
    let decide: (Bool) -> Void
    @State private var authenticating = false
    var body: some View {
        NavigationStack {
            Form {
                Section("Service") { Text(request.server) }
                Section("Requested tool") { Text(request.tool).textSelection(.enabled) }
                Section("Information sent") { Text(request.arguments).font(.system(.body, design: .monospaced)).textSelection(.enabled) }
                Section { Text("Approve only if this matches your request. The service may read or change data in your account.") }
                Button("Allow this call") {
                    authenticating = true
                    Task { @MainActor in
                        defer { authenticating = false }
                        if await BiometricApproval.authorize(reason: "Allow this tool to act on your request") { decide(true) }
                    }
                }.disabled(authenticating).accessibilityIdentifier("phone-allow-tool")
                Button("Deny", role: .cancel) { decide(false) }
            }
            .navigationTitle("Approve tool call")
        }
        .interactiveDismissDisabled()
    }
}
