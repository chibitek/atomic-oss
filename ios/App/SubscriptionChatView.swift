import SwiftUI
import CompanionCore

/// Owns cloud-only state across workspace switches and relaunches.
@Observable
final class SubscriptionConversation {
    private var snapshot = SubscriptionHistorySnapshot() {
        didSet { persist() }
    }
    private var account: String?
    private var store: SubscriptionHistoryStore?
    var storageError: String?
    var historyReady: Bool { account != nil }
    var log: LocalChatLog {
        get { snapshot.log }
        set { snapshot.log = newValue }
    }
    var draft: String {
        get { snapshot.draft }
        set { snapshot.draft = newValue }
    }
    var model: String {
        get { snapshot.model }
        set { snapshot.model = newValue }
    }

    func matches(key: String) -> Bool {
        account == SubscriptionHistoryStore.accountScope(key: key)
    }

    func restore(key: String, url: URL? = nil) {
        let scope = SubscriptionHistoryStore.accountScope(key: key)
        guard account != scope else { return }
        account = nil
        snapshot = SubscriptionHistorySnapshot()
        do {
            let directory = try FileManager.default.url(for: .applicationSupportDirectory,
                in: .userDomainMask, appropriateFor: nil, create: true)
            let disk = SubscriptionHistoryStore(url: url ?? directory.appendingPathComponent("ollama-chat.json"))
            store = disk
            let restored = try disk.load(account: scope)
            snapshot = restored
            account = scope
            storageError = nil
        } catch {
            // Never overwrite history that could not be read, including locked files.
            storageError = "Couldn't open saved cloud chat. Unlock your iPhone and reopen chat to try again. Your saved file has not been replaced."
        }
    }

    func clear() throws {
        try store?.clear()
        account = nil
        snapshot = SubscriptionHistorySnapshot()
        storageError = nil
    }

    // ponytail: one bounded text conversation is written atomically; move writes
    // off the main actor when a multi-conversation library is introduced.
    private func persist() {
        guard let account, let store else { return }
        do {
            try store.save(snapshot, account: account)
            storageError = nil
        } catch {
            storageError = "Couldn't save cloud chat on this iPhone. Keep the app open and try again."
        }
    }
}

struct SubscriptionChatView: View {
    @Bindable var conversation: SubscriptionConversation
    var accountOnly = false
    var onDisconnect: () -> Void = {}
    @Environment(\.dismiss) private var dismiss
    @State private var showingAccount = false
    @State private var composerResetID = 0

    init(conversation: SubscriptionConversation, accountOnly: Bool = false, onDisconnect: @escaping () -> Void = {}) {
        self.conversation = conversation
        self.accountOnly = accountOnly
        self.onDisconnect = onDisconnect
    }
    private static let credentialID = "standalone-subscription:ollama"
    @State private var accountKey = ""
    @State private var connected = false
    @State private var models: [String] = []
    @State private var error: String?
    @State private var loading = false
    @State private var running = false
    @State private var generation = UUID()
    @State private var requestTask: Task<Void, Never>?
    private let client = SubscriptionChatClient()

    var body: some View {
        Group {
            if accountOnly { accountForm } else { chatContent }
        }
        .safeAreaInset(edge: .bottom) {
            if !accountOnly { PhoneChatComposer(draft: $conversation.draft,
                disabled: !connected || !conversation.historyReady || conversation.model.isEmpty,
                running: running, suspended: showingAccount, resetID: composerResetID, inputID: "subscription-input", send: send, stop: stop) {
                accountAndConversationActions
            } }
        }
        .onChange(of: connected) { previous, next in if previous && !next { onDisconnect() } }
        .toolbar(accountOnly ? .visible : .hidden, for: .navigationBar)
        .sheet(isPresented: $showingAccount) {
            accountForm
        }
        .task {
#if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-subscription-history-preview") {
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("subscription-history-preview.json")
                if ProcessInfo.processInfo.arguments.contains("-subscription-history-reset") {
                    try? SubscriptionHistoryStore(url: url).clear()
                }
                if ProcessInfo.processInfo.arguments.contains("-subscription-history-damaged") {
                    try? Data("damaged history".utf8).write(to: url)
                }
                conversation.restore(key: "isolated-history-preview", url: url)
                if ProcessInfo.processInfo.arguments.contains("-subscription-history-reset") {
                    conversation.log.append(.init(role: .user, text: "Saved cloud question"))
                    conversation.log.append(.init(role: .assistant, text: "Saved cloud reply"))
                }
                models = ["preview-model"]
                conversation.model = "preview-model"
                connected = true
                return
            }
#endif
            do {
                if let key = try Keychain.token(for: Self.credentialID) {
                    conversation.restore(key: key)
                    connected = true
                } else { connected = false }
            }
            catch { self.error = "Couldn't read the saved account key. Open your device with Face ID or your passcode, then try again." }
            await refreshModels()
        }
        .onDisappear {
            stop()
            accountKey = ""
        }
    }

    private var chatContent: some View {
        VStack(spacing: 0) {
            PhoneChatHeader(subtitle: conversation.model.isEmpty ? "Ollama" : "Ollama · \(conversation.model)") {
                accountAndConversationActions
                Picker("Model", selection: $conversation.model) {
                    ForEach(models, id: \.self) { Text($0).tag($0) }
                }.disabled(running)
                Button("Refresh models") { Task { await refreshModels() } }.disabled(loading || running)
            }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 16) {
                        if conversation.log.messages.isEmpty {
                            VStack(spacing: 16) {
                                Text(connected ? "What can I help with?" : "Chat with Chibi on your iPhone")
                                    .font(.title2.bold())
                                if !connected {
                                    Text("Connect your Ollama account, or choose On-device in Chat options.")
                                        .foregroundStyle(.secondary)
                                    Button("Connect Ollama") { showingAccount = true }
                                        .buttonStyle(.borderedProminent)
                                }
                            }.frame(maxWidth: .infinity).padding(.vertical, 40)
                        }
                        ForEach(conversation.log.messages) { message in
                            PhoneChatBubble(message: message).id(message.id)
                        }
                        if running { ProgressView("Waiting for Ollama…") }
                        if let error { Text(error).foregroundStyle(.red).accessibilityIdentifier("subscription-error") }
                        if let storageError = conversation.storageError {
                            Text(storageError).foregroundStyle(.red).accessibilityIdentifier("subscription-storage-error")
                        }
                    }
                    .padding(.horizontal, 16).padding(.vertical, 12)
                    .frame(maxWidth: CompanionLayout.chatWidth, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .onChange(of: conversation.log.messages.count) { _, _ in
                    if let last = conversation.log.messages.last { proxy.scrollTo(last.id, anchor: .bottom) }
                }
            }
        }
    }

    private var accountForm: some View {
            NavigationStack {
                Form {
                Section("Ollama Cloud") {
                    Text("Only the selected cloud thread is sent to Ollama. On-device threads stay separate. Messages and drafts are saved on this iPhone for this account. Disconnecting removes this account's saved cloud conversations. Tools and connected apps are not available on this iPhone yet.")
                        .font(.footnote).foregroundStyle(.secondary)
                    Text("Chat directly from this device using your Ollama account. No computer pairing is needed.")
                    Text("Uses your account's included credits, then purchased credits according to your Ollama billing settings. This is not unlimited subscription usage.")
                        .font(.footnote).foregroundStyle(.secondary)
                    Link("Account keys and billing", destination: URL(string: "https://ollama.com/settings")!)
                    if connected {
                        Label("Account key saved securely", systemImage: "checkmark.shield")
                        Button("Disconnect account", role: .destructive) { disconnect() }
                    } else {
                        SecureField("Ollama account key", text: $accountKey)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .accessibilityIdentifier("subscription-account-key")
                        Button("Save account key") { saveAccount() }
                            .disabled(accountKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }

                }
                .safeAreaInset(edge: .bottom) {
                    if let error { Text(error).foregroundStyle(.red).padding() }
                }
                .navigationTitle("Ollama account")
                .toolbar { Button("Done") { if accountOnly { dismiss() } else { showingAccount = false } } }
            }
    }

    @ViewBuilder
    private var accountAndConversationActions: some View {
        Button("Account") { showingAccount = true }
        Button("New conversation") {
            composerResetID += 1
            stop()
            conversation.log.removeAll()
            conversation.draft = ""
            error = nil
        }.disabled(conversation.log.messages.isEmpty && conversation.draft.isEmpty)
    }

    private func refreshModels() async {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-subscription-history-preview") { return }
#endif
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            models = try await client.models()
            conversation.model = SubscriptionChatClient.selectedModel(current: conversation.model, available: models)
            error = models.isEmpty ? "No Ollama models are available. Refresh to try again." : nil
        } catch is CancellationError {
        } catch { self.error = "Couldn't load Ollama models. Check your connection and refresh." }
    }

    private func saveAccount() {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-subscription-history-preview") { return }
#endif
        let key = accountKey.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            // Validate header input before saving, without issuing a paid request.
            _ = try SubscriptionChatClient.request(model: "validation", key: key,
                messages: [.init(role: .user, text: "validation")])
            try Keychain.save(key, for: Self.credentialID)
            accountKey = ""
            connected = true
            showingAccount = false
            conversation.restore(key: key)
            error = nil
        } catch { self.error = "Couldn't save this account key securely. Check the key and try again." }
    }

    private func disconnect() {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-subscription-history-preview") { return }
#endif
        stop()
        do { try conversation.clear() }
        catch {
            self.error = "Couldn't remove saved cloud chat. Unlock your iPhone and try again before disconnecting."
            return
        }
        guard Keychain.remove(Self.credentialID) else {
            error = "Couldn't remove the account key. Open your device with Face ID or your passcode, then try again."
            return
        }
        connected = false
        accountKey = ""
        conversation.log.removeAll()
        conversation.draft = ""
        error = nil
    }

    private func stop() {
        generation = UUID()
        requestTask?.cancel()
        requestTask = nil
        running = false
    }

    private func send() {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-subscription-history-preview") { return }
#endif
        let text = conversation.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard connected, conversation.historyReady, !running, !text.isEmpty, !conversation.model.isEmpty else { return }
        let key: String
        do {
            guard let saved = try Keychain.token(for: Self.credentialID) else {
                connected = false
                error = "Add your Ollama account key to continue."
                return
            }
            guard conversation.matches(key: saved) else {
                conversation.restore(key: saved)
                error = "The account changed. Review this account's conversation before sending."
                return
            }
            key = saved
        } catch {
            self.error = "Couldn't read the account key. Open your device with Face ID or your passcode, then try again."
            return
        }
        let message = LocalChatMessage(role: .user, text: text)
        let messages = conversation.log.messages + [message]
        do {
            _ = try SubscriptionChatClient.request(model: conversation.model, key: key, messages: messages)
        } catch {
            self.error = (error as? SubscriptionChatClient.Failure)?.errorDescription
                ?? "Couldn't prepare this message. Try again."
            return
        }
        conversation.log.append(message)
        let selectedModel = conversation.model
        conversation.draft = ""
        error = nil
        running = true
        generation = UUID()
        let turn = generation
        requestTask = Task {
            defer { if generation == turn { running = false; requestTask = nil } }
            do {
                let reply = try await client.reply(model: selectedModel, key: key, messages: messages)
                guard !Task.isCancelled, generation == turn else { return }
                conversation.log.append(.init(role: .assistant, text: reply))
            } catch {
                guard !Task.isCancelled, generation == turn else { return }
                self.error = (error as? SubscriptionChatClient.Failure)?.errorDescription
                    ?? "Couldn't reach Ollama. Check your connection and try again."
            }
        }
    }
}
