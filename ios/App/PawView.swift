// PAW on the phone (CompanionCore/Paw.swift): the desktop's Settings > PAW
// (src/components/PawSettings.tsx) through the paired computer. Status, About
// me, set up, "Suggest a change" and Sync. Opening the folder stays on the
// computer. Also the Frontier models screen: what each provider's dedicated
// bot starts on, what each provider allows on a phone, and the default
// Chibitek MCP servers (Mochii and Nexus).
import CompanionCore
import SwiftUI

struct PawView: View {
    @Environment(Session.self) private var session
    @State private var status: PawStatus?
    @State private var loading = true
    @State private var aboutMe = ""
    @State private var editing = false
    @State private var busy = false
    @State private var suggesting = false
    @State private var setUp = PawInterview()

    var body: some View {
        List {
            if loading && status == nil {
                Section { ProgressView() }
            } else if let status, !status.enabled {
                Section {
                    Text("PAW is turned off on your computer. Turn it on in Atomic: Settings > PAW.")
                        .foregroundStyle(.secondary)
                }
            } else if let status, !status.exists || !status.interviewed {
                setUpSection(status)
            } else if let status {
                Section("Workspace") {
                    ForEach(PawStatusLines.lines(status), id: \.self) { line in
                        LabeledContent(line.label, value: line.value)
                    }
                }
                Section {
                    if editing {
                        TextEditor(text: $aboutMe)
                            .frame(minHeight: 140)
                            .accessibilityIdentifier("paw-about-me-editor")
                        Button("Save") { Task { await saveAboutMe() } }
                            .disabled(busy)
                    } else {
                        Text(status.aboutMe.isEmpty ? "Nothing yet." : status.aboutMe)
                            .foregroundStyle(status.aboutMe.isEmpty ? .secondary : .primary)
                        Button("Edit") {
                            aboutMe = status.aboutMe
                            editing = true
                        }
                    }
                } header: {
                    Text("About me")
                } footer: {
                    Text("Every bot reads this. It is saved in your PAW on your computer.")
                }
                Section {
                    Button("Suggest a change") { suggesting = true }
                    Button("Sync now") { Task { await sync() } }
                        .disabled(busy)
                } footer: {
                    Text("A suggestion never changes the shared file: it is sent for review, like on your computer.")
                }
            } else {
                Section {
                    Text("Your computer did not answer. Pull to try again.")
                        .foregroundStyle(.secondary)
                }
            }
        }
        .navigationTitle("PAW")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .sheet(isPresented: $suggesting) {
            PawSuggestionSheet { await load() }
        }
    }

    @ViewBuilder
    private func setUpSection(_ status: PawStatus) -> some View {
        Section {
            TextField("Your name", text: $setUp.name)
            TextField("Your role", text: $setUp.role)
            TextField("Department", text: $setUp.department)
            TextField("Company", text: $setUp.company)
            TextField("What you are working toward", text: $setUp.goals, axis: .vertical)
            Button("Set up PAW") { Task { await runSetUp() } }
                .disabled(busy || setUp.name.trimmingCharacters(in: .whitespaces).isEmpty)
        } header: {
            Text("Set up PAW")
        } footer: {
            Text("PAW is created on your computer, at \(status.root.isEmpty ? "its usual place" : status.root).")
        }
    }

    private func load() async {
        loading = true
        defer { loading = false }
        if let next = await session.loadPaw() { status = next }
    }

    private func saveAboutMe() async {
        busy = true
        defer { busy = false }
        if let next = await session.savePawAboutMe(aboutMe) {
            status = next
            editing = false
        }
    }

    private func sync() async {
        busy = true
        defer { busy = false }
        if let next = await session.syncPaw() { status = next }
    }

    private func runSetUp() async {
        busy = true
        defer { busy = false }
        if let next = await session.setUpPaw(setUp) { status = next }
    }
}

private struct PawSuggestionSheet: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    let onSent: () async -> Void
    @State private var files: [PawSuggestable] = []
    @State private var path = ""
    @State private var why = ""
    @State private var text = ""
    @State private var sending = false

    var body: some View {
        NavigationStack {
            Form {
                Picker("File", selection: $path) {
                    Text("Choose a file").tag("")
                    ForEach(files) { file in Text(file.name).tag(file.path) }
                }
                TextField("Why", text: $why)
                Section("The change you suggest") {
                    TextEditor(text: $text).frame(minHeight: 160)
                }
            }
            .navigationTitle("Suggest a change")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") {
                        Task {
                            sending = true
                            defer { sending = false }
                            if await session.suggestPawChange(path: path, why: why, text: text) {
                                await onSent()
                                dismiss()
                            }
                        }
                    }
                    .disabled(sending || path.isEmpty || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
            .task { files = await session.loadPawSuggestable() }
        }
    }
}

struct FrontierModelsView: View {
    @Environment(Session.self) private var session
    @State private var rows: [FrontierModelsReport.Row] = FrontierModelsReport.rows(instances: [])
    @State private var mcp: [McpDefaultStatus]?
    @State private var museSignIn = false

    var body: some View {
        List {
            Section {
                ForEach(rows) { row in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text(row.name).font(.headline)
                            Spacer()
                            Text(session.isPhoneWorkspace ? "Not connected on this iPhone" : (row.signedIn ? "Signed in on your computer" : "Not signed in on your computer"))
                                .font(.caption)
                                .foregroundStyle(row.signedIn ? .green : .secondary)
                        }
                        if let model = row.model {
                            Text(row.effort.map { "\(model), \($0) effort" } ?? model)
                                .font(.subheadline)
                        }
                        Text(row.summary)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        // Muse Code signs in on the computer with Meta's own
                        // device sign-in, which the phone can show and approve.
                        if row.provider == "meta" && !row.signedIn && !session.isPhoneWorkspace {
                            Button("Sign in with Meta") { museSignIn = true }
                                .buttonStyle(.borderedProminent)
                                .font(.caption)
                        }
                        ForEach(row.sources, id: \.self) { source in
                            if let url = URL(string: source) {
                                Link(url.host() ?? source, destination: url).font(.caption2)
                            }
                        }
                    }
                    .padding(.vertical, 2)
                }
            } header: {
                Text("Your subscriptions")
            } footer: {
                Text("Each subscription's bot starts on that provider's latest flagship model (checked \(FrontierModelDefaults.verifiedOn)). These frontier subscriptions currently run through their own apps on your computer. Phone-only chat has its own supported accounts and models.")
            }
            Section {
                ForEach(ChibitekMcpDefaults.all) { server in
                    let state = mcp?.first { $0.name == server.name }
                    VStack(alignment: .leading, spacing: 2) {
                        Text(server.label).font(.headline)
                        Text(mcpLine(state)).font(.caption).foregroundStyle(.secondary)
                    }
                }
            } header: {
                Text("Chibitek MCP servers")
            } footer: {
                Text("On by default in Atomic. They run on your computer and sign in there with your Chibitek account.")
            }
        }
        .navigationTitle("Frontier models")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task { await load() }
        .sheet(isPresented: $museSignIn, onDismiss: { Task { await load() } }) {
            MuseCodeSignInView()
        }
    }

    private func mcpLine(_ state: McpDefaultStatus?) -> String {
        guard let state else { return "On by default" }
        if let notice = state.unavailable { return notice }
        if !state.configured { return "Removed on your computer" }
        return state.enabled ? "On" : "Off"
    }

    private func load() async {
        rows = await session.loadFrontierModels()
        mcp = await session.loadMcpDefaults()
    }
}

/// "Sign in with Meta" for Muse Code on the paired computer. The computer runs
/// Muse Code's own `muse login`; this sheet shows Meta's page and the code,
/// and the sign-in is saved by Muse Code on the computer, never here.
struct MuseCodeSignInView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var auth: EngineSignIn?
    @State private var error: String?
    @State private var busy = false

    private var canStart: Bool {
        guard let auth else { return true }
        return !auth.isWaiting && auth.phase != "succeeded"
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Muse Code runs on your computer. Signing in connects it to your Meta account, personal or work, and its bots then use that account's Muse Code plan.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                if let auth, auth.isWaiting, let code = auth.safeUserCode, let link = auth.safeLink {
                    Section {
                        Text("Open Meta's sign-in page and check that it shows this code:")
                            .font(.callout)
                        Text(code)
                            .font(.system(.title2, design: .monospaced).weight(.semibold))
                            .textSelection(.enabled)
                        Button("Open Meta sign-in") { openURL(link) }
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("Waiting for you to finish signing in\u{2026}").font(.caption).foregroundStyle(.secondary)
                        }
                    } footer: {
                        Text("Only approve a code you requested here. Your password stays with Meta.")
                    }
                } else if let auth, auth.phase == "succeeded" {
                    Section {
                        Label("Muse Code is signed in on your computer.", systemImage: "checkmark.circle.fill")
                            .foregroundStyle(.green)
                    }
                } else if let auth, auth.isWaiting {
                    Section {
                        Text("Muse Code did not return a valid Meta sign-in link and code. Cancel and try again.")
                            .foregroundStyle(.red)
                    }
                } else if let auth {
                    Section { Text(auth.message ?? "Sign-in did not finish. Try again.").foregroundStyle(.secondary) }
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Muse Code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(auth?.phase == "succeeded" ? "Done" : "Cancel") {
                        if let auth, auth.isWaiting, let flowId = auth.flowId {
                            Task { await session.cancelMuseCodeSignIn(flowId: flowId) }
                        }
                        dismiss()
                    }
                }
                if canStart {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Sign in with Meta") { Task { await start() } }.disabled(busy)
                    }
                }
            }
            .task(id: auth?.flowId) { await poll() }
        }
    }

    private func start() async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            auth = try await session.startMuseCodeSignIn()
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// Ask the computer every two seconds while the code is waiting.
    private func poll() async {
        while let current = auth, current.isWaiting, let flowId = current.flowId, !Task.isCancelled {
            try? await Task.sleep(for: .seconds(2))
            if Task.isCancelled { return }
            do {
                let next = try await session.museCodeSignInStatus(flowId: flowId)
                auth = next
                if !next.isWaiting { return }
            } catch {
                self.error = error.localizedDescription
                return
            }
        }
    }
}
