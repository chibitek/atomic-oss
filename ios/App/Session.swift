// The app's one long-lived object: who we are paired with, what we know,
// and the stream that keeps it current.
//
// The parsing and folding live in CompanionCore. What lives here is the
// part that cannot be unit-tested and is the actual hard problem in a phone
// client — lifecycle. A phone loses its connection constantly: it locks, it
// backgrounds, it moves between wifi and cellular. So the stream is torn
// down deliberately when the app leaves the screen, and on the way back the
// server is asked what was missed rather than being asked for everything.
import Foundation
import Observation
import OSLog
import os
import SwiftUI
import CompanionCore
import UserNotifications
import UIKit

/// Stream lifecycle, in Console.app and the Xcode console. A companion that
/// is silently not connected looks exactly like one with nothing to say, so
/// the transitions are worth being able to read.
private let log = Logger(subsystem: "com.chibitek.atomic.companion", category: "stream")
private let signposter = OSSignposter(subsystem: "com.chibitek.atomic.companion", category: "performance")

private final class CachedAttachmentDownload: NSObject {
    let value: DownloadedFile

    init(_ value: DownloadedFile) {
        self.value = value
    }
}

/// An immutable, ciphertext-only credential write prepared on the main
/// actor before any asynchronous work begins. HPKE uses fresh randomness for
/// every seal, so retries must reuse this exact value rather than encrypting
/// the same credential again after an ambiguous network failure.
struct PreparedPhoneCredential: Equatable, Sendable {
    fileprivate let requestIdentity: String
    fileprivate let connectionID: String
    fileprivate let botID: String
    fileprivate let messageID: String
    fileprivate let envelope: PhoneSecretEnvelope
}

@MainActor
@Observable
final class Session {
    enum Status: Equatable {
        case unpaired
        case connecting
        case live
        /// The token stopped working — revoked on the computer, most likely.
        case unauthorized
        case offline(String)
    }

    // MARK: - This iPhone workspace

    private(set) var isPhoneWorkspace = false
#if DEBUG
    private var didResetPhonePreview = false
#endif
    let phoneCapabilities = PhoneCapabilities()
    private var phoneWorkspace: PhoneWorkspace? {
        get { access(keyPath: \.phoneWorkspace); return savedPhoneWorkspace }
        set { withMutation(keyPath: \.phoneWorkspace) { savedPhoneWorkspace = newValue } }
    }
    @ObservationIgnored private var savedPhoneWorkspace: PhoneWorkspace?
    /// Pocket Chibi talked while Atomic was off screen, and no screen shows it yet.
    @ObservationIgnored private var hasUnshownPocketChibiTalk = false
    private var phoneAccount: String?
    private var phoneGeneration = UUID()
    private var phoneTurns: [String: Task<Void, Never>] = [:]
    private var phoneTurnIDs: [String: UUID] = [:]
    private var phonePreviousConnection: Connection?
    private var phonePreviousState: CompanionState?
    private(set) var phoneCloudModels: [String] = []
    private(set) var phoneProviderAccounts: [PhoneProviderAccount] = []
    private(set) var phoneAccountModels: [String: [String]] = [:]
    private var phoneAuthorizedAccounts: Set<String> { Set(phoneProviderAccounts.map(\.scope)) }
    private let phoneAccountsMetadataID = "phone-provider-accounts"

    private func loadPhoneProviderAccounts() throws {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-local-chat-preview") || ProcessInfo.processInfo.arguments.contains("-store-preview") {
            phoneProviderAccounts = []; return
        }
#endif
        let saved = try Keychain.token(for: phoneAccountsMetadataID)
        let records = try saved.map { try JSONDecoder().decode([PhoneProviderAccount].self, from: Data($0.utf8)) } ?? []
        var available: [PhoneProviderAccount] = []
        // An unusable record is skipped, not fatal: it must not lock every local conversation away.
        for record in records.prefix(64) {
            guard UUID(uuidString: record.id) != nil, PhoneProviderCatalog.provider(record.providerID) != nil else { continue }
            if let key = try Keychain.token(for: record.credentialID),
               SubscriptionHistoryStore.accountScope(key: record.providerID + ":" + key) == record.scope { available.append(record) }
        }
        if let key = try phoneAccountKey() {
            available.insert(PhoneProviderAccount(id: "ollama-legacy", providerID: "ollamaCloud", label: "Ollama Cloud",
                scope: SubscriptionHistoryStore.accountScope(key: key), defaultModel: "kimi-k3:cloud"), at: 0)
        }
        // Chibitek-hosted chat comes first once signed in. It needs no key on
        // this iPhone: Stiki holds the provider key and meters the usage.
        if let hosted = hostedPhoneAccount { available.insert(hosted, at: 0) }
        phoneProviderAccounts = available
    }

    private var hostedPhoneAccount: PhoneProviderAccount? {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-local-chat-preview") || ProcessInfo.processInfo.arguments.contains("-store-preview") { return nil }
#endif
        return StikiAccount.shared.hostedAccount
    }

    /// New conversations use Chibitek-hosted chat when signed in; own keys
    /// and on-device models stay one choice away.
    private func createDefaultPhoneThread(in workspace: inout PhoneWorkspace) {
        let created = workspace.create(model: localModelID)
        guard let hosted = phoneProviderAccounts.first(where: { $0.id == HostedChat.accountID }) else { return }
        workspace.chooseModel(HostedChat.model, cloud: true, threadID: created.id, account: hosted.scope,
            authorizedAccounts: phoneAuthorizedAccounts, providerID: hosted.providerID, cloudAccountID: hosted.id)
    }

    /// The first sign-in moves the untouched starter thread to Chibitek-hosted
    /// chat, once per sign-in. A thread with messages, a cloud model or a
    /// different model choice is left as the person set it.
    private func adoptHostedDefault(in workspace: inout PhoneWorkspace) {
        guard let hosted = phoneProviderAccounts.first(where: { $0.id == HostedChat.accountID }) else { return }
        let flag = "hostedDefaultApplied." + hosted.scope
        guard !UserDefaults.standard.bool(forKey: flag) else { return }
        UserDefaults.standard.set(true, forKey: flag)
        let visible = workspace.visibleThreads(account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)
        guard visible.count == 1, let only = visible.first, only.log.messages.isEmpty, !only.usesCloud,
              only.model == localModelID, only.draft.isEmpty else { return }
        workspace.chooseModel(HostedChat.model, cloud: true, threadID: only.id, account: hosted.scope,
            authorizedAccounts: phoneAuthorizedAccounts, providerID: hosted.providerID, cloudAccountID: hosted.id)
    }

    private func phoneCredential(_ account: PhoneProviderAccount) throws -> String {
        // Hosted chat carries the Stiki sign-in, fetched per request; there is
        // no key on this iPhone to read.
        if account.id == HostedChat.accountID {
            guard hostedPhoneAccount?.scope == account.scope else { throw HostedChatError.signedOut }
            return ""
        }
        guard let key = try Keychain.token(for: account.credentialID),
              SubscriptionHistoryStore.accountScope(key: account.id == "ollama-legacy" ? key : account.providerID + ":" + key) == account.scope else {
            throw PhoneAPIClient.Failure.signIn
        }
        return key
    }

    func addPhoneProviderAccount(providerID: String, label: String, model: String, key: String) throws {
        let key = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let model = model.trimmingCharacters(in: .whitespacesAndNewlines)
        guard phoneProviderAccounts.count < 64, let provider = PhoneProviderCatalog.provider(providerID) else { throw PhoneAPIClient.Failure.invalidInput }
        _ = try PhoneAPIClient.request(providerID: providerID, model: model, key: key, messages: [.init(role: .user, text: "Credential format check")])
        // Build the request for validation only. Saving never spends a model request.
        let record = PhoneProviderAccount(id: UUID().uuidString, providerID: providerID,
            label: ComputerNaming.cleaned(label) ?? provider.label,
            scope: SubscriptionHistoryStore.accountScope(key: providerID + ":" + key), defaultModel: model)
        let records = phoneProviderAccounts.filter { $0.id != "ollama-legacy" && $0.id != HostedChat.accountID } + [record]
        let metadata = String(decoding: try JSONEncoder().encode(records), as: UTF8.self)
        try Keychain.save(key, for: record.credentialID)
        do { try Keychain.save(metadata, for: phoneAccountsMetadataID) }
        catch { _ = Keychain.remove(record.credentialID); throw error }
        reloadPhoneAccount()
    }

    func removePhoneProviderAccount(_ id: String) {
        guard id != HostedChat.accountID, let record = phoneProviderAccounts.first(where: { $0.id == id }) else { return }
        do {
            let records = phoneProviderAccounts.filter { $0.id != id && $0.id != "ollama-legacy" && $0.id != HostedChat.accountID }
            let metadata = String(decoding: try JSONEncoder().encode(records), as: UTF8.self)
            guard Keychain.remove(record.credentialID) else { throw PhoneAPIClient.Failure.signIn }
            try Keychain.save(metadata, for: phoneAccountsMetadataID)
            phoneAccountModels[id] = nil
            reloadPhoneAccount()
        } catch {
            reloadPhoneAccount()
            actionError = "Couldn't remove the account. Unlock this iPhone and try again."
        }
    }

    private var phoneStore: PhoneWorkspaceStore {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-local-chat-preview") || ProcessInfo.processInfo.arguments.contains("-store-preview") {
            return PhoneWorkspaceStore(url: FileManager.default.temporaryDirectory.appendingPathComponent("phone-workspace-preview.json"))
        }
#endif
        return PhoneWorkspaceStore(url: LocalChatStore.applicationSupport(fileName: "phone-workspace.json").url)
    }

    private func phoneAccountKey() throws -> String? {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-local-chat-preview") || ProcessInfo.processInfo.arguments.contains("-store-preview") { return nil }
#endif
        return try Keychain.token(for: "standalone-subscription:ollama")
    }

    func activatePhoneWorkspace() {
        guard !isPhoneWorkspace else { return }
        phonePreviousConnection = connection
        phonePreviousState = state
        stopActiveRuntime()
        connection = nil
        workspaceRefreshTask?.cancel()
        workspaceRefreshTask = nil
        godMode = false
        modelClasses = .bundled
        instances = []
        linkedRepos = []
        isPhoneWorkspace = true
        actionError = nil
        status = .live
        state = CompanionState()
        do {
#if DEBUG
            if !didResetPhonePreview, ProcessInfo.processInfo.arguments.contains("-phone-workspace-preview-reset"),
               ProcessInfo.processInfo.arguments.contains("-local-chat-preview") {
                try? FileManager.default.removeItem(at: phoneStore.url)
                didResetPhonePreview = true
            }
#endif
            var workspace = try phoneStore.load()
            var local = SubscriptionHistorySnapshot()
            // Decode the legacy file strictly before marking it imported.
            // A locked or damaged source is left untouched and skipped, so it
            // stays eligible for a later retry without blocking the workspace.
            var legacyReadable = true
            if let source = localChatStore {
                do { local.log = try JSONDecoder().decode(LocalChatLog.self, from: Data(contentsOf: source.url)) }
                catch CocoaError.fileReadNoSuchFile { local.log = LocalChatLog() }
                catch { legacyReadable = false }
            } else { local.log = localChatLog }
            local.model = localModelID
            if legacyReadable { workspace.importHistory(local, account: nil) }
            let key = try phoneAccountKey()
            phoneAccount = key.map { SubscriptionHistoryStore.accountScope(key: $0) }
            try loadPhoneProviderAccounts()
            if let account = phoneAccount {
                let legacy = SubscriptionHistoryStore(url: LocalChatStore.applicationSupport(fileName: "ollama-chat.json").url)
                if let history = try? legacy.load(account: account) { workspace.importHistory(history, account: account) }
            }
            if workspace.visibleThreads(account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts).isEmpty {
                createDefaultPhoneThread(in: &workspace)
            } else { adoptHostedDefault(in: &workspace) }
            try phoneStore.save(workspace)
            phoneWorkspace = workspace
            phoneWorkspaceLocked = false
            phoneWorkspaceError = nil
            publishPhoneWorkspace()
#if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-local-chat-preview"),
               ProcessInfo.processInfo.arguments.contains("-phone-stale-remote-status") {
                status = .offline("Lost the connection.")
            }
#endif
        } catch {
            phoneWorkspace = nil
            phoneProviderAccounts = []
            phoneAccount = nil
            state = CompanionState()
            phoneWorkspaceLocked = Self.isProtectedDataError(error)
            phoneWorkspaceError = phoneWorkspaceLocked ? nil : error.localizedDescription
            actionError = phoneWorkspaceLocked
                ? "Couldn't open this iPhone's workspace. Your saved conversations have not been replaced. Unlock the phone and try again."
                : "Couldn't open this iPhone's workspace: \(error.localizedDescription) Your saved conversations have not been replaced."
        }
        Task { await refreshOnDeviceAvailability(); await refreshPhoneModels() }
    }

    /// Why the phone workspace last failed to open; nil when it opened.
    private(set) var phoneWorkspaceLocked = false
    private(set) var phoneWorkspaceError: String?

    /// Only a keychain or data-protection refusal clears up by unlocking.
    static func isProtectedDataError(_ error: Error) -> Bool {
        if let keychain = error as? KeychainError { return keychain.isLocked }
        let ns = error as NSError
        return ns.domain == NSCocoaErrorDomain && ns.code == NSFileReadNoPermissionError
    }

    func reloadPhoneAccount() {
        guard isPhoneWorkspace else { return }
        let previousConnection = phonePreviousConnection
        let previousState = phonePreviousState
        stopPhoneTurns()
        isPhoneWorkspace = false
        activatePhoneWorkspace()
        phonePreviousConnection = previousConnection
        phonePreviousState = previousState
    }

    func forgetPhoneCloudHistory() {
        guard let account = phoneAccount else { return }
        stopPhoneTurns()
        _ = editPhoneWorkspace { workspace in
            for thread in workspace.threads where thread.accountScope == account {
                _ = workspace.remove(thread.id, account: account)
            }
            if workspace.visibleThreads(account: nil).isEmpty { workspace.create() }
        }
    }

    private func stopPhoneTurns() {
        phoneGeneration = UUID()
        for turn in phoneTurns.values { turn.cancel() }
        phoneTurns.removeAll()
        phoneTurnIDs.removeAll()
        phoneProgress.removeAll()
        for threadID in phoneTurnHolds.keys { endPhoneTurnHold(threadID) }
    }

    /// What Chibi is doing for a turn, such as "Checking Nexus". Shown beside the typing dots, never kept.
    private(set) var phoneProgress: [String: String] = [:]

    /// Keeps the app running while a reply is in flight. Without it iOS
    /// suspends us seconds after a swipe home and the answer never lands.
    private var phoneTurnHolds: [String: UIBackgroundTaskIdentifier] = [:]
    private func holdPhoneTurn(_ threadID: String) {
        endPhoneTurnHold(threadID)
        phoneTurnHolds[threadID] = UIApplication.shared.beginBackgroundTask(withName: "companion.phone-turn") { [weak self] in
            self?.endPhoneTurnHold(threadID)
        }
    }
    private func endPhoneTurnHold(_ threadID: String) {
        guard let hold = phoneTurnHolds.removeValue(forKey: threadID), hold != .invalid else { return }
        UIApplication.shared.endBackgroundTask(hold)
    }

    private func publishPhoneWorkspace() {
        guard isPhoneWorkspace, let workspace = phoneWorkspace else { return }
        let live = state.streaming
        state = workspace.state(account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)
        for (threadID, text) in live where phoneTurns[threadID] != nil { state.streaming[threadID] = text }
        for index in state.bots.indices {
            state.bots[index].busy = phoneTurns[state.bots[index].threadId] != nil
            if var tasks = state.bots[index].tasks {
                for taskIndex in tasks.indices { tasks[taskIndex].busy = phoneTurns[tasks[taskIndex].threadId] != nil }
                state.bots[index].tasks = tasks
            }
        }
    }

    @discardableResult
    private func editPhoneWorkspace(publish: Bool = true, _ edit: (inout PhoneWorkspace) -> Void) -> Bool {
        guard isPhoneWorkspace, var next = phoneWorkspace else { return false }
        edit(&next)
        let removed = next.threads.map(\.id) != phoneWorkspace?.threads.map(\.id)
            ? (phoneWorkspace?.attachmentIDs ?? []).subtracting(next.attachmentIDs) : []
        do {
            try phoneStore.save(next)
            PhoneAttachmentAccess.store.remove(removed)
            phoneWorkspace = next
            if publish { publishPhoneWorkspace() }
            return true
        } catch {
            actionError = "Couldn't save this iPhone's workspace. Keep the app open and try again."
            return false
        }
    }

    // MARK: - Pocket Chibi's thread

    private static func pocketChibiKey(_ account: PhoneProviderAccount) -> String { "pocketChibi.thread." + account.scope }

    /// Pocket Chibi talks in an ordinary This iPhone thread, saved and deleted
    /// like any other, whichever workspace is on screen. A workspace that
    /// cannot be read is left alone and the turn goes on without history.
    private func editPocketChibiThread(_ account: PhoneProviderAccount, _ edit: (inout PhoneWorkspace, String) -> Void) -> Bool {
        guard var next = isPhoneWorkspace ? phoneWorkspace : try? phoneStore.load() else { return false }
        let id = Self.pocketChibiKey(account)
        var threadID = UserDefaults.standard.string(forKey: id) ?? ""
        if next.thread(threadID, account: account.scope).map({ $0.archivedAt != nil }) ?? true {
            threadID = next.create(title: "Pocket Chibi", select: false).id
            next.chooseModel(HostedChat.model, cloud: true, threadID: threadID, account: account.scope,
                             providerID: account.providerID, cloudAccountID: account.id)
        }
        edit(&next, threadID)
        if isPhoneWorkspace, UIApplication.shared.applicationState == .background {
            // Drawing the open chat again off screen, where iOS allows little processor time, held up the answer.
            guard (try? phoneStore.save(next)) != nil else { return false }
            savedPhoneWorkspace = next
            hasUnshownPocketChibiTalk = true
        } else if isPhoneWorkspace {
            guard editPhoneWorkspace({ $0 = next }) else { return false }
        } else {
            guard (try? phoneStore.save(next)) != nil else { return false }
        }
        UserDefaults.standard.set(threadID, forKey: id)
        return true
    }

    private func showPocketChibiTalk() {
        guard hasUnshownPocketChibiTalk else { return }
        hasUnshownPocketChibiTalk = false
        phoneWorkspace = savedPhoneWorkspace
        publishPhoneWorkspace()
    }

    private var pocketChibiThreadID: String? {
        StikiAccount.shared.hostedAccount.flatMap { UserDefaults.standard.string(forKey: Self.pocketChibiKey($0)) }
    }

    /// Whether anything has been said through Pocket Chibi with this sign-in.
    var hasPocketChibiChat: Bool { pocketChibiThreadID != nil }

    /// These talks live in This iPhone, whichever workspace is on screen.
    func openPocketChibiChat() async {
        guard let id = pocketChibiThreadID else { return }
        activatePhoneWorkspace()
        _ = await openThread(ThreadRef(botId: "iphone-chibi", threadId: id, title: "Pocket Chibi"), shownBotId: nil)
    }

    func pocketChibiHistory(_ account: PhoneProviderAccount) -> [LocalChatMessage] {
        guard let threadID = UserDefaults.standard.string(forKey: Self.pocketChibiKey(account)),
              let workspace = isPhoneWorkspace ? phoneWorkspace : try? phoneStore.load(),
              let thread = workspace.thread(threadID, account: account.scope), thread.archivedAt == nil else { return [] }
        return PhoneAttachmentAccess.store.attached(thread.log.messages, seesPictures: false, bytes: 8000)
    }

    /// False when it could not be saved.
    @discardableResult
    func appendPocketChibi(_ message: LocalChatMessage, _ account: PhoneProviderAccount) -> Bool {
        editPocketChibiThread(account) { workspace, threadID in workspace.append(message, to: threadID, account: account.scope) }
    }

    var phoneFolders: [PhoneWorkspace.Folder] { phoneWorkspace?.folders ?? [] }

    func createPhoneFolder(_ name: String) {
        _ = editPhoneWorkspace { _ = $0.createFolder(name) }
    }

    func movePhoneThread(_ threadID: String, to folderID: String?) {
        guard folderID == nil || phoneFolders.contains(where: { $0.id == folderID }) else { return }
        _ = editPhoneWorkspace { workspace in workspace.update(threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) { $0.folderID = folderID } }
    }

    func phoneDraft(threadID: String) -> String {
        phoneWorkspace?.thread(threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)?.draft ?? ""
    }

    func savePhoneDraft(_ text: String, threadID: String) {
        guard isPhoneWorkspace else { return }
        // Drafts aren't part of the published state, so don't rebuild it: that re-rendered the whole chat mid-typing.
        _ = editPhoneWorkspace(publish: false) { workspace in workspace.update(threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) { $0.draft = text } }
    }

    func refreshPhoneModels() async {
        guard isPhoneWorkspace else { return }
        let generation = phoneGeneration
        for account in phoneProviderAccounts where account.id != HostedChat.accountID {
            do {
                let key = try phoneCredential(account)
                let models = try await PhoneAPIClient().models(providerID: account.providerID, key: key)
                guard isPhoneWorkspace, generation == phoneGeneration else { return }
                phoneAccountModels[account.id] = models
                if account.id == "ollama-legacy" { phoneCloudModels = models }
            } catch { /* Saved model remains selectable when discovery is unavailable. */ }
        }
    }

    @discardableResult
    func choosePhoneModel(_ model: String, cloud: Bool, threadID: String, accountID: String? = nil) -> String? {
        guard phoneTurns[threadID] == nil,
              phoneWorkspace?.thread(threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) != nil else { return nil }
        do {
            let account = cloud ? phoneProviderAccounts.first { $0.id == (accountID ?? "ollama-legacy") } : nil
            if cloud {
                guard let account else { throw PhoneAPIClient.Failure.signIn }
                _ = try phoneCredential(account)
            }
            let saved = editPhoneWorkspace { workspace in
                workspace.chooseModel(model, cloud: cloud, threadID: threadID, account: account?.scope,
                    authorizedAccounts: phoneAuthorizedAccounts, providerID: account?.providerID, cloudAccountID: account?.id)
            }
            return saved ? threadID : nil
        } catch { actionError = error.localizedDescription; return nil }
    }

    /// One cloud reply. Chibitek-hosted threads go only to Stiki's broker with
    /// the Stiki sign-in; any failure ends the turn, never another provider.
    private static func phoneCloudReply(providerID: String, model: String, key: String, messages: [LocalChatMessage],
                                        system: String?, onText: @escaping @MainActor (String) -> Void) async throws -> String {
        guard providerID == HostedChat.providerID else {
            return try await PhoneAPIClient().reply(providerID: providerID, model: model, key: key, messages: messages,
                                                    system: system, onText: onText)
        }
        return try await HostedChatClient.shared.reply(messages: messages, system: system,
            token: { refresh in await StikiAccount.shared.hostedToken(refresh: refresh) }, onText: onText).text
    }

    /// The standing prompt for a This iPhone cloud turn, with the person's
    /// custom instructions from Settings > Personalization.
    func phoneSystemPrompt(addons: String? = nil) -> String {
        let defaults = UserDefaults.standard
        return PhoneChatInstructions.system(addons: addons,
                                            aboutMe: defaults.string(forKey: PrefKey.phoneAboutMe),
                                            responseStyle: defaults.string(forKey: PrefKey.phoneResponseStyle))
    }

    /// Reads and keeps the attachments, then sends. The draft stays when one cannot be read.
    private func sendPhoneMessage(_ text: String, attaching pending: [PendingMessageAttachment], threadID: String) async -> Bool {
        guard !pending.isEmpty else { return sendPhoneMessage(text, threadID: threadID) }
        do {
            let kept = try await PhoneAttachmentAccess.keep(pending)
            guard isPhoneWorkspace, sendPhoneMessage(text, attachments: kept, threadID: threadID) else {
                PhoneAttachmentAccess.store.remove(Set(kept.map(\.id)))
                return false
            }
            return true
        } catch { actionError = error.localizedDescription; return false }
    }

    /// Accounts whose model turned a picture down. It gets this iPhone's description instead until Atomic restarts.
    private var phoneModelsWithoutSight: Set<String> = []

    /// One cloud answer, with attachments in the form the model can use.
    private func phoneCloudAnswer(providerID: String, model: String, key: String, messages: [LocalChatMessage], system: String?,
                                  looks: () async -> [String: String], onText: @escaping @MainActor (String) -> Void) async throws -> String {
        guard messages.contains(where: { $0.attachments != nil }) else {
            return try await Self.phoneCloudReply(providerID: providerID, model: model, key: key, messages: messages, system: system, onText: onText)
        }
        let name = providerID + ":" + model
        let bytes = PhoneAttachmentAccess.cloudBytes
        // The hosted chat takes text only.
        let mayRefuse = providerID != HostedChat.providerID && !phoneModelsWithoutSight.contains(name) && !PhoneAttachmentStore.newestPictures(messages).isEmpty
        if mayRefuse {
            do {
                return try await Self.phoneCloudReply(providerID: providerID, model: model, key: key,
                    messages: await PhoneAttachmentAccess.attached(messages, seesPictures: true, bytes: bytes), system: system, onText: onText)
            } catch where PhoneAPIClient.isRefusal(error) { /* The same account is asked once more, in words. */ }
        }
        let reply = try await Self.phoneCloudReply(providerID: providerID, model: model, key: key,
            messages: await PhoneAttachmentAccess.attached(messages, seesPictures: false, bytes: bytes, looks: await looks()), system: system, onText: onText)
        if mayRefuse { phoneModelsWithoutSight.insert(name) }
        return reply
    }

    private func sendPhoneMessage(_ text: String, attachments: [LocalChatAttachment] = [], threadID: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty, phoneTurns[threadID] == nil else { return false }
        phoneCapabilities.load()
        if let error = phoneCapabilities.error { actionError = error; return false }
        if attachments.isEmpty, let listing = PhoneAgent.skillListing(trimmed, skills: phoneCapabilities.skills)
            ?? PhoneAgent.computerOnlyCommandReply(trimmed) {
            guard phoneWorkspace?.thread(threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) != nil else { return false }
            return editPhoneWorkspace { workspace in
                workspace.append(.init(role: .user, text: trimmed), to: threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)
                workspace.append(.init(role: .assistant, text: listing), to: threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)
                workspace.update(threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) { $0.draft = "" }
            }
        }
        if let mode = phoneWorkspace?.thread(threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)?.engineMode,
           let bot = state.bot("iphone-chibi"), mode.kind == "tier" || mode.kind == "class" {
            var target = bot
            target.threadId = threadID
            guard choosePhoneClass(mode.kind == "tier" ? nil : mode.modelClass, for: target) else { return false }
        }
        guard phoneTurns[threadID] == nil,
              let thread = phoneWorkspace?.thread(threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) else { return false }
        let key: String?
        let selectedAccount = phoneProviderAccounts.first { $0.scope == thread.accountScope && ($0.id == thread.cloudAccountID || thread.cloudAccountID == nil) }
            ?? phoneProviderAccounts.first { $0.scope == thread.accountScope }
        let providerID = selectedAccount?.providerID ?? "ollamaCloud"
        do {
            if thread.usesCloud {
                guard let selectedAccount else { throw PhoneAPIClient.Failure.signIn }
                let saved = try phoneCredential(selectedAccount)
                key = saved
                if providerID != HostedChat.providerID { _ = try PhoneAPIClient.request(providerID: providerID, model: thread.model, key: saved, messages: thread.log.messages + [.init(role: .user, text: trimmed)]) }
            } else {
                key = nil
                guard thread.model != "apple" || onDeviceEnabled else {
                    actionError = OnDeviceUnavailableReason.turnedOff.message
                    return false
                }
            }
        } catch { actionError = error.localizedDescription; return false }
        let message = LocalChatMessage(role: .user, text: trimmed, attachments: attachments)
        let question = trimmed.isEmpty ? "The person sent the attachment without a question. Say briefly what it is, then offer a useful next step." : trimmed
        guard editPhoneWorkspace({ workspace in
            workspace.append(message, to: threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)
            workspace.update(threadID, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) { $0.draft = "" }
        }) else { return false }
        let generation = phoneGeneration
        let account = phoneAccount
        let authorizedAccounts = phoneAuthorizedAccounts
        let turnID = UUID()
        phoneTurnIDs[threadID] = turnID
        holdPhoneTurn(threadID)
        phoneTurns[threadID] = Task { [weak self] in
            guard let self else { return }
            let updates = StreamUpdateBatcher<String> { [weak self] values in
                guard let self, self.phoneGeneration == generation,
                      self.phoneTurnIDs[threadID] == turnID, let text = values.last else { return }
                self.state.streaming[threadID] = text
            }
            defer {
                updates.cancel()
                if self.phoneGeneration == generation, self.phoneTurnIDs[threadID] == turnID {
                    self.phoneTurnIDs[threadID] = nil
                    self.phoneTurns[threadID] = nil
                    self.phoneProgress[threadID] = nil
                    self.endPhoneTurnHold(threadID)
                    self.publishPhoneWorkspace()
                }
            }
            do {
                let reply: String
                self.phoneCapabilities.load()
                let past = LocalChatLog.forModel(thread.log.messages)
                let asked = { (text: String) in var last = message; last.text = text; return past + [last] }
                var looked: [String: String]?
                let looks = { [weak self] () async -> [String: String] in
                    if let looked { return looked }
                    if !PhoneAttachmentStore.newestPictures(past + [message]).isEmpty { self?.phoneProgress[threadID] = String(localized: "Looking at the picture") }
                    let found = await PhoneAttachmentAccess.look(at: past + [message], question: question)
                    if let self, self.phoneTurnIDs[threadID] == turnID { self.phoneProgress[threadID] = nil }
                    looked = found
                    return found
                }
                let addonInstructions = self.phoneCapabilities.addonInstructions
                let chibis = PhoneLocalTool.chibis(self.computerChibis(patience: .seconds(60)), question: question)
                let hasCapabilities = self.phoneCapabilities.hasCapabilities || !chibis.isEmpty || (key != nil && self.phoneCapabilities.webSearchOn)
                    || trimmed.hasPrefix("/skill")
                // A model on this iPhone has room for the attachment or for tools, not both.
                if hasCapabilities, key != nil || (past.suffix(5) + [message]).allSatisfy({ $0.attachments == nil }) {
                    reply = try await self.phoneCapabilities.run(question: question, promptLimit: key == nil ? 8000 : 64 * 1024,
                                                                  instructions: key == nil ? nil : addonInstructions, local: chibis, web: key != nil, stillAuthorized: {
                        self.isPhoneWorkspace && self.phoneGeneration == generation && self.phoneTurnIDs[threadID] == turnID
                    }, model: { prompt in
                        if let key {
                            // Add-ons already sit in the tool prompt. A reply that opens with "{" may be a
                            // tool request, so only prose streams to the screen.
                            return try await self.phoneCloudAnswer(providerID: providerID, model: thread.model, key: key,
                                messages: asked(prompt), system: self.phoneSystemPrompt(), looks: looks) { [weak self] text in
                                guard let self, self.phoneGeneration == generation, self.phoneTurnIDs[threadID] == turnID,
                                      case let prose = PhoneAgent.prose(text), !prose.isEmpty else { return }
                                updates.append(prose)
                            }
                        }
                        guard prompt.count <= 8000 else { throw PhoneAgentError.tooLarge }
                        if thread.model == "apple" {
                            return try await self.onDevice.run(.standaloneAnswer(question: prompt), transcript: thread.log.turns)
                        }
                        guard let model = DownloadableModel.catalog.first(where: { $0.id == thread.model }) else { throw DownloadedModelError.notInstalled }
                        return try await self.downloadedModels.respond(model: model, question: prompt, turns: thread.log.turns)
                    }, working: { [weak self] text in
                        guard let self, self.phoneGeneration == generation, self.phoneTurnIDs[threadID] == turnID else { return }
                        self.phoneProgress[threadID] = text
                    })
                } else if let key {
                    // The account was checked before sending; the workspace
                    // itself refuses writes for a thread whose account changed.
                    reply = try await self.phoneCloudAnswer(providerID: providerID, model: thread.model, key: key, messages: asked(question),
                                                            system: self.phoneSystemPrompt(addons: addonInstructions), looks: looks) { [weak self] text in
                        guard let self, self.phoneGeneration == generation, self.phoneTurnIDs[threadID] == turnID else { return }
                        updates.append(text)
                    }
                } else {
                    let all = await PhoneAttachmentAccess.attached(asked(question), seesPictures: false, bytes: PhoneAttachmentAccess.onDeviceBytes, looks: await looks())
                    let turns = LocalChatLog(messages: Array(all.dropLast())).turns
                    let words = all.last?.modelText ?? question
                    if thread.model == "apple" {
                        reply = try await self.onDevice.run(.standaloneAnswer(question: words), transcript: turns)
                    } else if let model = DownloadableModel.catalog.first(where: { $0.id == thread.model }) {
                        reply = try await self.downloadedModels.respond(model: model, question: words, turns: turns)
                    } else { throw DownloadedModelError.notInstalled }
                }
                guard !Task.isCancelled, self.isPhoneWorkspace, self.phoneGeneration == generation, self.phoneTurnIDs[threadID] == turnID else { return }
                updates.flush()
                self.editPhoneWorkspace { $0.append(.init(role: .assistant, text: reply), to: threadID, account: account, authorizedAccounts: authorizedAccounts) }
            } catch {
                guard !Task.isCancelled, self.phoneGeneration == generation, self.phoneTurnIDs[threadID] == turnID else { return }
                updates.flush()
                // Keep what the model had already said; the alert explains the cut.
                if let partial = self.state.streaming[threadID], !partial.isEmpty {
                    self.editPhoneWorkspace { $0.append(.init(role: .assistant, text: partial), to: threadID, account: account, authorizedAccounts: authorizedAccounts) }
                }
                self.actionError = error.localizedDescription
            }
        }
        publishPhoneWorkspace()
        return true
    }

    /// Every state publish, from the paired stream or This iPhone, lets a
    /// waiting voice turn speak the settled reply. Keyed on the cursor before,
    /// which This iPhone never sets, so its replies were shown but never spoken.
    private(set) var state = Session.freshState() {
        didSet { voice.observed(state: state) }
    }
    /// The live stream's pending runtime frames; see `run()`.
    @ObservationIgnored private var streamUpdates: StreamUpdateBatcher<StreamFrame>?

    /// An all-subscriptions episode already in progress when the app
    /// connects or launches shows its one notice too, still once per id.
    private func refreshPayPerUse(using client: CompanionClient) {
        let connectionID = client.connection.id
        Task { [weak self] in
            let loaded = try? await client.currentPayPerUse()
            guard let self, let episode = loaded ?? nil, self.client?.connection.id == connectionID else { return }
            self.state.apply(.payPerUse(episode))
            UserDefaults.standard.set(self.state.payPerUseShown.json, forKey: PrefKey.payPerUseShown)
        }
    }
    private(set) var connection: Connection?
    private(set) var connections: [Connection] = []
    /// Whether the live pairing may administer the workspace — see
    /// `Connection.canAdminister`. Views hide owner-only controls when this
    /// is false rather than offer buttons the server would answer 403 to.
    var canAdminister: Bool { connection?.canAdminister ?? false }
    private var computerStatus: Status = .unpaired
    /// Connection state belongs to the computer workspace, never the phone runtime.
    private(set) var status: Status {
        get { isPhoneWorkspace ? .live : computerStatus }
        set { computerStatus = newValue }
    }
    /// Why the selected computer is not live, classified for the Computers
    /// screen. Cleared the moment a stream says hello.
    private(set) var connectionProblem: ComputerConnectionProblem?

    var linkStatus: ComputerLinkStatus? {
        switch status {
        case .unpaired: return nil
        case .connecting: return connectionProblem.map(ComputerLinkStatus.failed) ?? .connecting
        case .live:
            let route = client?.connection.activeEndpoint ?? connection?.activeEndpoint
            return .connected(route?.kind ?? connection.map { CompanionEndpoint.inferredDirectKind($0.host) })
        case .unauthorized: return .failed(.needsPairing)
        case let .offline(message): return .failed(connectionProblem ?? .other(message))
        }
    }
    /// Apple Intelligence on this phone: the quick actions and offline
    /// answers. Never used to route a message away from the computer.
    private(set) var onDevice = OnDeviceIntelligence(model: SystemOnDeviceModel())
    private(set) var onDeviceAvailability: OnDeviceAvailability = .unavailable(.unsupported)
    /// Messages written while the computer was unreachable, sent in order
    /// when it answers again.
    private(set) var outbox = Outbox()
    private var outboxStore: OutboxStore? = OutboxStore.applicationSupport()
    private var drainingOutbox = false
    /// Replies written on this phone. Local only: never sent to the
    /// computer, never shown to bots, gone when the app quits.
    private(set) var localAnswers: [String: [LocalAnswer]] = [:]
    /// A standalone conversation with Apple Intelligence on this phone,
    /// reachable before any computer is paired. Local only, persisted across
    /// launches; never sent to a computer or shown to bots.
    let downloadedModels = DownloadedModels()
    /// Hands-free voice mode, owned here so it survives leaving the chat.
    /// One bot at a time; switching chats rebinds it, the X turns it off.
    let voice = VoiceConversation()
    var localModelID = UserDefaults.standard.string(forKey: "standaloneLocalModel") ?? "apple" {
        didSet { UserDefaults.standard.set(localModelID, forKey: "standaloneLocalModel") }
    }
    private(set) var localChatLog = LocalChatLog()
    private var localChatStore: LocalChatStore? = LocalChatStore.applicationSupport()
    private(set) var localChatGenerating = false
    var localChatError: String?
    private var localChatTask: Task<Void, Never>?
    private var localChatGeneration = 0
    /// Transient, user-facing failures from an action they just took.
    var actionError: String?
    /// One exact message the next opened chat should reveal.
    private(set) var focusedMessageId: String?
    private(set) var notificationAuthorization: UNAuthorizationStatus = .notDetermined
    /// Distinguishes a real `.notDetermined` result from the in-memory value
    /// used while notification settings are still loading at launch.
    private(set) var notificationAuthorizationResolved = false
    /// A short-lived desktop handoff waiting for PairingView to present it.
    private(set) var pairingInvite: PairingInvite?
    /// Pairing can be opened while another computer remains connected. The
    /// working session is only replaced after the new credential commits.
    private(set) var pairingRequested = false
    /// Views with sensitive input observe this value so an explicit runtime
    /// disconnect clears the field even when the selected connection itself
    /// has not changed.
    private(set) var credentialEntryResetGeneration = 0

    /// A notification response that should be pushed by the roster's
    /// NavigationStack after the exact detached task has been activated.
    private(set) var notificationChat: Chat?

    /// The chat on screen, so a cold hydration can fetch its full page with
    /// the roster while every other thread gets only a preview tail. Nothing
    /// renders from it, so it stays out of observation.
    @ObservationIgnored var openThreadId: String?

    private var client: CompanionClient?
    /// Ciphertext-only operations survive navigation and transient
    /// disconnects so a retry cannot accidentally reseal the same value with
    /// a different HPKE operation id. Nothing here is persisted to disk.
    private var preparedPhoneCredentials: [String: PreparedPhoneCredential] = [:]
    /// The device token, kept in memory so the client can be rebuilt when the
    /// dial moves to another stored host. The keychain remains the only place
    /// it is persisted.
    private var token: String?
    /// Which of the connection's stored hosts the next attempt dials. The
    /// walk advances on address-shaped failures and the winner is promoted —
    /// and persisted — when a stream goes live.
    private var rotation = CandidateRotation(hosts: [])
    private var streamTask: Task<Void, Never>?
    /// Best-effort authenticated route refresh started by the latest live SSE
    /// hello. Kept separate so endpoint discovery never stalls event delivery.
    private var endpointRefreshTask: Task<Void, Never>?
    private var workspaceRefreshTask: Task<Void, Never>?

    /// Read-only mirrors of what the desktop shows around a conversation;
    /// see `Workspace.swift`. Each stays at its empty value on a computer
    /// that predates it.
    private(set) var godMode = false
    /// The person's own name from the computer's profile, kept on this iPhone
    /// so the Home avatar shows their initials on the phone workspace too.
    private(set) var profileName = UserDefaults.standard.string(forKey: "atomic.profileName") ?? ""
    private(set) var modelClasses: ModelClassLookup?
    private(set) var instances: [Instance] = []
    private(set) var linkedRepos: [LinkedRepo] = []
    /// Identifies the task currently stored in `streamTask`. A cancelled task
    /// can finish after its replacement starts; its cleanup must not clear
    /// the replacement's handle.
    private var streamGeneration = 0
    private var reconnectDelay: UInt64 = 0
    /// Restarts the walk the moment the phone changes network. Created on
    /// the first `connect()`, so previews and tests never start a monitor.
    private var pathWatcher: NetworkPathWatcher?
    /// How many computer panels are open. A count rather than a flag: the
    /// panel can be pushed twice in a navigation stack, and the last one to
    /// close is the one that should turn screens back off.
    private var screenWatchers = 0
    /// Authenticated avatar bytes shared by roster, header, group and task
    /// surfaces. Both entry count and byte cost are bounded because one valid
    /// uploaded image may be 10 MB.
    private let avatarCache: NSCache<NSString, NSData> = {
        let cache = NSCache<NSString, NSData>()
        cache.countLimit = 64
        cache.totalCostLimit = 32 * 1_024 * 1_024
        return cache
    }()
    /// Concurrent first renders share one download. The id prevents an old
    /// request finishing after sign-out from removing a newer pairing's task
    /// for the same attachment path.
    private var avatarFetches: [String: (id: UUID, task: Task<Data?, Never>)] = [:]
    private var avatarCacheGeneration = 0
    /// Full image bytes are already fetched to draw a thumbnail. Keep a small,
    /// cost-bounded window so tapping that thumbnail opens immediately instead
    /// of downloading the same image twice.
    private let attachmentCache: NSCache<NSString, CachedAttachmentDownload> = {
        let cache = NSCache<NSString, CachedAttachmentDownload>()
        cache.countLimit = 12
        cache.totalCostLimit = 32 * 1_024 * 1_024
        return cache
    }()
    private var attachmentCacheGeneration = 0
    /// An ambiguous network failure may happen after the server accepted a
    /// message. Reusing this id for the exact same retained draft makes Retry
    /// idempotent instead of sending the attachment twice.
    private var attachmentSendIDs: [AttachmentDraftKey: String] = [:]
    /// A saved connection exists, but its token could not be read yet. Keeps
    /// "the keychain is locked" from being mistaken for "not paired".
    private var restorePending = false
    /// A notification can cold-launch the app before protected Keychain data
    /// is available. Retain the last explicitly tapped destination until the
    /// paired client can be rebuilt after unlock.
    private var pendingNotification: NotificationTarget?

    /// The exact route the current client will use for a credential write.
    var phoneCredentialTransportIsProtected: Bool {
        client?.connection.activeEndpoint?.protectsCredentials == true
    }

    private struct AttachmentDraftKey: Hashable {
        let destination: MessageDestination
        let text: String
        let attachmentIDs: [UUID]
    }

    private var registry = CompanionConnectionRegistry()
    // MARK: - Pairing

    init() {
        Self.removeStaleFilePreviews()
        _ = NotificationCoordinator.shared
        NotificationCoordinator.shared.responseHandler = { [weak self] target in
            Task { @MainActor in await self?.openNotification(target) }
        }
#if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        var skipsPairingRestoreForLocalChatFixture = false
        // UI tests share one simulator: start each preview on this iPhone
        // unless the test is checking that the last device is remembered.
        if (arguments.contains("-local-chat-preview") || arguments.contains("-store-preview")),
           !arguments.contains("-keep-last-workspace") {
            UserDefaults.standard.removeObject(forKey: DeviceSwitcher.lastWorkspaceIsPhoneKey)
        }
        if arguments.contains("-local-chat-preview") {
            if arguments.contains("-activity-preference-reset") {
                UserDefaults.standard.removeObject(forKey: PrefKey.activityDetail)
            }
            UserDefaults.standard.set("local", forKey: "atomic.phoneChat.provider")
            if arguments.contains("-phone-onboarding-reset") {
                UserDefaults.standard.set(false, forKey: "companion.onboarding.welcomeSeen")
            }
            localModelID = "apple"
            // debugSendLocalChatWhileForcedDisabled writes this key straight
            // to UserDefaults.standard, which persists on the simulator past
            // that test's own launch; without resetting it here, every later
            // test in the same run would inherit a disabled composer.
            UserDefaults.standard.set(true, forKey: PrefKey.onDeviceIntelligence)
            if arguments.contains("-local-chat-preview-save-fails") {
                // A plain file stands in for the directory `save()` needs to
                // create, so every save deterministically throws — the same
                // trick LocalChatTests.swift uses at the CompanionCore level,
                // here so Session's own error handling can be put under test.
                let blockerFile = FileManager.default.temporaryDirectory.appendingPathComponent("local-chat-preview-save-fails-blocker")
                try? Data().write(to: blockerFile)
                localChatStore = LocalChatStore(url: blockerFile.appendingPathComponent("local-chat.json"))
            } else {
                let fixtureStore = LocalChatStore(url: FileManager.default.temporaryDirectory.appendingPathComponent("local-chat-preview.json"))
                if arguments.contains("-local-chat-preview-reset") {
                    try? FileManager.default.removeItem(at: fixtureStore.url)
                }
                localChatStore = fixtureStore
            }
            onDevice = OnDeviceIntelligence(model: FixtureOnDeviceModel(available: !arguments.contains("-local-chat-preview-unavailable")))
            // A simulator can carry real pairing state from earlier manual
            // use; without this, that state would silently route past
            // .unpairedHome and this fixture's own tests would have nothing
            // to open. -store-preview below opts into a paired fixture
            // instead when both arguments are given, and already returns
            // before restore() runs.
            skipsPairingRestoreForLocalChatFixture = !arguments.contains("-store-preview") && !arguments.contains("-computer-switcher-preview")
        }
        if (arguments.contains("-store-preview") || arguments.contains("-computer-switcher-preview")),
           let url = Bundle.main.url(
               forResource: arguments.contains("-checkin-preview") ? "CheckInPreview" : arguments.contains("-images-preview") ? "ImagePreview" : arguments.contains("-selection-preview") ? "SelectionPreview" : (arguments.contains("-threads-preview") ? "ThreadPreview" : "StorePreview"),
               withExtension: "json"
           ),
           let data = try? Data(contentsOf: url),
           let fleet = try? JSONDecoder().decode(Fleet.self, from: data) {
            let preview = Connection(
                id: "preview-current",
                name: "Milind’s MacBook Pro",
                host: "preview.tailnet.ts.net",
                port: 8810
            )
            connection = preview
            if arguments.contains("-computer-switcher-preview") {
                let other = Connection(
                    id: "preview-other",
                    name: "MacBook Air",
                    host: "air.tailnet.ts.net",
                    port: 8810
                )
                registry = CompanionConnectionRegistry(
                    connections: [preview, other],
                    activeConnectionID: preview.id
                )
                connections = registry.connections
            } else {
                connections = [preview]
            }
            if arguments.contains("-images-preview") {
                let config = URLSessionConfiguration.ephemeral
                config.protocolClasses = [ImagePreviewProtocol.self]
                client = CompanionClient(connection: preview, token: "image-fixture-token", session: URLSession(configuration: config))
            }
            outboxStore = nil
            localChatStore = nil
            state.hydrate(fleet)
            if arguments.contains("-threads-preview"),
               let pagesURL = Bundle.main.url(forResource: "ThreadPreviewPages", withExtension: "json"),
               let pagesData = try? Data(contentsOf: pagesURL),
               let pages = try? JSONDecoder().decode([String: ThreadPage].self, from: pagesData) {
                for (threadID, page) in pages { state.merge(page, intoThread: threadID) }
            }
            if arguments.contains("-queued-preview") {
                // Test fixture: held words on the busy preview bots, so the
                // queue, its Steer control and the compact chip can be
                // screenshotted without a computer.
                let held = [
                    "Also check the pricing page on mobile",
                    "Use the darker hero image instead",
                    "Then push a preview build",
                ]
                for threadId in ["preview-thread-chibi", "preview-thread-forge"] {
                    for (index, text) in held.enumerated() {
                        state.rememberQueued(QueuedSend(queueId: "preview-q\(index)", text: text), threadId: threadId)
                    }
                }
            }
            if arguments.contains("-activity-preview") {
                let json = #"{"id":"activity-preview","role":"bot","kind":"activity","at":1789088641000,"parentId":"preview-gmail-reply","tool":{"name":"Inspect the workspace and verify a long wrapped activity description remains readable without an oval background","ok":true}}"#
                if let message = try? JSONDecoder().decode(Message.self, from: Data(json.utf8)) {
                    state.messages["preview-gmail", default: []].append(message)
                    state.activeLeafIds["preview-gmail"] = message.id
                    state.reasoning["preview-gmail"] = "Background reasoning preview"
                }
            }
            status = .live
            return
        }
#endif
        outbox = outboxStore?.load() ?? Outbox()
        localChatLog = localChatStore?.load() ?? LocalChatLog()
#if DEBUG
        if skipsPairingRestoreForLocalChatFixture {
            Task { await refreshNotificationAuthorization() }
            return
        }
#endif
        restore()
        // Open on whichever device was used last. RootView keeps the same
        // key; activating here, before the first `connect()`, means a launch
        // on This iPhone never opens a computer stream behind the phone's
        // chats. A missing key means This iPhone, RootView's default too.
        if Self.lastWorkspaceWasPhone(), !pairingRequested { activatePhoneWorkspace() }
        Task { await refreshNotificationAuthorization() }
    }

    static func lastWorkspaceWasPhone(_ defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: DeviceSwitcher.lastWorkspaceIsPhoneKey) as? Bool ?? true
    }

    /// Rebuild the selected connection at launch, migrating the previous
    /// single-computer record the first time a multi-computer build runs.
    ///
    /// Three outcomes, and keeping them apart is the whole point. No saved
    /// connection: stay unpaired. A saved connection whose token reads back:
    /// connect. A saved connection whose token cannot be read *yet* — the
    /// locked keychain before a phone's first unlock after reboot, which is
    /// when iOS is most likely to have launched us in the background — hold
    /// on to it and try again. Only the middle case is a real pairing, and
    /// only the first should ever send someone back to the pairing screen.
    private func restore() {
        restorePending = false
        registry = OpenMausSharedConnectionStore.loadRegistry()
        connections = registry.connections
        // The Share extension can target any saved computer, not only the
        // one active at launch. Move every inactive pre-extension token into
        // the shared Keychain group now; the active token is read below so
        // its locked/error state can still drive the visible connection UI.
        for saved in registry.connections where saved.id != registry.activeConnectionID {
            _ = try? Keychain.token(for: saved.id)
        }
        restoreSelectedConnection()
    }

    /// Find the first selected pairing whose Keychain token still exists.
    /// A missing token is a genuinely unusable saved record; a locked
    /// Keychain is temporary and must leave the record untouched.
    private func restoreSelectedConnection() {
        guard let saved = registry.activeConnection else {
            clearActiveConnection()
            return
        }

        let stored: String?
        do {
            stored = try Keychain.token(for: saved.id)
        } catch {
            // Keep the connection and say why. `.offline` rather than
            // `.unpaired` matters: the latter is what puts PairingView on
            // screen, and asking for a new code is the one recovery that
            // costs a walk to the computer.
            connection = saved
            restorePending = true
            status = .offline(
                (error as? KeychainError)?.isLocked == true
                    ? "Unlock this device to reach your computer."
                    : error.localizedDescription
            )
            return
        }
        guard let stored else {
            registry.remove(id: saved.id)
            persistRegistry()
            connections = registry.connections
            restoreSelectedConnection()
            return
        }

        configureActiveConnection(saved, token: stored)
    }

    /// Redeem a one-time pairing credential. On success the device token goes
    /// to the keychain and the connection to defaults — deliberately apart,
    /// so the thing that gets backed up is never the credential.
    func pair(
        with connection: Connection,
        credential: String,
        deviceName: String,
        pairRequestId: String
    ) async throws {
        var invited = connection
        // QR invites already carry this policy. Manual entry reaches the
        // session as a parsed Connection, so establish the same consent
        // boundary here before any health probe or credential redemption.
        if invited.allowedRouteKinds == nil {
            invited.establishRoutePolicyFromInvite()
        }
        // A 12-character code pairs with a server directly (its own sessions,
        // a bearer with the code's scopes); anything else is the companion's.
        if let code = PairingInvite.normalizedServerCode(credential) {
            // Reachability first, on the public descriptor: a wrong address
            // then fails as an address problem rather than a code problem,
            // and no attempt is spent against the server's lockout.
            try await Self.confirmServer(at: invited)
            let paired = try await CompanionClient.pairWithServer(
                connection: invited,
                code: code,
                label: deviceName,
                attemptId: pairRequestId
            )
            var stored = invited
            if !paired.environment.label.isEmpty { stored.name = paired.environment.label }
            stored.serverEnvironmentId = paired.environment.environmentId
            stored.serverScopes = paired.session.scopes
            stored.companionDeviceId = nil
            if let existing = registry.matchingConnection(for: stored) {
                stored.id = existing.id
            }
            try commitPairing(stored, token: paired.token)
            return
        }
        let outcome = try await CompanionClient.pairFirstReachable(
            connection: invited,
            credential: credential,
            deviceName: deviceName,
            pairRequestId: pairRequestId
        )
        let paired = outcome.response
        // prefer the name the computer calls itself over the Bonjour label
        var stored = outcome.connection
        if !paired.serverName.isEmpty { stored.name = paired.serverName }
        stored.workspaceName = ComputerNaming.cleaned(paired.workspaceName)
        stored.computerName = ComputerNaming.cleaned(paired.computerName) ?? stored.computerName
        stored.tailnetHostName = ComputerNaming.cleaned(paired.tailnetHostName) ?? stored.tailnetHostName
        stored.tailnetAddress = TailnetAddress.cleaned(paired.tailnetAddress) ?? stored.tailnetAddress
        stored.companionDeviceId = paired.device.id
        // The computer knows every address it answers on, but redemption may
        // not widen the explicit route consent carried by the invite.
        stored.applyPairingAdvertisement(hosts: paired.hosts, endpoints: paired.endpoints)
        let winner = outcome.connection.activeEndpoint ?? CompanionEndpoint.direct(
            host: outcome.connection.host,
            port: outcome.connection.port,
            priority: 10_000
        )
        if let winner { stored.promote(winner) }
        if stored.endpoints?.isEmpty != false {
            stored.hosts = Array(stored.orderedHosts.prefix(8))
        }
        if let existing = registry.matchingConnection(for: stored) {
            stored.id = existing.id
        }
        try commitPairing(stored, token: paired.token, winner: winner)
    }

    /// The device token goes to the keychain and the connection to defaults —
    /// deliberately apart, so the thing that gets backed up is never the
    /// credential. Shared by companion and server pairing; `winner` is the
    /// route that answered, which a server pairing (one route) has no use for.
    private func commitPairing(_ stored: Connection, token: String, winner: CompanionEndpoint? = nil) throws {
        try Keychain.save(token, for: stored.id)
        let firstPairing = registry.connections.isEmpty
        var updatedRegistry = registry
        updatedRegistry.upsert(stored)
        // Write the first-pair education marker before making the connection
        // restorable. If the process stops between these writes, an orphan
        // marker is harmless while unpaired; the reverse order could restore
        // a pairing which permanently skipped this step.
        // RootView may not have received iOS's notification status yet, and
        // the app may be relaunched before that asynchronous lookup finishes.
        CompanionPairingCommitSequence.persist {
            if firstPairing {
                UserDefaults.standard.set(
                    true,
                    forKey: CompanionOnboardingPreferences.pendingNotificationOnboardingKey
                )
            }
        } saveConnection: {
            OpenMausSharedConnectionStore.saveRegistry(updatedRegistry)
        }

        stopActiveRuntime()
        pairingInvite = CompanionPairingInvitePolicy.nextInvite(
            current: pairingInvite,
            after: .pairingSucceeded
        )
        pairingRequested = false
        registry = updatedRegistry
        connections = registry.connections
        self.connection = stored
        self.token = token
        let liveRoutes = winner.map { route in
            [route] + stored.orderedEndpoints.filter { $0.url != route.url }
        } ?? stored.orderedEndpoints
        self.rotation = CandidateRotation(endpoints: liveRoutes)
        self.client = CompanionClient(
            connection: winner.map(stored.dialing) ?? stored,
            token: token
        )
        self.state = Session.freshState()
        // A fresh pairing settles any restore that was still waiting on the
        // keychain — the token is in hand, so there is nothing left to retry.
        restorePending = false
        connect()
    }

    /// `GET /.well-known/openmausbot/environment` on a server about to be
    /// paired. Nothing there means this address is not a server; the message
    /// names the address, since that is what the person can fix. Any other
    /// answer — unreachable, a gateway error — is passed through as it is.
    private static func confirmServer(at connection: Connection) async throws {
        let probe = CompanionClient(
            connection: connection,
            token: nil,
            requestTimeout: max(8, connection.activeEndpoint?.healthProbeTimeout ?? 8)
        )
        do {
            _ = try await probe.environment()
        } catch APIError.status(404, _) {
            throw APIError.transport(
                "\(connection.displayAddress) isn't an Atomic server. Check the address and try again."
            )
        }
    }

    func receivePairingURL(_ url: URL) {
        guard let invite = PairingInvite.parse(url) else {
            actionError = "That pairing invitation is not valid. Start pairing again on your computer."
            return
        }
        pairingInvite = CompanionPairingInvitePolicy.nextInvite(
            current: pairingInvite,
            after: .received(invite)
        )
        pairingRequested = true
    }

    func beginPairing() {
        stopPhoneTurns()
        isPhoneWorkspace = false
        pairingRequested = true
    }

    func endPairing() {
        pairingRequested = false
        consumePairingInvite()
    }

    func consumePairingInvite() {
        pairingInvite = CompanionPairingInvitePolicy.nextInvite(
            current: pairingInvite,
            after: .consumed
        )
    }

    func switchComputer(to id: String) {
#if DEBUG
        if isPhoneWorkspace, ProcessInfo.processInfo.arguments.contains("-store-preview"), phonePreviousConnection?.id == id {
            stopPhoneTurns()
            isPhoneWorkspace = false
            connection = phonePreviousConnection
            if ProcessInfo.processInfo.arguments.contains("-images-preview"), let connection {
                let config = URLSessionConfiguration.ephemeral
                config.protocolClasses = [ImagePreviewProtocol.self]
                client = CompanionClient(connection: connection, token: "image-fixture-token", session: URLSession(configuration: config))
            }
            state = phonePreviousState ?? CompanionState()
            status = .live
            return
        }
#endif
        guard let saved = registry.connection(id: id) else { return }
        if connection?.id == id {
            restartStream()
            connect()
            return
        }

        let stored: String?
        do {
            stored = try Keychain.token(for: id)
        } catch {
            actionError = (error as? KeychainError)?.isLocked == true
                ? "Unlock this device, then try switching computers again."
                : error.localizedDescription
            return
        }
        guard let stored else {
            actionError = "This saved connection is no longer available on this device. Remove it and pair again."
            return
        }

        stopActiveRuntime()
        registry.select(id: id)
        persistRegistry()
        connections = registry.connections
        configureActiveConnection(saved, token: stored)
        connect()
    }

    /// Try the selected computer again now, without waiting out the backoff.
    func retryConnection() {
        guard client != nil || restorePending else { return }
        streamTask?.cancel()
        streamTask = nil
        reconnectDelay = 0
        connectionProblem = nil
        if client != nil { status = .connecting }
        connect()
    }

    func renameComputer(id: String, to name: String) {
        guard let renamed = registry.rename(id: id, to: name) else { return }
        persistRegistry()
        connections = registry.connections
        if connection?.id == id { connection = renamed }
    }

    func forgetConnection(id: String) {
        guard let forgotten = registry.connection(id: id) else { return }
        let wasActive = registry.activeConnectionID == id
        // A server session is ended on the server too, best effort: the
        // bearer is discarded locally either way.
        if forgotten.pairedWithServer, let token = try? Keychain.token(for: id) {
            let client = CompanionClient(connection: forgotten, token: token)
            Task.detached { try? await client.logout() }
        }
        // On This iPhone the computer runtime is already stopped and `state`
        // holds the phone's chats. Forgetting a computer from the Devices
        // sheet must not wipe that state or reconnect another computer:
        // that was the "This iPhone reverts" bug.
        let onPhone = isPhoneWorkspace
        if wasActive, !onPhone { stopActiveRuntime() }
        preparedPhoneCredentials = preparedPhoneCredentials.filter { $0.value.connectionID != id }
        Keychain.remove(id)
        registry.remove(id: id)
        persistRegistry()
        connections = registry.connections
        outbox.removeAll(connectionID: id)
        saveOutbox()
        if onPhone {
            if phonePreviousConnection?.id == id {
                phonePreviousConnection = nil
                phonePreviousState = nil
            }
            if connections.isEmpty {
                UserDefaults.standard.removeObject(
                    forKey: CompanionOnboardingPreferences.pendingNotificationOnboardingKey
                )
            }
            return
        }
        guard wasActive else { return }

        connection = nil
        client = nil
        token = nil
        rotation = CandidateRotation(hosts: [])
        state = Session.freshState()
        resetAvatarCache()
        NotificationCoordinator.shared.setBadge(0)
        restoreSelectedConnection()
        if connection != nil { connect() }
        if connections.isEmpty {
            UserDefaults.standard.removeObject(
                forKey: CompanionOnboardingPreferences.pendingNotificationOnboardingKey
            )
        }
    }

    /// Compatibility for the existing revoked-pairing and detail actions:
    /// sign out now means remove only the selected computer.
    func signOut() {
        guard let id = connection?.id ?? registry.activeConnectionID else {
            clearActiveConnection()
            return
        }
        forgetConnection(id: id)
    }

    private func clearActiveConnection() {
        resetCredentialEntry()
        streamTask?.cancel()
        streamTask = nil
        endpointRefreshTask?.cancel()
        endpointRefreshTask = nil
        workspaceRefreshTask?.cancel()
        workspaceRefreshTask = nil
        godMode = false
        modelClasses = nil
        instances = []
        linkedRepos = []
        restorePending = false
        pendingNotification = nil
        pairingInvite = CompanionPairingInvitePolicy.nextInvite(
            current: pairingInvite,
            after: .signedOut
        )
        pairingRequested = false
        connection = nil
        client = nil
        token = nil
        rotation = CandidateRotation(hosts: [])
        state = Session.freshState()
        resetAvatarCache()
        resetAttachmentCache()
        attachmentSendIDs.removeAll()
        NotificationCoordinator.shared.setBadge(0)
        status = .unpaired
    }

    private func configureActiveConnection(_ saved: Connection, token stored: String) {
        stopPhoneTurns()
        isPhoneWorkspace = false
        connectionProblem = nil
        connection = saved
        token = stored
        // New connections honor the desktop's transport policy. Automatic
        // walking is credential-safe: protected routes stay protected, while
        // a legacy/local route is only tried when it was the exact saved route.
        rotation = CandidateRotation(endpoints: saved.orderedEndpoints)
        let first = rotation.currentEndpoint.map(saved.dialing) ?? saved
        client = CompanionClient(connection: first, token: stored)
        status = .connecting
    }

    private func stopActiveRuntime() {
        resetCredentialEntry()
        streamGeneration += 1
        streamTask?.cancel()
        streamTask = nil
        endpointRefreshTask?.cancel()
        endpointRefreshTask = nil
        restorePending = false
        endLinger()
        pendingNotification = nil
        screenWatchers = 0
        client = nil
        token = nil
        state = Session.freshState()
        resetAvatarCache()
        resetAttachmentCache()
        attachmentSendIDs.removeAll()
        localAnswers.removeAll()
        drainingOutbox = false
        NotificationCoordinator.shared.setBadge(0)
    }

    private func persistRegistry() {
        OpenMausSharedConnectionStore.saveRegistry(registry)
    }

    private func persistActiveConnection(_ updated: Connection) {
        registry.upsert(updated, makeActive: false)
        connection = registry.connection(id: updated.id) ?? updated
        connections = registry.connections
        persistRegistry()
    }

    // MARK: - Lifecycle

    /// Called when the app comes to the front, and once at launch.
    func connect() {
        showPocketChibiTalk()
        guard !isPhoneWorkspace else { return }
        isBackgrounded = false
        Task { await refreshOnDeviceAvailability() }
        startPathWatcherIfNeeded()
        // A restore that found the keychain locked left `client` nil on
        // purpose. Coming to the front is the moment worth retrying on: the
        // app is on screen, so the phone is in someone's hand and unlocked.
        if client == nil, restorePending { restore() }
        if client != nil, let pendingNotification {
            self.pendingNotification = nil
            Task { [weak self] in await self?.openNotification(pendingNotification) }
        }
        // back before the grace period ran out: keep the stream, drop the task
        endLinger()
        guard client != nil, streamTask == nil else { return }
        reconnectDelay = 0
        streamGeneration += 1
        let generation = streamGeneration
        streamTask = Task { [weak self] in
            guard let self else { return }
            await self.run()
            guard self.streamGeneration == generation else { return }
            self.streamTask = nil
        }
    }

    private func startPathWatcherIfNeeded() {
        guard pathWatcher == nil else { return }
        let watcher = NetworkPathWatcher { [weak self] in self?.networkChanged() }
        pathWatcher = watcher
        watcher.start()
    }

    /// The phone joined or left a network, or Tailscale's tunnel came up or
    /// went down. Start the route walk over from the preferred route and dial
    /// now instead of on the next backoff tick: a route that failed while
    /// driving (Tailscale off) can work the second the tunnel returns, and a
    /// live stream on an interface that just vanished is already dead.
    private func networkChanged() {
        guard let connection, let token, client != nil, status != .unauthorized else { return }
        log.info("network changed; restarting the route walk")
        rotation = CandidateRotation(endpoints: connection.orderedEndpoints)
        let first = rotation.currentEndpoint.map(connection.dialing) ?? connection
        client = CompanionClient(connection: first, token: token)
        reconnectDelay = 0
        if streamTask != nil {
            restartStream()
        } else if UIApplication.shared.applicationState == .active {
            connect()
        }
    }

    /// Pull-to-refresh: reopen the stream, and hold the control open until
    /// the connection has actually settled one way or the other.
    ///
    /// `connect()` returns the moment the task is spawned, so a `refreshable`
    /// that only calls it snaps the spinner shut before a single byte has
    /// arrived — the gesture reads as "nothing happened", on precisely the
    /// occasion it exists for. Waiting for `status` to leave `.connecting`
    /// makes the spinner mean what it appears to mean; the deadline is there
    /// so a network that never answers still gives the control back.
    func refresh() async {
        if isPhoneWorkspace { publishPhoneWorkspace(); await refreshPhoneModels(); return }
        restartStream()
        connect()
        let deadline = Date().addingTimeInterval(10)
        while status == .connecting, !Task.isCancelled, Date() < deadline {
            try? await Task.sleep(nanoseconds: 120_000_000)
        }
    }

    /// Ask the harness to include this bot's computer in the stream, for as
    /// long as something is showing it.
    ///
    /// This costs a reconnect, which is the right trade: the alternative is
    /// a base64 desktop capture arriving every few seconds for the whole
    /// session, including on cellular, whether or not anyone is looking.
    /// The reconnect resumes from the cursor, so nothing is missed.
    func watchScreen(of botId: String) {
        screenWatchers += 1
        if screenWatchers == 1 { restartStream() }
    }

    func stopWatchingScreen(of botId: String) {
        screenWatchers = max(0, screenWatchers - 1)
        if screenWatchers == 0 {
            state.clearScreen(botId)
            restartStream()
        }
    }

    /// Reopen the stream so its query string matches what we now want. The
    /// cursor survives, so this is a gap, not a reset.
    private func restartStream() {
        guard streamTask != nil else { return }
        streamTask?.cancel()
        streamTask = nil
        connect()
    }

    /// Called when the app leaves the screen. iOS will kill the connection
    /// anyway; dropping it deliberately means the cursor is written down at
    /// a known point instead of wherever the socket happened to die.
    func disconnect() {
        resetCredentialEntry()
        streamTask?.cancel()
        streamTask = nil
        endpointRefreshTask?.cancel()
        endpointRefreshTask = nil
        endLinger()
    }

    private func resetCredentialEntry() {
        credentialEntryResetGeneration &+= 1
    }

    private var lingerTask: UIBackgroundTaskIdentifier = .invalid
    private var lingerSleep: Task<Void, Never>?
    /// True from the moment the app leaves the screen until it comes back.
    /// iOS can suspend background networking before the app's own 25s
    /// grace timer fires, so a stream drop in this window is an expected
    /// side effect of backgrounding, not a real outage — `connect()` on
    /// foreground re-asserts the true connection state regardless.
    private var isBackgrounded = false

    /// Leaving the screen: keep the stream alive for the grace period iOS
    /// allows (~30 s) rather than cutting it at once, so an approval that
    /// lands right after you swipe home still reaches the Live Activity and
    /// the island. After that, iOS suspends us anyway; disconnect cleanly so
    /// the cursor is written down at a known point.
    func linger() {
        isBackgrounded = true
        guard streamTask != nil, lingerTask == .invalid else { disconnect(); return }
        // A previous request can leave a sleeper behind when iOS refuses the
        // background assertion. Never let it outlive the assertion it belongs
        // to or disconnect a later linger window.
        lingerSleep?.cancel()
        lingerSleep = nil
        let task = UIApplication.shared.beginBackgroundTask(withName: "companion.linger") { [weak self] in
            // time is up before our own timer — the system wants us gone now
            self?.disconnect()
        }
        guard task != .invalid else { disconnect(); return }
        lingerTask = task
        lingerSleep = Task { [weak self] in
            try? await Task.sleep(for: .seconds(25))
            guard !Task.isCancelled, let self, self.lingerTask != .invalid else { return }
            self.disconnect()
        }
    }

    private func endLinger() {
        lingerSleep?.cancel()
        lingerSleep = nil
        guard lingerTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(lingerTask)
        lingerTask = .invalid
    }

    private func run() async {
        let generation = streamGeneration
        let isCurrent = { !Task.isCancelled && !self.isPhoneWorkspace && self.streamGeneration == generation }
        while isCurrent() {
            guard let client else { return }
            // Runtime events (text deltas, item updates, turn state) arrive in
            // bursts of dozens within a few milliseconds while a bot works.
            // Each one republished the whole workspace state and the badge;
            // folding a burst into one publication per 50 ms is what keeps
            // the chat from falling behind the computer.
            let updates = StreamUpdateBatcher<StreamFrame> { [weak self] frames in
                guard let self, self.streamGeneration == generation, !self.isPhoneWorkspace,
                      self.streamTask?.isCancelled == false else { return }
                var next = self.state
                for frame in frames {
                    next.apply(frame)
                    next.advance(to: frame.seq)
                }
                self.state = next
                NotificationCoordinator.shared.setBadge(next.unreadCount)
            }
            streamUpdates = updates
            defer { updates.cancel() }
            status = .connecting
            // A server connection first checks it is still the same server.
            // The descriptor is public, so this spends no credential; a
            // changed environment id (the address now belongs to another
            // server, or its data directory was recreated) means "pair
            // again", exactly like a revoked token — the bearer would be
            // refused anyway, and a fresh install must not be shown the old
            // one. Unreachable is not "different": the stream attempt below
            // reports that the usual way.
            if let expected = client.connection.serverEnvironmentId {
                let live = try? await client.environment()
                guard isCurrent() else { return }
                if let live, live.environmentId != expected {
                    log.error("server identity changed: \(expected, privacy: .public) is now \(live.environmentId, privacy: .public)")
                    status = .unauthorized
                    return
                }
            }
            log.info("opening stream, cursor=\(self.state.cursor ?? "none", privacy: .public)")
            do {
                // The stream's own deadline is 90 seconds of silence, far too
                // long to learn that a route is dead. The health check answers
                // within the time that route kind deserves.
                if client.connection.serverEnvironmentId == nil {
                    try await client.checkReachability()
                    guard isCurrent() else { return }
                }
                // The query is fixed when the connection opens, so changing
                // it means a new connection — `restartStream()` cancels this
                // task and starts another. Cancellation is the only exit;
                // breaking out here instead would fall through to the "the
                // harness went away" path and flash a lost-connection banner
                // on what is actually a deliberate reconnect.
                for try await frame in try client.events(since: state.cursor, screens: screenWatchers > 0) {
                    guard isCurrent() else { return }
                    reconnectDelay = 0

                    if case .runtime = frame.frame {
                        updates.append(frame)
                        continue
                    }
                    // Everything else settles pending runtime events first, so
                    // order on the wire is order in the state.
                    updates.flush()

                    if case let .hello(cursor, resumed) = frame.frame {
                        log.info("stream live, resumed=\(resumed, privacy: .public)")
                        // false means the server could not replay the gap —
                        // the one case that costs a full hydrate. Commit the
                        // hello cursor only after that hydrate succeeds: if
                        // the request dies halfway through replay/hydration,
                        // reconnecting must still ask for the missing gap.
                        if !resumed {
                            try await hydrate(using: client)
                            guard isCurrent() else { return }
                            state.resetCursor(cursor)
                        }
                        connectionProblem = nil
                        status = .live
                        drainOutbox()
                        // Remember what actually carried the stream for
                        // display and legacy ordering. Typed routes retain
                        // their explicit security priority next launch.
                        rememberWorkingRoute()
                        refreshConnectionMetadata(using: client)
                        // A resumed stream already has an up-to-date config/
                        // models/instances/repos snapshot — nothing dropped
                        // the gap that would make them stale. Only a fresh
                        // hydrate needs this refetched.
                        if !resumed {
                            refreshWorkspace(using: client, parts: .all)
                        }
                        refreshPayPerUse(using: client)
                        continue
                    }
                    signposter.withIntervalSignpost("CompanionState.apply") {
                        state.apply(frame)
                    }
                    if case .payPerUse = frame.frame {
                        UserDefaults.standard.set(state.payPerUseShown.json, forKey: PrefKey.payPerUseShown)
                    }
                    switch frame.frame {
                    case .config: refreshWorkspace(using: client, parts: [.godMode])
                    case .unknown(kind: "repos"): refreshWorkspace(using: client, parts: [.repos])
                    default: break
                    }
                    if case let .notify(notification) = frame.frame {
                        // The avatar is a round trip to the computer. Fetching
                        // it inline held every frame queued behind it.
                        let seq = frame.seq
                        Task {
                            var avatarBytes: Data?
                            if let avatarUrl = notification.avatarUrl {
                                avatarBytes = await self.avatarData(path: avatarUrl)
                            }
                            guard isCurrent() else { return }
                            await NotificationCoordinator.shared.deliver(
                                notification, sequence: seq, avatarData: avatarBytes)
                        }
                    }
                    NotificationCoordinator.shared.setBadge(state.unreadCount)
                    state.advance(to: frame.seq)
                }
                guard isCurrent() else { return }
                updates.flush()
                // the stream ended without an error — the harness went away
                log.notice("stream ended without an error")
                if !isBackgrounded {
                    connectionProblem = .phoneAccessOffOrAsleep
                    status = .offline("Lost the connection.")
                }
            } catch let error as APIError where error.isUnauthorized {
                guard isCurrent() else { return }
                updates.flush()
                log.error("stream refused: unauthorized")
                connectionProblem = .needsPairing
                status = .unauthorized
                return
            } catch {
                // backgrounding cancels the stream on purpose; that is not a
                // failure to report, and it must not be retried
                if !isCurrent() || error is CancellationError {
                    log.info("stream closed by us")
                    return
                }
                updates.flush()
                log.error("stream failed: \(error.localizedDescription, privacy: .public)")
                // iOS can suspend background networking before `linger()`'s
                // own 25s timer disconnects us deliberately, so this can be a
                // real network error while backgrounded rather than a
                // cancellation. That is not a problem to report: foreground
                // `connect()` will reassert the true state in a moment.
                if isBackgrounded {
                    guard isCurrent() else { return }
                } else {
                    let failedRoute = rotation.currentEndpoint ?? client.connection.activeEndpoint
                    let phoneTailnet = PhoneTailnetState.current()
                    let nameLookup = phoneTailnet == .connected ? await TailnetNameLookup.check(failedRoute) : nil
                    guard isCurrent() else { return }
                    connectionProblem = ComputerConnectionProblem.classify(
                        error,
                        route: failedRoute,
                        phoneTailnet: phoneTailnet,
                        nameLookup: nameLookup
                    )
                    if await healTailnetRename(after: error, route: failedRoute, phoneTailnet: phoneTailnet) {
                        guard isCurrent() else { return }
                        reconnectDelay = 0
                        continue
                    }
                    guard isCurrent() else { return }
                    status = .offline(failureMessage(for: error, phoneTailnet: phoneTailnet, nameLookup: nameLookup))
                }
            }

            guard isCurrent() else { return }
            // 1s, 2s, 4s… to 15s. A phone that woke on a network which is
            // not the laptop's should not hammer it.
            reconnectDelay = reconnectDelay == 0 ? 1 : min(reconnectDelay * 2, 15)
            try? await Task.sleep(nanoseconds: reconnectDelay * 1_000_000_000)
        }
    }

    private func hydrate(using client: CompanionClient) async throws {
        let generation = streamGeneration
        // Notification navigation can refresh while run() continues folding
        // live events. Retry once if that makes the fetched snapshot stale.
        for _ in 0..<2 {
            // Buffered frames are already in the snapshot the server sends;
            // applying them after it would repeat them.
            streamUpdates?.flush()
            let expectedCursor = state.cursor
            // Five trailing messages cover the list's previews: the newest
            // line is often a digest the preview skips. The full 50-message
            // fleet was ~2.3 MB on a real computer.
            let snapshot = try await client.fleetForHydration(messages: 50, previews: 5, openThreadId: openThreadId)
            try Task.checkCancellation()
            guard streamGeneration == generation, self.client?.connection.id == client.connection.id else {
                throw CancellationError()
            }
            // Frames can arrive while the snapshot request is suspended. Publish
            // them before checking its cursor, so a stale snapshot is retried.
            streamUpdates?.flush()
            guard state.hydrate(snapshot.fleet, waitingThreads: snapshot.waitingThreads,
                                previewsOnly: true, ifCursorMatches: expectedCursor) else { continue }
            log.info("hydrated \(snapshot.fleet.bots.count, privacy: .public) bots, \(snapshot.fleet.groups.count, privacy: .public) rooms")
            NotificationCoordinator.shared.setBadge(state.unreadCount)
            return
        }
        throw APIError.status(code: 409, message: "Conversations changed while loading. Please try opening this notification again.")
    }

    // MARK: - Which address to dial

    /// Turn a stream failure into advice a person can act on — and, when the
    /// failure is about the address rather than the pairing, move the dial to
    /// the next stored host so the retry that follows tries somewhere new.
    /// A 401 never reaches here: the unauthorized path returns above, which
    /// is what keeps a token problem from masquerading as an address walk.
    private func failureMessage(
        for error: Error,
        phoneTailnet: PhoneTailnetState? = nil,
        nameLookup: TailnetNameLookup? = nil
    ) -> String {
        guard let connection else { return error.localizedDescription }
        let failed = rotation.currentEndpoint ?? connection.activeEndpoint ??
            CompanionEndpoint.direct(host: connection.host, port: connection.port, priority: 10_000)
        var next: String?
        if let candidate = rotation.advanceEndpoint(after: error), let token {
            client = CompanionClient(connection: connection.dialing(candidate), token: token)
            next = candidate.displayAddress
            log.info("advancing to companion route \(candidate.url, privacy: .public)")
        }
        if let urlError = error as? URLError {
            return ConnectionAdvice.message(
                for: urlError.code,
                route: failed,
                tryingNext: next,
                phoneTailnet: phoneTailnet,
                nameLookup: nameLookup
            )
        }
        if let apiError = error as? APIError,
           case let .status(code, _) = apiError,
           ConnectionAdvice.shouldTryAnotherRoute(after: error) {
            return ConnectionAdvice.message(
                forGatewayStatus: code,
                host: failed?.displayAddress ?? connection.host,
                tryingNext: next
            )
        }
        return error.localizedDescription
    }

    /// The computer's MagicDNS name stopped resolving while this phone is on
    /// the tailnet: most likely the computer was renamed in Tailscale. Its
    /// 100.x address survives a rename, so ask MagicDNS what that address is
    /// called now and move the tailnet route to the new name. The address is
    /// only looked up, never dialed. True when the connection changed.
    private func healTailnetRename(
        after error: Error,
        route: CompanionEndpoint?,
        phoneTailnet: PhoneTailnetState
    ) async -> Bool {
        guard phoneTailnet == .connected,
              route?.kind == .tailnet,
              let urlError = error as? URLError,
              urlError.code == .cannotFindHost || urlError.code == .dnsLookupFailed,
              let current = connection,
              let address = current.tailnetAddress,
              let token
        else { return false }
        guard let name = await TailnetNameResolver.currentName(for: address),
              !Task.isCancelled,
              self.connection?.id == current.id,
              let healed = self.connection?.healingTailnetRename(to: name)
        else { return false }
        log.notice("computer renamed on the tailnet; now dialing \(name, privacy: .public)")
        persistActiveConnection(healed)
        rotation = CandidateRotation(endpoints: healed.orderedEndpoints)
        let first = rotation.currentEndpoint.map(healed.dialing) ?? healed
        client = CompanionClient(connection: first, token: token)
        return true
    }

    /// Persist the route that carried a live stream. Legacy host lists promote
    /// it for the next launch; typed lists keep their explicit policy order.
    private func rememberWorkingRoute() {
        guard let winner = rotation.currentEndpoint, var updated = connection,
              updated.activeEndpoint?.url != winner.url else { return }
        updated.promote(winner)
        persistActiveConnection(updated)
    }

    /// Learn routes enabled after this phone originally paired. The endpoint
    /// response is authenticated with the existing device token and is a
    /// replacement snapshot, but failure is deliberately non-fatal: older
    /// sidecars return 404 and a transient refresh error must not tear down a
    /// perfectly healthy event stream.
    struct WorkspaceParts: OptionSet {
        let rawValue: Int
        static let godMode = WorkspaceParts(rawValue: 1)
        static let models = WorkspaceParts(rawValue: 2)
        static let repos = WorkspaceParts(rawValue: 4)
        static let all: WorkspaceParts = [.godMode, .models, .repos]
    }

    /// Each part fails on its own: an older computer without /api/repos or
    /// /api/model-levels still shows GOD MODE, and the reverse.
    private func refreshWorkspace(using client: CompanionClient, parts: WorkspaceParts) {
        let connectionID = client.connection.id
        let previous = workspaceRefreshTask
        workspaceRefreshTask = Task { [weak self] in
            await previous?.value
            async let config = parts.contains(.godMode) ? try? client.config() : nil
            async let classes = parts.contains(.models) ? try? client.modelClasses() : nil
            async let engines = parts.contains(.models) ? try? client.instances() : nil
            async let repos = parts.contains(.repos) ? try? client.repos() : nil
            let (loadedConfig, loadedClasses, loadedEngines, loadedRepos) = await (config, classes, engines, repos)
            guard let self, !Task.isCancelled, self.client?.connection.id == connectionID else { return }
            if parts.contains(.godMode) { self.godMode = loadedConfig?.godMode?.enabled == true }
            if let name = ComputerNaming.cleaned(loadedConfig?.profile?.name ?? ""), name != self.profileName {
                self.profileName = name
                UserDefaults.standard.set(name, forKey: "atomic.profileName")
            }
            if let loadedClasses { self.modelClasses = ModelClassLookup(report: loadedClasses) }
            if let loadedEngines { self.instances = loadedEngines }
            if let loadedRepos { self.linkedRepos = loadedRepos }
        }
    }

    /// "Mezcal (Med)" for a chat's current model, nil when nothing grades it.
    func modelClassLabel(for chat: Chat) -> String? {
        guard let selection = chat.modelSelection else { return nil }
        if isPhoneWorkspace { return phoneModelClass(selection.model, cloud: selection.instanceId != "on-device").rawValue }
        let driverKind = instances.first { $0.instanceId == selection.instanceId }?.driverKind
        return modelClasses?.chipLabel(driverKind: driverKind, selection: selection)
    }

    /// The model's own name, which the chip's chevron reveals.
    func modelDisplayName(for chat: Chat) -> String? {
        guard let selection = chat.modelSelection else { return nil }
        let instance = instances.first { $0.instanceId == selection.instanceId }
        return instance?.models.options.first { $0.id == selection.model }?.label ?? selection.model
    }

    private func refreshConnectionMetadata(using sourceClient: CompanionClient) {
        // A server has no companion routes to advertise (`/api/companion/*`
        // is the sidecar's); its one address is the one that was paired.
        guard connection?.pairedWithServer != true, let connectionID = connection?.id else { return }
        let workingEndpoint = rotation.currentEndpoint ?? sourceClient.connection.activeEndpoint
        endpointRefreshTask?.cancel()
        endpointRefreshTask = Task { [weak self] in
            do {
                let metadata = try await sourceClient.connectionMetadata()
                try Task.checkCancellation()
                guard let self,
                      self.connection?.id == connectionID,
                      self.client?.connection.baseURL == sourceClient.connection.baseURL,
                      var updated = self.connection
                else { return }

                updated.reconcile(metadata)
                self.persistActiveConnection(updated)

                // Keep the currently live route first until this stream ends.
                // CandidateRotation applies the same no-downgrade policy used
                // by pairing, while the saved connection uses advertised
                // security priorities on the next launch.
                let liveRoutes = workingEndpoint.map { route in
                    [route] + updated.orderedEndpoints.filter { $0.url != route.url }
                } ?? updated.orderedEndpoints
                self.rotation = CandidateRotation(endpoints: liveRoutes)
                log.info("refreshed \(metadata.endpoints.count, privacy: .public) companion routes")
            } catch is CancellationError {
                return
            } catch {
                log.debug("endpoint refresh unavailable: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    /// Replace the stored address by hand, keeping the pairing and its token.
    /// False when the text does not parse as a host or host:port.
    @discardableResult
    func updateAddress(_ text: String) -> Bool {
        guard var updated = connection, let parsed = Connection.parse(text) else { return false }
        guard let endpoint = parsed.activeEndpoint ?? CompanionEndpoint.direct(
            host: parsed.host,
            port: parsed.port,
            priority: 0
        ) else { return false }
        updated.resetRoutePolicy(selecting: endpoint)
        persistActiveConnection(updated)
        rotation = CandidateRotation(endpoints: updated.orderedEndpoints)
        if let token {
            client = CompanionClient(connection: updated.dialing(endpoint), token: token)
        }
        // Dial the new address now rather than on the next backoff tick —
        // someone who just typed an address is watching the banner.
        restartStream()
        connect()
        return true
    }

    // MARK: - Actions
    //
    // Each of these does the thing and lets the event stream deliver the
    // result. Nothing here writes to `state` optimistically: the harness is
    // the source of truth, and a phone that draws its own version of events
    // is a phone that disagrees with the laptop.

    func send(_ text: String, to chat: Chat) async {
        if await answerTimer(text, to: chat) != nil { return }
        if isPhoneWorkspace { _ = sendPhoneMessage(text, threadID: chat.threadId); return }
        let connectionID = client?.connection.id
        var receipt: SendReceipt?
        await perform {
            switch chat {
            case let .bot(bot): receipt = try await $0.send(text: text, toBot: bot.id, threadId: bot.threadId)
            case let .room(room): receipt = try await $0.send(text: text, toRoom: room.id)
            }
        }
        // The receipt describes a queue on the computer this request went
        // to. A machine switched mid-flight has already reset state for the
        // computer now on screen, and that row must not land in it.
        guard client?.connection.id == connectionID else { return }
        rememberQueuedSend(from: receipt, text: text)
    }

    /// Send a composer draft with app-owned attachments. The destination
    /// includes the exact active thread at tap time, so neither a desktop task
    /// switch nor an upload delay can move the message elsewhere. Callers only
    /// clear their draft when this returns true.
    func send(
        text: String,
        attachments: [PendingMessageAttachment],
        to chat: Chat,
        replyToId: String? = nil,
        followUp: BusyFollowUp? = nil
    ) async -> Bool {
        if await answerTimer(text, hasAttachments: !attachments.isEmpty, to: chat) != nil { return true }
        if isPhoneWorkspace { return await sendPhoneMessage(text, attaching: attachments, threadID: chat.threadId) }
        guard let client else {
            actionError = "This computer is offline."
            return false
        }
        let connectionID = client.connection.id
        actionError = nil
        do {
            try AttachmentPolicy.validate(attachments)
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty || !attachments.isEmpty else {
                actionError = "Write a message or attach a file first."
                return false
            }
            if isComputerUnreachable {
                guard attachments.isEmpty else {
                    actionError = "Attachments need your computer. Send them when it's back."
                    return false
                }
                enqueueOffline(text, to: chat.destination, connectionID: connectionID)
                return true
            }

            if attachments.contains(where: { $0.kind == .image }) {
                let capable: Set<String>
                do {
                    capable = try await client.imageCapableInstanceIDs()
                } catch APIError.status(code: 404, message: _) {
                    actionError = "Update Atomic on this computer before sending images."
                    return false
                }
                guard imageSupported(by: chat, capableInstances: capable) else {
                    actionError = imageCompatibilityMessage(for: chat)
                    return false
                }
            }

            let destination = chat.destination
            let draftKey = AttachmentDraftKey(
                destination: destination,
                text: text,
                attachmentIDs: attachments.map(\.id)
            )
            if attachmentSendIDs.count >= 20, attachmentSendIDs[draftKey] == nil {
                attachmentSendIDs.removeAll(keepingCapacity: true)
            }
            let sendID = attachmentSendIDs[draftKey] ?? UUID().uuidString
            attachmentSendIDs[draftKey] = sendID

            let uploaded = try await Self.upload(attachments, with: client)
            let message = SharedMessageComposer.compose(
                instruction: text,
                text: [],
                urls: [],
                attachments: uploaded
            )
            let receipt = try await client.send(text: message, to: destination, sendId: sendID, replyToId: replyToId, followUp: followUp)
            // The send succeeded on the computer it was addressed to, so the
            // draft clears either way. Its queue row belongs to that computer,
            // and must not be drawn on one selected mid-upload.
            if self.client?.connection.id == connectionID {
                rememberQueuedSend(from: receipt, text: text)
            }
            attachmentSendIDs.removeValue(forKey: draftKey)
            actionError = nil
            return true
        } catch is CancellationError {
            return false
        } catch let error as APIError where error.isUnauthorized {
            status = .unauthorized
            actionError = error.localizedDescription
            return false
        } catch APIError.transport where attachments.isEmpty && self.client?.connection.id == connectionID {
            let draftKey = AttachmentDraftKey(destination: chat.destination, text: text, attachmentIDs: [])
            let sendID = attachmentSendIDs.removeValue(forKey: draftKey) ?? UUID().uuidString
            enqueueOffline(text, to: chat.destination, connectionID: connectionID, id: sendID)
            return true
        } catch {
            actionError = error.localizedDescription
            return false
        }
    }

    // MARK: - Offline outbox

    var isComputerUnreachable: Bool {
        guard !isPhoneWorkspace else { return false }
        if case .offline = status { return true }
        return false
    }

    func waitingForComputer(threadId: String) -> [OutboxEntry] {
        guard !isPhoneWorkspace, let id = connection?.id else { return [] }
        return outbox.pending(connectionID: id, threadId: threadId)
    }

    func removeFromOutbox(_ entry: OutboxEntry) {
        outbox.remove(id: entry.id)
        saveOutbox()
    }

    private func enqueueOffline(_ text: String, to destination: MessageDestination, connectionID: String, id: String = UUID().uuidString) {
        outbox.enqueue(text, to: destination, connectionID: connectionID, id: id)
        saveOutbox()
        actionError = nil
    }

    private func saveOutbox() {
        guard let outboxStore else { return }
        do { try outboxStore.save(outbox) } catch {
            log.error("outbox save failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    /// Send what waited for this computer, oldest first. A message the
    /// computer refuses outright (its bot was removed, say) is dropped with
    /// a visible note rather than holding every later one back.
    private func drainOutbox() {
        guard !drainingOutbox, let client else { return }
        let connectionID = client.connection.id
        let waiting = outbox.pending(connectionID: connectionID)
        guard !waiting.isEmpty else { return }
        drainingOutbox = true
        Task { [weak self] in
            guard let self else { return }
            let failure = await Outbox.drain(waiting) { entry in
                guard self.client?.connection.id == connectionID, self.status == .live else {
                    throw CancellationError()
                }
                do {
                    let receipt = try await client.send(text: entry.text, to: entry.destination, sendId: entry.id)
                    if self.client?.connection.id == connectionID {
                        self.rememberQueuedSend(from: receipt, text: entry.text)
                    }
                } catch let APIError.status(code, message) where code != 401 && code != 409 && code != 429 && code < 500 {
                    self.actionError = "A message that waited for your computer wasn't delivered: \(message ?? "error \(code)")"
                } catch let reported as ComputerReportedError where reported.category != .connectivity {
                    // The computer took the request and the model or account
                    // failed. Resending would fail the same way; say so.
                    self.actionError = reported.localizedDescription
                }
            } sent: { entry in
                self.outbox.remove(id: entry.id)
                self.saveOutbox()
            }
            self.drainingOutbox = false
            if let error = failure as? APIError, error.isUnauthorized { self.status = .unauthorized }
        }
    }

    // MARK: - Apple Intelligence on this phone

    struct LocalAnswer: Identifiable, Equatable {
        let id = UUID()
        let question: String
        var answer: String?
        var error: String?
        /// A timer, alarm or reminder, answered by rules and not by a model.
        var isTimer = false
    }

    /// Timers, alarms and reminders are set on this iPhone, also with no
    /// computer or internet. Nil when the message should be sent as usual.
    /// Only the newest note stays, and it leaves when the chat moves on.
    func answerTimer(_ text: String, hasAttachments: Bool = false, to chat: Chat) async -> String? {
        localAnswers[chat.threadId]?.removeAll(where: \.isTimer)
        guard case .bot = chat, !hasAttachments,
              let reply = await PhoneTimerCenter.shared.answer(text, alone: isPhoneWorkspace) else { return nil }
        localAnswers[chat.threadId, default: []].append(LocalAnswer(question: text, answer: reply, isTimer: true))
        return reply
    }

    var onDeviceEnabled: Bool {
        UserDefaults.standard.object(forKey: PrefKey.onDeviceIntelligence) as? Bool ?? true
    }

    /// Available on this phone and not turned off in Settings.
    var onDeviceReady: Bool { onDeviceEnabled && onDeviceAvailability.isAvailable }

    func refreshOnDeviceAvailability() async {
        onDeviceAvailability = await onDevice.availability()
    }

    /// The thread as the on-device model reads it: what was said, without
    /// cards, tool chips or the computer's file paths.
    func onDeviceTranscript(threadId: String) -> [OnDeviceTurn] {
        state.visibleTranscript(forThread: threadId).suffix(60).compactMap { message in
            guard message.kind == .text else { return nil }
            let text = AttachedMessageContent.parse(message.text ?? "").text
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return nil }
            return OnDeviceTurn(role: message.role == .user ? .user : .assistant, text: text)
        }
    }

    func runOnDevice(_ action: OnDeviceAction, threadId: String) async throws -> String {
        guard onDeviceEnabled else { throw OnDeviceError.unavailable(.turnedOff) }
        return try await onDevice.run(action, transcript: onDeviceTranscript(threadId: threadId))
    }

    /// A clearly local reply to a message still waiting for the computer.
    func answerOnDevice(_ question: String, threadId: String) async {
        let local = LocalAnswer(question: question)
        localAnswers[threadId, default: []].append(local)
        let update: (String?, String?) -> Void = { answer, error in
            guard let index = self.localAnswers[threadId]?.firstIndex(where: { $0.id == local.id }) else { return }
            self.localAnswers[threadId]?[index].answer = answer
            self.localAnswers[threadId]?[index].error = error
        }
        do {
            let answer = try await runOnDevice(.answer(question: question), threadId: threadId)
            update(answer, nil)
        } catch {
            update(nil, error.localizedDescription)
        }
    }

    func dismissLocalAnswer(_ answer: LocalAnswer, threadId: String) {
        localAnswers[threadId]?.removeAll { $0.id == answer.id }
    }

    // MARK: - Standalone chat with Apple Intelligence (no pairing required)

    /// Sends a message into the standalone local chat. One reply generates at
    /// a time: a new send cancels whatever is still running.
    func sendLocalChat(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        localChatTask?.cancel()
        localChatGeneration += 1
        let generation = localChatGeneration
        let priorTurns = localChatLog.turns
        localChatLog.append(LocalChatMessage(role: .user, text: trimmed))
        localChatError = nil
        saveLocalChat()
        let selectedModel = DownloadableModel.catalog.first { $0.id == localModelID }
        guard localModelID != "apple" || onDeviceEnabled else {
            // This send owns the generation now and starts no task of its
            // own: it must close out busy state itself, or a still-settling
            // prior request's generation mismatch leaves it stuck forever.
            localChatTask = nil
            localChatGenerating = false
            // A failed save already says more than this would; don't mask it.
            if localChatError == nil {
                localChatError = OnDeviceUnavailableReason.turnedOff.message
            }
            return
        }
        localChatGenerating = true
        localChatTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.localChatGeneration == generation { self.localChatGenerating = false }
            }
            do {
                let reply: String
                if let selectedModel {
                    reply = try await self.downloadedModels.respond(model: selectedModel, question: trimmed, turns: priorTurns)
                } else if self.localModelID == "apple" {
                    reply = try await self.onDevice.run(.standaloneAnswer(question: trimmed), transcript: priorTurns)
                } else {
                    throw DownloadedModelError.notInstalled
                }
                guard self.localChatGeneration == generation else { return }
                self.localChatLog.append(LocalChatMessage(role: .assistant, text: reply))
                self.saveLocalChat()
            } catch is CancellationError {
                // Stopped by the person; nothing to show.
            } catch {
                guard self.localChatGeneration == generation else { return }
                // A save failure from this same send (line ~1453, still
                // visible in localChatError) says something real went wrong
                // and must not be silently replaced by this later failure.
                if let saveFailure = self.localChatError {
                    self.localChatError = "\(saveFailure) \(error.localizedDescription)"
                } else {
                    self.localChatError = error.localizedDescription
                }
            }
        }
    }

    /// Stops the reply in progress, best-effort: the on-device request may
    /// keep running in the background, but its result is discarded.
    func stopLocalChat() {
        localChatTask?.cancel()
        localChatGeneration += 1
        localChatGenerating = false
    }

    func clearLocalChat() {
        localChatTask?.cancel()
        localChatGeneration += 1
        localChatGenerating = false
        localChatError = nil
        localChatLog.removeAll()
        saveLocalChat()
    }

    private func saveLocalChat() {
        guard let localChatStore else { return }
        do {
            try localChatStore.save(localChatLog)
        } catch {
            localChatError = "Couldn't save this conversation on this iPhone: \(error.localizedDescription)"
        }
    }

#if DEBUG
    /// Test-only seam for `-local-chat-preview`: releases every "hold"
    /// request parked in `FixtureOnDeviceModel`, so a UI test can prove a
    /// late completion from an old generation cannot disturb a newer one.
    func debugReleaseHeldLocalChatRequests() {
        (onDevice.model as? FixtureOnDeviceModel)?.releaseHeld()
    }

    /// Test-only seam: calls `sendLocalChat` with on-device intelligence
    /// forced off first, in-process — the real composer button is already
    /// disabled whenever `onDeviceEnabled` is false, so this is the only way
    /// an XCUITest (a separate process from the app under test) can reach
    /// `sendLocalChat`'s disabled-replacement path to prove it resets busy
    /// state instead of leaving it stuck from a still-in-flight prior send.
    func debugSendLocalChatWhileForcedDisabled(_ text: String) {
        UserDefaults.standard.set(false, forKey: PrefKey.onDeviceIntelligence)
        sendLocalChat(text)
    }
#endif

    /// The harness's answer to a send, when it held the message instead of
    /// delivering it. This is wire state, not optimism: the row exists
    /// because the computer said it does, identified by its queueId.
    private func rememberQueuedSend(from receipt: SendReceipt?, text: String) {
        guard let receipt, receipt.queued == true,
              let queueId = receipt.queueId, let threadId = receipt.threadId
        else { return }
        state.rememberQueued(
            QueuedSend(
                queueId: queueId,
                text: text,
                reason: receipt.reason == "capacity" ? "capacity" : nil
            ),
            threadId: threadId
        )
    }

    /// Take back a held message. The row only goes when the computer agrees;
    /// an entry that already drained counts as agreement.
    func cancelQueued(_ send: QueuedSend, threadId: String, in chat: Chat) async {
        let connectionID = client?.connection.id
        let destination: MessageDestination
        switch chat {
        case let .bot(bot): destination = .bot(id: bot.id, threadId: threadId)
        case let .room(room): destination = .room(id: room.id, threadId: threadId)
        }
        var agreed = false
        await perform {
            try await $0.cancelQueued(queueId: send.queueId, to: destination)
            agreed = true
        }
        // The cancel landed on the computer that owned the row. One selected
        // mid-request has already reset state; its rows are not this cancel's
        // to retire.
        if agreed, client?.connection.id == connectionID {
            state.cancelQueued(queueId: send.queueId, threadId: threadId)
        }
    }

    /// Steer: deliver held messages into the turn that is running now. The
    /// computer folds them in when the engine supports it; otherwise (or when
    /// the words carry an attachment) they stay queued and run after the
    /// current turn. Steer never stops the running turn: only the explicit
    /// Stop control interrupts. Rows clear only on the computer's word.
    func steerQueued(_ sends: [QueuedSend], threadId: String, in chat: Chat) async {
        guard !isPhoneWorkspace, let head = sends.first else { return }
        let connectionID = client?.connection.id
        let destination: MessageDestination
        switch chat {
        case let .bot(bot): destination = .bot(id: bot.id, threadId: threadId)
        case let .room(room): destination = .room(id: room.id, threadId: threadId)
        }
        var outcome: CompanionClient.QueueSteerOutcome?
        await perform { outcome = try await $0.steerQueued(queueId: head.queueId, to: destination) }
        guard client?.connection.id == connectionID, let outcome else { return }
        switch outcome {
        case let .steered(queueIds):
            for id in queueIds { state.consumeQueued(queueId: id, threadId: threadId) }
        case .gone:
            state.consumeQueued(queueId: head.queueId, threadId: threadId)
        case .refused:
            // Kept queued by the computer; it runs when this turn finishes.
            break
        }
    }

    /// Whether the engine running this chat's turn takes words mid-turn, the
    /// desktop's `capabilities.queueing`. nil when the computer did not say
    /// (older harness, engines not loaded yet): Steer then asks the computer
    /// and falls back to stopping the turn if it refuses.
    func liveSteerCapability(for chat: Chat) -> Bool? {
        let instanceId: String?
        switch chat {
        case let .bot(bot): instanceId = bot.currentTaskModelSelection.instanceId
        case let .room(room): instanceId = room.busyBotId.flatMap { state.bot($0)?.modelSelection.instanceId }
        }
        guard let instanceId else { return nil }
        return instances.first(where: { $0.instanceId == instanceId })?.capabilities?.queueing
    }

    private func imageSupported(by chat: Chat, capableInstances: Set<String>) -> Bool {
        switch chat {
        case let .bot(bot):
            return capableInstances.contains(bot.currentTaskModelSelection.instanceId)
        case let .room(room):
            return !room.memberIds.isEmpty && room.memberIds.allSatisfy { id in
                guard let bot = state.bot(id) else { return false }
                return capableInstances.contains(bot.modelSelection.instanceId)
            }
        }
    }

    private func imageCompatibilityMessage(for chat: Chat) -> String {
        switch chat {
        case let .bot(bot):
            return "\(bot.name)'s current model doesn't support images. Choose another model or remove the image."
        case .room:
            return "Every bot that may answer in this channel must use a model that supports images."
        }
    }

    /// Fetch one app-owned attachment through the message that introduced it.
    /// The caller owns presentation errors so a failed thumbnail or preview can
    /// explain itself beside the attachment that was tapped.
    func fetchAttachment(
        threadId: String,
        messageId: String,
        path: String,
        cacheResult: Bool = false
    ) async throws -> DownloadedFile {
        if isPhoneWorkspace {
            let found = phoneWorkspace?.thread(threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)?
                .log.messages.first { $0.id == messageId }?.attachments?.first { $0.path == path }
            let store = PhoneAttachmentAccess.store
            // A thumbnail needs only the smaller picture.
            let small = cacheResult ? found.flatMap(store.picture) : nil
            guard let found, let data = small ?? store.data(found) else { throw APIError.transport("This file is no longer on this iPhone.") }
            return DownloadedFile(data: data, filename: found.name, contentType: small == nil ? found.mime : "image/jpeg")
        }
        guard let client else {
            throw APIError.transport("This computer is offline.")
        }
        let cacheKey = "\(threadId)\u{1F}\(messageId)\u{1F}\(path)"
        if cacheResult,
           let cached = attachmentCache.object(forKey: cacheKey as NSString) {
            return cached.value
        }
        let generation = attachmentCacheGeneration
        do {
            // Keep this structured. When the row scrolls away SwiftUI cancels
            // its task, which now propagates directly into URLSession instead
            // of leaving a shared unstructured download running.
            let download = try await client.downloadFile(
                threadId: threadId,
                messageId: messageId,
                path: path
            )
            try Task.checkCancellation()
            guard generation == attachmentCacheGeneration else { throw CancellationError() }
            if cacheResult {
                attachmentCache.setObject(
                    CachedAttachmentDownload(download),
                    forKey: cacheKey as NSString,
                    cost: download.data.count
                )
            }
            return download
        } catch let error as APIError where error.isUnauthorized {
            // A cancelled request from the previous computer may finish after
            // a switch. Its 401 belongs to that old token and must not evict
            // the current live session.
            guard generation == attachmentCacheGeneration, !Task.isCancelled else {
                throw CancellationError()
            }
            status = .unauthorized
            throw error
        } catch {
            if Task.isCancelled || generation != attachmentCacheGeneration {
                throw CancellationError()
            }
            throw error
        }
    }

    /// Fetch and materialize an attachment in a protected temporary directory
    /// for Quick Look, markdown/text preview, and the system share sheet.
    func prepareAttachmentPreview(
        threadId: String,
        messageId: String,
        path: String,
        cacheResult: Bool = false
    ) async throws -> DownloadedFile {
        let download = try await fetchAttachment(
            threadId: threadId,
            messageId: messageId,
            path: path,
            cacheResult: cacheResult
        )
        try Task.checkCancellation()
        let preparation = Task.detached(priority: .userInitiated) {
            // Content-Disposition is the server's canonical, sanitised name.
            // The transport tag's `name` is presentation-only and must never
            // choose the on-disk preview/share filename.
            try Self.materializePreview(download: download, filename: download.filename)
        }
        let prepared = try await withTaskCancellationHandler {
            try await preparation.value
        } onCancel: {
            preparation.cancel()
        }
        do {
            try Task.checkCancellation()
            return prepared
        } catch {
            Self.removePreview(at: prepared.localURL)
            throw error
        }
    }

    /// Compatibility for file links in assistant markdown. User attachment
    /// cards use the throwing API above so their feedback remains local.
    func downloadFile(
        threadId: String,
        messageId: String,
        path: String
    ) async -> DownloadedFile? {
        actionError = nil
        do {
            let download = try await prepareAttachmentPreview(
                threadId: threadId,
                messageId: messageId,
                path: path
            )
            actionError = nil
            return download
        } catch is CancellationError {
            return nil
        } catch {
            actionError = error.localizedDescription
            return nil
        }
    }

    private func resetAttachmentCache() {
        attachmentCacheGeneration += 1
        attachmentCache.removeAllObjects()
    }

    nonisolated private static func materializePreview(
        download: DownloadedFile,
        filename: String
    ) throws -> DownloadedFile {
        let manager = FileManager.default
        let root = manager.temporaryDirectory
            .appendingPathComponent("AtomicFilePreviews", isDirectory: true)
        let directory = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try Task.checkCancellation()
        try manager.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        )
        let fileURL = directory.appendingPathComponent(filename, isDirectory: false)
        do {
            try download.data.write(
                to: fileURL,
                options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
            )
            try Task.checkCancellation()
            return DownloadedFile(
                data: download.data,
                filename: filename,
                contentType: download.contentType,
                localURL: fileURL
            )
        } catch {
            try? manager.removeItem(at: directory)
            throw error
        }
    }

    nonisolated private static func removePreview(at fileURL: URL?) {
        guard let fileURL else { return }
        try? FileManager.default.removeItem(at: fileURL.deletingLastPathComponent())
    }

    private static func removeStaleFilePreviews() {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("AtomicFilePreviews", isDirectory: true)
        try? FileManager.default.removeItem(at: root)
    }

    /// Add a featured, vendor-run MCP server from a marketplace connect card.
    /// The same call Settings > Marketplace makes on the computer; any OAuth
    /// sign-in the server then needs surfaces through the usual auth flow.
    func addFeaturedServer(_ featuredId: String) async throws -> String {
        guard let client else { throw APIError.transport("Not connected to the computer.") }
        return try await client.addFeaturedMcpServer(featuredId)
    }

    /// Synchronously seal a credential before the caller starts an async
    /// request. The caller can then erase its input immediately and retain
    /// only this ciphertext value for an exact, idempotent retry.
    func prepareCredential(
        _ value: String,
        chat: Chat,
        message: Message,
        secret: SecretRequestCardData
    ) throws -> PreparedPhoneCredential {
        guard let client, let connection else {
            throw APIError.transport("This computer is offline.")
        }
        guard let publicKey = connection.secretPublicKey,
              let deviceId = connection.companionDeviceId,
              let target = secret.target,
              let requestKey = secret.requestKey
        else { throw PhoneSecretError.unavailable }
        guard client.connection.activeEndpoint?.protectsCredentials == true else {
            throw PhoneSecretError.insecureTransport
        }

        let botId = try credentialBotID(chat: chat, message: message)
        let context = PhoneSecretRequestContext(
            deviceId: deviceId,
            botId: botId,
            threadId: chat.threadId,
            messageId: message.id,
            target: target,
            requestKey: requestKey
        )
        let keyId = try PhoneSecretCrypto.publicKeyId(publicKey)
        let requestIdentity = phoneCredentialRequestIdentity(
            connectionID: connection.id,
            botID: botId,
            context: context,
            keyID: keyId
        )
        if let prepared = preparedPhoneCredentials[requestIdentity] {
            return prepared
        }
        let envelope = try PhoneSecretCrypto.encrypt(
            value,
            publicKey: publicKey,
            context: context
        )

        let prepared = PreparedPhoneCredential(
            requestIdentity: requestIdentity,
            connectionID: connection.id,
            botID: botId,
            messageID: message.id,
            envelope: envelope
        )
        preparedPhoneCredentials[requestIdentity] = prepared
        return prepared
    }

    /// Recover an ambiguous ciphertext-only operation when a card view is
    /// recreated. This is deliberately in-memory: a force-quit forgets it,
    /// while ordinary navigation, AutoFill, and reconnects do not.
    func preparedCredential(
        chat: Chat,
        message: Message,
        secret: SecretRequestCardData
    ) -> PreparedPhoneCredential? {
        guard let connection,
              let publicKey = connection.secretPublicKey,
              let deviceId = connection.companionDeviceId,
              let target = secret.target,
              let requestKey = secret.requestKey,
              let botId = try? credentialBotID(chat: chat, message: message),
              let keyId = try? PhoneSecretCrypto.publicKeyId(publicKey)
        else { return nil }
        let context = PhoneSecretRequestContext(
            deviceId: deviceId,
            botId: botId,
            threadId: chat.threadId,
            messageId: message.id,
            target: target,
            requestKey: requestKey
        )
        return preparedPhoneCredentials[phoneCredentialRequestIdentity(
            connectionID: connection.id,
            botID: botId,
            context: context,
            keyID: keyId
        )]
    }

    func discardPreparedCredential(_ prepared: PreparedPhoneCredential) {
        if preparedPhoneCredentials[prepared.requestIdentity] == prepared {
            preparedPhoneCredentials.removeValue(forKey: prepared.requestIdentity)
        }
    }

    private func credentialBotID(chat: Chat, message: Message) throws -> String {
        switch chat {
        case let .bot(bot): return bot.id
        case .room:
            guard let sender = message.from?.botId else {
                throw PhoneSecretError.invalidRequest
            }
            return sender
        }
    }

    private func phoneCredentialRequestIdentity(
        connectionID: String,
        botID: String,
        context: PhoneSecretRequestContext,
        keyID: String
    ) -> String {
        [
            connectionID,
            keyID,
            botID,
            context.threadId,
            context.messageId,
            context.target,
            context.requestKey,
        ].joined(separator: "\u{0}")
    }

    /// Send one already-sealed operation. A retry deliberately reuses the
    /// same HPKE envelope; the desktop derives its idempotency key from these
    /// bytes, so a lost response cannot cause a second provider save.
    func provideCredential(_ prepared: PreparedPhoneCredential) async throws {
        guard let client, let connection else {
            throw APIError.transport("This computer is offline.")
        }
        guard connection.id == prepared.connectionID,
              connection.companionDeviceId == prepared.envelope.deviceId,
              let publicKey = connection.secretPublicKey,
              (try? PhoneSecretCrypto.publicKeyId(publicKey)) == prepared.envelope.keyId
        else { throw PhoneSecretError.unavailable }
        guard client.connection.activeEndpoint?.protectsCredentials == true else {
            throw PhoneSecretError.insecureTransport
        }

        do {
            try await client.provideCredential(
                botId: prepared.botID,
                messageId: prepared.messageID,
                envelope: prepared.envelope
            )
        } catch let error as APIError where error.isUnauthorized {
            status = .unauthorized
            throw error
        }
    }

    // MARK: - Pay-per-use notice

    /// A state for a new or cleared connection that still remembers which
    /// pay-per-use episodes this phone has announced, so a reconnect's replay
    /// does not announce one again.
    private static func freshState() -> CompanionState {
        var state = CompanionState()
        state.payPerUseShown = PayPerUseShown(json: UserDefaults.standard.string(forKey: PrefKey.payPerUseShown) ?? "[]")
        return state
    }

    enum PayPerUseChoice {
        case localModels
        case pause
    }

    /// "Keep going": close the notice; Atomic carries on with the keys.
    func dismissPayPerUseNotice() {
        state.dismissPayPerUseNotice()
    }

    /// Stop spending on keys until a subscription is back. Nil on success
    /// (the notice closes); otherwise the harness's own words for the notice
    /// to show, since this is the only place the choice was made.
    func choosePayPerUse(_ choice: PayPerUseChoice) async -> String? {
        guard let client else { return nil }
        do {
            switch choice {
            case .localModels: try await client.useLocalModelsInsteadOfPayPerUse()
            case .pause: try await client.pausePayPerUse()
            }
            // The episode's frame closes it too; do not wait on the stream.
            state.dismissPayPerUseNotice()
            return nil
        } catch let error as APIError where error.isUnauthorized {
            status = .unauthorized
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /// Make a new bot. The harness chooses its name, colour and greeting, so
    /// one made here is indistinguishable from one made on the desktop.
    ///
    /// Creating a bot does not broadcast — the desktop adds it optimistically
    /// too — so the new bot is folded in here rather than waited for. Return
    /// it so the caller can open it, which is the only reason anyone taps the
    /// button.
    @discardableResult
    func createBot() async -> Bot? {
        guard let client else { return nil }
        do {
            let bot = try await client.createBot()
            state.apply(.bot(bot))
            return bot
        } catch {
            actionError = error.localizedDescription
            return nil
        }
    }

    /// Make a room from the phone. Same shape as `createBot`: fold it in
    /// rather than wait for a broadcast, and hand it back so it can be opened.
    @discardableResult
    func createRoom(name: String?, memberIds: [String]) async -> Room? {
        guard let client else { return nil }
        do {
            let room = try await client.createRoom(name: name, memberIds: memberIds)
            state.apply(.room(room))
            return room
        } catch {
            actionError = error.localizedDescription
            return nil
        }
    }

    /// Create a sidebar section by assigning its complete starting set in one
    /// request. The server commits the batch before returning, then these
    /// folds make the roster move immediately instead of waiting for SSE.
    @discardableResult
    func assignSection(name: String, botIds: [String]) async -> [Bot]? {
        guard let client else { return nil }
        do {
            let bots = try await client.assignSection(name: name, botIds: botIds)
            for bot in bots { state.apply(.bot(bot)) }
            return bots
        } catch {
            actionError = error.localizedDescription
            return nil
        }
    }

    func interrupt(bot: Bot) async {
        if isPhoneWorkspace { phoneTurns[bot.threadId]?.cancel(); phoneTurns[bot.threadId] = nil; phoneTurnIDs[bot.threadId] = nil; publishPhoneWorkspace(); return }
        await perform { try await $0.interrupt(botId: bot.id, threadId: bot.threadId) }
    }

    /// Ask for one fresh cloud viewer URL. Unlike ordinary actions this
    /// returns the value to a browser sheet and never writes it to app state.
    func cloudDesktop(for bot: Bot) async throws -> URL {
        guard let client else { throw APIError.transport("This computer is offline.") }
        do {
            return try await client.cloudDesktop(botId: bot.id).url
        } catch let error as APIError where error.isUnauthorized {
            status = .unauthorized
            throw error
        }
    }

    /// This Mac from the phone. Errors surface to the remote view; a revoked
    /// pairing flips the app to signed out like every other call.
    func remote<T>(_ call: (CompanionClient) async throws -> T) async throws -> T {
        guard let client else { throw APIError.transport("This computer is offline.") }
        do {
            return try await call(client)
        } catch let error as APIError where error.isUnauthorized {
            status = .unauthorized
            throw error
        }
    }

    func reviewResult(botId: String, task: BotTask) async {
        guard let result = task.readyResult else { return }
        await perform { try await $0.reviewResult(botId: botId, threadId: task.threadId, resultId: result.id) }
    }

    func markRead(_ chat: Chat) async {
        await perform(quietly: true) {
            switch chat {
            case let .bot(bot): try await $0.markRead(botId: bot.id, threadId: bot.threadId)
            case let .room(room): try await $0.markRead(roomId: room.id)
            }
        }
    }

    func loadOlder(threadId: String) async {
        guard let client, let oldest = state.transcript(forThread: threadId).first else { return }
        do {
            let page = try await client.messages(threadId: threadId, before: oldest.id, limit: 50)
            state.prepend(page, toThread: threadId)
        } catch let error as APIError where error.meansConversationRemoved {
            forgetRemovedThread(threadId)
        } catch {
            actionError = error.localizedDescription
        }
    }

    /// A pinned background thread may not be in a fresh fleet snapshot.
    func loadThreadIfNeeded(_ threadId: String) async {
        guard let client, !state.hasLoadedPage(forThread: threadId) else { return }
        do {
            let page = try await client.messages(threadId: threadId)
            state.merge(page, intoThread: threadId)
        } catch let error as APIError where error.meansConversationRemoved {
            forgetRemovedThread(threadId)
        } catch { if !Task.isCancelled { actionError = error.localizedDescription } }
    }

    /// The computer no longer has this conversation. Not an error to show:
    /// it was removed there. Dropping it from state is what lets an open
    /// ChatView see `selectedThreadWasRemoved` and close itself, and a
    /// remembered open thread must not ride into the next hydration.
    private func forgetRemovedThread(_ threadId: String) {
        state.forgetRemovedThread(threadId)
        if openThreadId == threadId { openThreadId = nil }
    }

    func image(threadId: String, messageId: String) async -> Data? {
        try? await client?.image(threadId: threadId, messageId: messageId)
    }

    func search(_ query: String) async -> [SearchHit] {
        if isPhoneWorkspace { return phoneWorkspace?.search(query, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) ?? [] }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 2, let client else { return [] }
        do { return try await client.search(trimmed) }
        catch {
            actionError = error.localizedDescription
            return []
        }
    }

    /// Resolve a SQLite search hit into the live task/branch, load a page
    /// around it, and hand navigation the current chat record.
    func open(_ hit: SearchHit) async -> Chat? {
        if isPhoneWorkspace {
            guard editPhoneWorkspace({ _ = $0.select(hit.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) }) else { return nil }
            focusedMessageId = hit.messageId
            return state.bot("iphone-chibi").map(Chat.bot)
        }
        guard let client else { return nil }
        do {
            if let botId = hit.botId, var bot = state.bot(botId) {
                if bot.threadId != hit.threadId {
                    bot = try await client.switchTask(botId: bot.id, threadId: hit.threadId)
                    state.apply(.bot(bot))
                }
                if !hit.onActivePath {
                    let leaf = try await client.setActiveBranch(botId: bot.id, messageId: hit.messageId, threadId: hit.threadId)
                    state.apply(.thread(threadId: hit.threadId, activeLeafId: leaf))
                }
                let page = try await client.messages(threadId: hit.threadId, around: hit.messageId)
                state.merge(page, intoThread: hit.threadId)
                focusedMessageId = hit.messageId
                return state.bot(forThread: hit.threadId).map(Chat.bot)
            }
            if let groupId = hit.groupId,
               var room = state.rooms.first(where: { $0.id == groupId }) {
                if room.threadId != hit.threadId {
                    room = try await client.switchTask(groupId: room.id, threadId: hit.threadId)
                    state.apply(.room(room))
                }
                let page = try await client.messages(threadId: hit.threadId, around: hit.messageId)
                state.merge(page, intoThread: hit.threadId)
                focusedMessageId = hit.messageId
                return state.rooms.first(where: { $0.id == groupId }).map(Chat.room)
            }
        } catch { actionError = error.localizedDescription }
        return nil
    }

    /// Open on a "things need you" card: the target chat and thread, scrolled
    /// to the message the card is about. Goes through the notification route,
    /// which also resolves a room's thread and selects the chat in the iPad
    /// split view; the thread chip route does neither.
    func openCheckIn(_ target: ThreadRef, messageId: String?) async {
        guard let destination = NotificationTarget(botId: target.botId, threadId: target.threadId) else { return }
        await openNotification(destination)
        guard !isPhoneWorkspace, let client, let messageId else { return }
        // Best effort: without the page the chat still opens at its end.
        guard let page = try? await client.messages(threadId: target.threadId, around: messageId) else { return }
        state.merge(page, intoThread: target.threadId)
        focusedMessageId = messageId
    }

    /// Cards the person dismissed. Kept across launches so a dismissed card
    /// does not come back when its chat is reopened.
    private(set) var dismissedCheckIns: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "checkin.dismissed") ?? [])

    func dismissCheckIn(_ id: String) {
        dismissedCheckIns.insert(id)
        UserDefaults.standard.set(Array(dismissedCheckIns.sorted().suffix(500)), forKey: "checkin.dismissed")
    }

    /// Mark as Unread from a message's menu: sets the chat's unread flag on
    /// the computer, the one opening the chat clears.
    func markUnread(_ chat: Chat) async {
        guard !isPhoneWorkspace else { return }
        // Opening a chat marks it read, and so does a chat on screen whose
        // flag turns on. Keep this one unread until it is opened again, and
        // ask the open chat to step back so the flag can stick.
        keptUnread.insert(chat.threadId)
        leaveChatRequest = chat.threadId
        await perform {
            switch chat {
            case let .bot(bot): try await $0.markUnread(botId: bot.id)
            case let .room(room): try await $0.markUnread(roomId: room.id)
            }
        }
    }

    /// Threads marked unread from a message menu, until they are opened again.
    private(set) var keptUnread: Set<String> = []
    /// A chat that should close itself (after Mark as Unread).
    var leaveChatRequest: String?

    func reopened(threadId: String) {
        keptUnread.remove(threadId)
    }

    /// Reply from a message's menu: the composer of that thread picks it up.
    struct ComposerReply: Equatable {
        let threadId: String
        let messageId: String
        let preview: String
    }
    var pendingReply: ComposerReply?

    func startReply(to message: Message, threadId: String, preview: String) {
        pendingReply = ComposerReply(threadId: threadId, messageId: message.id, preview: preview)
    }

    func consumeFocus(_ messageId: String) {
        if focusedMessageId == messageId { focusedMessageId = nil }
    }

    @discardableResult
    func createTask(for bot: Bot, title: String?) async -> Bot? {
        if isPhoneWorkspace {
            let current = phoneWorkspace?.thread(bot.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)
            guard editPhoneWorkspace({ workspace in
                let created = workspace.create(title: title, model: current?.model ?? "apple", account: current?.accountScope)
                workspace.update(created.id, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) { $0.cloudExecution = current?.usesCloud ?? false; $0.providerID = current?.providerID; $0.cloudAccountID = current?.cloudAccountID }
            }) else { return nil }
            return state.bot(bot.id)
        }
        guard let client else { return nil }
        do {
            let updated = try await client.createTask(botId: bot.id, title: title)
            state.apply(.bot(updated))
            return updated
        } catch { actionError = error.localizedDescription; return nil }
    }

    @discardableResult
    func switchTask(_ task: BotTask, for bot: Bot) async -> Bot? {
        if isPhoneWorkspace {
            guard editPhoneWorkspace({ _ = $0.select(task.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) }) else { return nil }
            return state.bot(bot.id)
        }
        guard let client else { return nil }
        do {
            let updated = try await client.switchTask(botId: bot.id, threadId: task.threadId)
            state.apply(.bot(updated))
            return updated
        } catch { actionError = error.localizedDescription; return nil }
    }

    @discardableResult
    func renameTask(_ task: BotTask, for bot: Bot, title: String) async -> Bool {
        if isPhoneWorkspace { return editPhoneWorkspace { workspace in workspace.update(task.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) { $0.title = ComputerNaming.cleaned(title) ?? $0.title } } }
        guard let client else { return false }
        do {
            try await client.renameTask(botId: bot.id, threadId: task.threadId, title: title)
            await refresh()
            return true
        } catch { actionError = error.localizedDescription; return false }
    }

    /// Move a pinned bot or room one place along the pinned row. The server
    /// answers with the new stamps, applied at once; a refresh follows.
    @discardableResult
    func movePinned(_ entry: HomeEntry, by direction: Int) async -> Bool {
        guard !isPhoneWorkspace, let client, let order = state.pinOrder(moving: entry.id, by: direction) else { return false }
        do {
            state.applyPinStamps(try await client.setPinOrder(order))
            await refresh()
            return true
        } catch {
            actionError = error.localizedDescription
            return false
        }
    }

    /// Lift a bot or room off the pinned row, the same `pinned: false` the
    /// desktop tile menu sends. Chibi pins itself server-side, so the menu
    /// never offers this for it; a refresh follows.
    @discardableResult
    func unpin(_ entry: HomeEntry) async -> Bool {
        guard !isPhoneWorkspace, let client else { return false }
        do {
            switch entry.chat {
            case let .bot(bot):
                state.apply(.bot(try await client.setBotPinned(botId: bot.id, pinned: false)))
            case let .room(room):
                state.apply(.room(try await client.setGroupPinned(groupId: room.id, pinned: false)))
            }
            await refresh()
            return true
        } catch {
            actionError = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func setTaskPinned(_ task: BotTask, pinned: Bool, in chat: Chat) async -> Bool {
        if isPhoneWorkspace { return editPhoneWorkspace { workspace in workspace.update(task.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) { $0.pinned = pinned } } }
        guard let client else { return false }
        setPinnedLocally(task, pinned: pinned, in: chat)
        do {
            switch chat {
            case let .bot(bot):
                try await client.setTaskPinned(botId: bot.id, threadId: task.threadId, pinned: pinned)
            case let .room(room):
                try await client.setRoomTaskPinned(groupId: room.id, threadId: task.threadId, pinned: pinned, title: task.title)
            }
            await refresh()
            return true
        } catch {
            setPinnedLocally(task, pinned: task.pinned == true, in: chat)
            actionError = error.localizedDescription
            return false
        }
    }

    /// Move the row before the server answers, and put it back if the write fails.
    private func setPinnedLocally(_ task: BotTask, pinned: Bool, in chat: Chat) {
        let value: Bool? = pinned ? true : nil
        switch chat {
        case let .bot(bot):
            guard let botIndex = state.bots.firstIndex(where: { $0.id == bot.id }),
                  var tasks = state.bots[botIndex].tasks,
                  let taskIndex = tasks.firstIndex(where: { $0.threadId == task.threadId }) else { return }
            tasks[taskIndex].pinned = value
            state.bots[botIndex].tasks = tasks
        case let .room(room):
            guard let roomIndex = state.rooms.firstIndex(where: { $0.id == room.id }),
                  var tasks = state.rooms[roomIndex].tasks,
                  let taskIndex = tasks.firstIndex(where: { $0.threadId == task.threadId }) else { return }
            tasks[taskIndex].pinned = value
            state.rooms[roomIndex].tasks = tasks
        }
    }

    /// Opening a thread here makes it the one this bot opens on next time,
    /// on every device. Stamped locally first so going back and reopening
    /// lands here at once; a computer without the route changes nothing.
    func noteThreadOpened(_ threadId: String, for bot: Bot) async {
        if isPhoneWorkspace { _ = editPhoneWorkspace { _ = $0.select(threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) }; return }
        if let botIndex = state.bots.firstIndex(where: { $0.id == bot.id }),
           var tasks = state.bots[botIndex].tasks,
           let taskIndex = tasks.firstIndex(where: { $0.threadId == threadId }) {
            tasks[taskIndex].usedAt = max(tasks[taskIndex].usedAt ?? 0, (Date().timeIntervalSince1970 * 1000).rounded())
            state.bots[botIndex].tasks = tasks
        }
        try? await client?.markThreadOpened(botId: bot.id, threadId: threadId)
    }

    @discardableResult
    func setTaskArchived(_ task: BotTask, for bot: Bot, archivedAt: Double?) async -> Bool {
        if isPhoneWorkspace { return editPhoneWorkspace { workspace in workspace.update(task.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) { $0.archivedAt = archivedAt } } }
        guard let client else { return false }
        do {
            try await client.archiveTask(botId: bot.id, threadId: task.threadId, archivedAt: archivedAt)
            await refresh()
            return true
        } catch { actionError = error.localizedDescription; return false }
    }

    @discardableResult
    func deleteTask(_ task: BotTask, for bot: Bot) async -> Bot? {
        if isPhoneWorkspace {
            phoneTurns[task.threadId]?.cancel()
            phoneTurns[task.threadId] = nil
            phoneTurnIDs[task.threadId] = nil
            guard editPhoneWorkspace({ workspace in
                _ = workspace.remove(task.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)
                if workspace.visibleThreads(account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts).isEmpty { createDefaultPhoneThread(in: &workspace) }
            }) else { return nil }
            return state.bot(bot.id)
        }
#if DEBUG
        // The native UI fixture has no paired client. This explicit launch
        // mode exercises list updates and a partial batch failure entirely
        // offline, without touching a person's conversations.
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("-threads-preview-deletion"),
           var updated = state.bot(bot.id),
           task.threadId != bot.threadId,
           updated.visibleTasks.contains(where: { $0.threadId == task.threadId && !$0.isWorking }) {
            if arguments.contains("-threads-preview-deletion-fails-weekend")
                && task.threadId == "preview-weekend" {
                actionError = "Synthetic deletion failure"
                return nil
            }
            updated.tasks?.removeAll { $0.threadId == task.threadId }
            state.apply(.bot(updated))
            return updated
        }
#endif
        guard let client else { return nil }
        do {
            let updated = try await client.deleteTask(botId: bot.id, threadId: task.threadId)
            state.apply(.bot(updated))
            return updated
        } catch { actionError = error.localizedDescription; return nil }
    }

    @discardableResult
    func createTask(for room: Room, title: String?) async -> Bool {
        guard let client else { return false }
        do { state.apply(.room(try await client.createTask(groupId: room.id, title: title))); return true }
        catch { actionError = error.localizedDescription; return false }
    }

    @discardableResult
    func switchTask(_ task: BotTask, for room: Room) async -> Bool {
        guard task.threadId != room.threadId else { return true }
        guard let client else { return false }
        do { state.apply(.room(try await client.switchTask(groupId: room.id, threadId: task.threadId))); return true }
        catch { actionError = error.localizedDescription; return false }
    }

    @discardableResult
    func renameTask(_ task: BotTask, for room: Room, title: String) async -> Bool {
        guard let client else { return false }
        do {
            try await client.renameTask(groupId: room.id, threadId: task.threadId, title: title)
            await refresh()
            return true
        } catch { actionError = error.localizedDescription; return false }
    }

    @discardableResult
    func deleteTask(_ task: BotTask, for room: Room) async -> Bool {
        guard let client else { return false }
        do { state.apply(.room(try await client.deleteTask(groupId: room.id, threadId: task.threadId))); return true }
        catch { actionError = error.localizedDescription; return false }
    }

    // MARK: - Agent profile

    /// The model catalog lives on the paired computer because availability
    /// depends on which engines are installed and signed in there.
    func modelInstances() async -> [Instance] {
        guard let client else { return [] }
        do {
            return try await client.instances()
        } catch {
            if !Task.isCancelled { actionError = error.localizedDescription }
            return []
        }
    }

    func updateModel(_ selection: ModelSelection, for bot: Bot) async -> Bot? {
        guard let client else { return nil }
        do {
            let updated = try await client.updateModel(botId: bot.id, selection: selection, threadId: bot.threadId)
            guard !Task.isCancelled else { return nil }
            state.apply(.bot(updated))
            return updated
        } catch {
            if !Task.isCancelled { actionError = error.localizedDescription }
            return nil
        }
    }

    /// The class choices for the open thread, keyed by bot and thread, so the
    /// chip's menu lists each class with the model it would run.
    private(set) var classChoices: [String: BotClassChoices] = [:]

    private func phoneModelClass(_ model: String, cloud: Bool) -> ModelClass {
        guard cloud else { return .anejo }
        return ModelClassLookup.bundled?.classOf(driverKind: "ollama", model: model)?.modelClass ?? .anejo
    }

    private var availablePhoneModels: [(model: String, label: String, cloud: Bool, accountID: String?)] {
        var models = phoneProviderAccounts.flatMap { account in
            Array(Set((phoneAccountModels[account.id] ?? []) + [account.defaultModel])).sorted().map {
                (model: $0, label: "\(account.label) · \($0)", cloud: true, accountID: Optional(account.id))
            }
        }
        if onDeviceReady { models.append(("apple", "Apple Intelligence", false, nil)) }
        models += DownloadableModel.catalog.filter { downloadedModels.installed.contains($0.id) }.map { ($0.id, $0.label, false, nil) }
        return models
    }

    func classChoices(for bot: Bot) -> BotClassChoices? {
        if isPhoneWorkspace {
            let options = ModelClass.allCases.map { modelClass in
                BotClassChoices.Option(modelClass: modelClass, label: availablePhoneModels.first {
                    phoneModelClass($0.model, cloud: $0.cloud) == modelClass
                }?.label)
            }
            return BotClassChoices(tierClass: options.first(where: { $0.label != nil })?.modelClass ?? .anejo,
                bot: EngineMode(kind: "pinned"),
                thread: phoneWorkspace?.thread(bot.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts)?.engineMode,
                options: options)
        }
        return classChoices["\(bot.id)/\(bot.threadId)"]
    }

    func loadClassChoices(for bot: Bot) async {
        guard let client else { return }
        if let loaded = try? await client.modelClassChoices(botId: bot.id, threadId: bot.threadId), !Task.isCancelled {
            classChoices["\(bot.id)/\(bot.threadId)"] = loaded
        }
    }

    private func choosePhoneClass(_ modelClass: ModelClass?, for bot: Bot) -> Bool {
        let selectedClass = modelClass ?? classChoices(for: bot)?.tierClass
        guard let candidate = availablePhoneModels.first(where: { phoneModelClass($0.model, cloud: $0.cloud) == selectedClass }) else {
            actionError = "No model in this class is ready on this iPhone."
            return false
        }
        guard choosePhoneModel(candidate.model, cloud: candidate.cloud, threadID: bot.threadId, accountID: candidate.accountID) != nil else { return false }
        return editPhoneWorkspace { workspace in
            workspace.update(bot.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) { $0.engineMode = EngineMode(kind: modelClass == nil ? "tier" : "class", modelClass: modelClass) }
        }
    }

    /// Put the open thread on a class (nil: Automatic, by tier), and with
    /// `updateBotDefault` the bot too, as the desktop's model menu does.
    func botWorkMode(_ bot: Bot, mode: String? = nil, nonce: String? = nil) async throws -> BotWorkModeStatus {
        guard let client, !isPhoneWorkspace else { throw APIError.badURL }
        let source = connection?.id
        let result = try await client.botWorkMode(botId: bot.id, mode: mode, nonce: nonce)
        guard source == connection?.id else { throw CancellationError() }
        return result
    }

    func remoteMarketplace(connectionID: String, action: RemoteMarketplaceAction = .load) async throws -> RemoteMarketplace {
        guard let client, !isPhoneWorkspace, canAdminister, connection?.id == connectionID else { throw APIError.badURL }
        let result = try await client.remoteMarketplace(action)
        guard !Task.isCancelled, connection?.id == connectionID, !isPhoneWorkspace else { throw CancellationError() }
        return result
    }

    func workModeSettings(allowed: [String]? = nil) async throws -> WorkModeSettings {
        guard let client, !isPhoneWorkspace else { throw APIError.badURL }
        return try await client.workModeSettings(allowed: allowed)
    }

    /// "Allow free models" (the desktop's same setting), then the class menu again.
    func setIncludeFree(_ includeFree: Bool, for bot: Bot) async {
        guard let client, !isPhoneWorkspace, canAdminister else { return }
        do {
            try await client.setIncludeFree(includeFree)
            await loadClassChoices(for: bot)
        } catch {
            actionError = error.localizedDescription
        }
    }

    func setModelClass(_ modelClass: ModelClass?, updateBotDefault: Bool, for bot: Bot) async {
        if isPhoneWorkspace {
            _ = choosePhoneClass(modelClass, for: bot)
            return
        }
        guard let client else { return }
        do {
            let updated = try await client.setModelClass(botId: bot.id, threadId: bot.threadId, modelClass: modelClass, updateBotDefault: updateBotDefault)
            guard !Task.isCancelled else { return }
            state.apply(.bot(updated))
            await loadClassChoices(for: bot)
        } catch {
            if !Task.isCancelled { actionError = error.localizedDescription }
        }
    }

    // MARK: Repos linked from a conversation (ThreadReposSheet)

    func discoverRepos() async -> DiscoveredRepoList? {
        guard let client else { return nil }
        return try? await client.discoverRepos()
    }

    func githubRepos() async -> GitHubRepoList? {
        guard let client else { return nil }
        return try? await client.githubRepos()
    }

    /// Runs one repo-linking call and refreshes the repo list after it, so
    /// a folder registered on the way shows up under its name right away.
    @discardableResult
    private func linkRepos(_ call: (CompanionClient) async throws -> Void) async -> Bool {
        guard let client else { return false }
        do {
            try await call(client)
            refreshWorkspace(using: client, parts: [.repos])
            return true
        } catch {
            if !Task.isCancelled { actionError = error.localizedDescription }
            return false
        }
    }

    func setThreadRepos(threadId: String, repoIds: [String]) async -> Bool {
        await linkRepos { try await $0.setThreadRepos(threadId: threadId, repoIds: repoIds) }
    }

    func linkThreadRepo(threadId: String, path: String) async -> Bool {
        await linkRepos { try await $0.linkThreadRepo(threadId: threadId, path: path) }
    }

    func cloneGitHubRepo(nameWithOwner: String, threadId: String) async -> CloneJob? {
        guard let client else { return nil }
        do {
            return try await client.cloneGitHubRepo(nameWithOwner: nameWithOwner, threadId: threadId)
        } catch {
            if !Task.isCancelled { actionError = error.localizedDescription }
            return nil
        }
    }

    func updateProfile(_ patch: BotProfilePatch, for bot: Bot) async -> Bot? {
        guard let client else { return nil }
        do {
            let updated = try await client.updateProfile(botId: bot.id, patch: patch)
            guard !Task.isCancelled else { return nil }
            state.apply(.bot(updated))
            return updated
        } catch {
            if !Task.isCancelled { actionError = error.localizedDescription }
            return nil
        }
    }

    func uploadAvatar(_ data: Data, mime: String, for bot: Bot, crop: AvatarCrop) async -> Bot? {
        guard let client else { return nil }
        do {
            let avatarUrl = try await client.uploadAvatar(data: data, mime: mime)
            guard !Task.isCancelled else { return nil }
            let current = state.bot(bot.id) ?? bot
            return await updateProfile(
                BotProfilePatch(avatarUrl: .set(avatarUrl), avatarCrop: crop),
                for: current
            )
        } catch {
            if !Task.isCancelled { actionError = error.localizedDescription }
            return nil
        }
    }

    func generateAvatar(prompt: String, for bot: Bot) async -> Bot? {
        guard let client else { return nil }
        do {
            let updated = try await client.generateAvatar(botId: bot.id, prompt: prompt)
            guard !Task.isCancelled else { return nil }
            state.apply(.bot(updated))
            return updated
        } catch {
            if !Task.isCancelled { actionError = error.localizedDescription }
            return nil
        }
    }

    func avatarData(for bot: Bot) async -> Data? {
        guard let path = bot.avatarUrl else { return nil }
        return await avatarData(path: path)
    }

    /// Shared by `avatarData(for:)` and notification delivery: same cache,
    /// same in-flight dedup, keyed on the path rather than a `Bot`.
    func avatarData(path: String) async -> Data? {
        guard let client else { return nil }
        let key = path as NSString
        if let cached = avatarCache.object(forKey: key) { return cached as Data }
        let generation = avatarCacheGeneration
        let fetch: (id: UUID, task: Task<Data?, Never>)
        if let pending = avatarFetches[path] {
            fetch = pending
        } else {
            let pending = (
                id: UUID(),
                task: Task<Data?, Never> { try? await client.avatar(path: path) }
            )
            avatarFetches[path] = pending
            fetch = pending
        }
        let data = await fetch.task.value
        if avatarFetches[path]?.id == fetch.id { avatarFetches.removeValue(forKey: path) }
        guard !Task.isCancelled, generation == avatarCacheGeneration, let data else { return nil }
        avatarCache.setObject(data as NSData, forKey: key, cost: data.count)
        return data
    }

    private func resetAvatarCache() {
        avatarCacheGeneration += 1
        for fetch in avatarFetches.values { fetch.task.cancel() }
        avatarFetches.removeAll()
        avatarCache.removeAllObjects()
    }

    func voiceOptions() async -> [Voice] {
        guard let client else { return [] }
        do { return try await client.voices() }
        catch { actionError = error.localizedDescription; return [] }
    }

    /// Switch the workspace's voice engine. The fresh status comes back so
    /// the caller can re-derive every provider-dependent row in place.
    func setVoiceProvider(_ provider: VoiceProvider) async -> ConfigStatus? {
        guard let client else { return nil }
        do { return try await client.setVoiceProvider(provider) }
        catch { actionError = error.localizedDescription; return nil }
    }

    func saveChatterboxServer(baseURL: String, model: String) async -> ConfigStatus? {
        guard let client else { return nil }
        do { return try await client.saveChatterboxServer(baseURL: baseURL, model: model) }
        catch { actionError = error.localizedDescription; return nil }
    }

    /// The host's platform, which decides whether its built-in voices are a
    /// real engine choice there or a row that must stay disabled.
    func serverEnvironment() async -> ServerEnvironment? {
        guard let client else { return nil }
        return try? await client.environment()
    }

    func previewVoice(_ voiceId: String, for bot: Bot) async -> Data? {
        guard let client else { return nil }
        do { return try await client.previewVoice(text: "Hello, I'm \(bot.name).", voiceId: voiceId) }
        catch { actionError = error.localizedDescription; return nil }
    }

    func configStatus() async -> ConfigStatus? {
        guard let client else { return nil }
        return try? await client.config()
    }

    func botOverview(for bot: Bot) async -> BotOverview? {
        guard let client else { return nil }
        let connectionID = connection?.id
        do {
            let overview = try await client.overview(botId: bot.id)
            guard !Task.isCancelled, connection?.id == connectionID else { return nil }
            return overview
        } catch {
            guard !Task.isCancelled, connection?.id == connectionID else { return nil }
            guard !(error is CancellationError), (error as? URLError)?.code != .cancelled else { return nil }
            actionError = error.localizedDescription
            return nil
        }
    }

    /// Save attachments on the computer, where a message names them.
    private static func upload(_ attachments: [PendingMessageAttachment], with client: CompanionClient) async throws -> [SharedAttachmentReference] {
        var uploaded: [SharedAttachmentReference] = []
        uploaded.reserveCapacity(attachments.count)
        for attachment in attachments {
            try Task.checkCancellation()
            let mime = AttachmentPolicy.normalizedMIME(attachment.mime)
            switch attachment.kind {
            case .image:
                let path = try await client.uploadImage(data: attachment.data, mime: mime, uploadId: attachment.id.uuidString)
                uploaded.append(SharedAttachmentReference(path: path, kind: .image, displayName: attachment.name))
            case .file:
                let file = try await client.uploadFile(data: attachment.data, name: attachment.name, mime: mime, uploadId: attachment.id.uuidString)
                uploaded.append(SharedAttachmentReference(path: file.path, kind: .file, displayName: file.name))
            }
        }
        return uploaded
    }

    // MARK: - Team Rooms (through the paired computer)

    func loadTeamRooms() async -> TeamRoomsList? {
        guard let client else { return nil }
        do { return try await client.teamRooms() }
        catch { actionError = error.localizedDescription; return nil }
    }

    /// The home list's background poll: a failure there is not something
    /// the person asked for, so it raises no error.
    func loadTeamRoomsQuietly() async -> TeamRoomsList? {
        guard let client else { return nil }
        return try? await client.teamRooms()
    }

    func loadTeamRoom(_ id: String) async -> TeamRoomDetail? {
        guard let client else { return nil }
        do { return try await client.teamRoom(id: id) }
        catch { actionError = error.localizedDescription; return nil }
    }

    /// `clientMsgId` stays the same across retries of one draft, so a reply
    /// lost on the way back never posts it twice.
    func postTeamRoom(_ id: String, body: String, attachments: [PendingMessageAttachment] = [], clientMsgId: String = UUID().uuidString) async -> Bool {
        guard let client else { return false }
        do {
            let uploaded = try await Self.upload(attachments, with: client)
            let message = uploaded.isEmpty ? body : SharedMessageComposer.compose(instruction: body, text: [], urls: [], attachments: uploaded)
            try await client.postTeamRoomMessage(id: id, body: message, clientMsgId: clientMsgId)
            return true
        } catch { actionError = error.localizedDescription; return false }
    }

    /// A room file's bytes. Pictures stay cached while the room is read.
    func teamRoomFile(roomId: String, file: TeamRoomFile) async throws -> DownloadedFile {
        guard let client else { throw APIError.transport("This computer is offline.") }
        let key = "team-room\u{1F}\(roomId)\u{1F}\(file.id)" as NSString
        if let cached = attachmentCache.object(forKey: key) { return cached.value }
        let generation = attachmentCacheGeneration
        let download = try await client.teamRoomFile(roomId: roomId, file: file)
        try Task.checkCancellation()
        guard generation == attachmentCacheGeneration else { throw CancellationError() }
        if file.isPicture { attachmentCache.setObject(CachedAttachmentDownload(download), forKey: key, cost: download.data.count) }
        return download
    }

    /// A room file in the protected preview folder, to open, share or save.
    func previewTeamRoomFile(roomId: String, file: TeamRoomFile) async -> FilePreviewItem? {
        do {
            let download = try await teamRoomFile(roomId: roomId, file: file)
            let stored = try await Task.detached(priority: .userInitiated) {
                try Self.materializePreview(download: download, filename: download.filename)
            }.value
            return FilePreviewItem(downloaded: stored)
        } catch is CancellationError { return nil }
        catch { actionError = error.localizedDescription; return nil }
    }

    func markTeamRoomRead(_ id: String) async {
        guard let client else { return }
        try? await client.markTeamRoomRead(id: id)
    }

    /// One Team Rooms change through the computer. The computer's message
    /// (who may do what, a link that ran out) lands in the shared error.
    @discardableResult
    func teamRoomAction(_ work: (CompanionClient) async throws -> Void) async -> Bool {
        guard let client else { return false }
        do { try await work(client); return true }
        catch { actionError = error.localizedDescription; return false }
    }

    func teamRoomResult<T>(_ work: (CompanionClient) async throws -> T) async -> T? {
        guard let client else { return nil }
        do { return try await work(client) }
        catch { actionError = error.localizedDescription; return nil }
    }

    /// A chibi://join link opened the app: the Join sheet shows the preview
    /// and asks before joining. A link never joins on its own.
    var pendingTeamRoomJoinLink: String?

    func receiveTeamRoomJoinURL(_ url: URL) -> Bool {
        guard TeamRoomInviteLink.token(from: url.absoluteString) != nil else { return false }
        pendingTeamRoomJoinLink = url.absoluteString
        return true
    }

    // MARK: - Routines

    func loadRoutines() async -> (routines: [Routine], runs: [RoutineRun]) {
        guard let client else { return ([], []) }
        do { return try await client.routines() }
        catch { actionError = error.localizedDescription; return ([], []) }
    }

    func loadRoutineRunAvailability() async -> RoutineRunAvailability? {
        guard let client else { return nil }
        do {
            async let config = client.config()
            async let instances = client.instances()
            return try await RoutineRunAvailability(config: config, instances: instances)
        } catch {
            actionError = error.localizedDescription
            return nil
        }
    }

    func saveRoutine(_ input: RoutineInput, id: String?) async -> Routine? {
        guard let client else { return nil }
        do {
            if let id { return try await client.updateRoutine(id: id, input: input) }
            return try await client.createRoutine(input)
        } catch { actionError = error.localizedDescription; return nil }
    }

    func setRoutineEnabled(_ routine: Routine, enabled: Bool) async -> Routine? {
        guard let client else { return nil }
        do { return try await client.setRoutineEnabled(id: routine.id, enabled: enabled) }
        catch { actionError = error.localizedDescription; return nil }
    }

    func runRoutine(_ routine: Routine) async -> RoutineRun? {
        guard let client else { return nil }
        do { return try await client.runRoutine(id: routine.id) }
        catch { actionError = error.localizedDescription; return nil }
    }

    func deleteRoutine(_ routine: Routine) async -> Bool {
        guard let client else { return false }
        do { try await client.deleteRoutine(id: routine.id); return true }
        catch { actionError = error.localizedDescription; return false }
    }

    // MARK: - Notification navigation

    func openNotification(_ target: NotificationTarget) async {
        // This iPhone's chats live here: a widget tap opens them without a
        // computer, the way a thread chip does.
        if isPhoneWorkspace {
            _ = await openThread(ThreadRef(botId: target.botId, threadId: target.threadId, title: ""), shownBotId: nil)
            return
        }
        guard let client else {
            // Do not carry a stale destination into a future, unrelated
            // pairing. Only a saved connection waiting for Keychain access is
            // eligible for replay.
            if restorePending {
                pendingNotification = target
                connect()
            } else {
                actionError = "Pair this device with your computer to open that task."
            }
            return
        }
        pendingNotification = nil
        do {
            var bot = state.bot(target.botId)
            if bot == nil {
                try await hydrate(using: client)
                bot = state.bot(target.botId)
            }
            // A room's approval/question notification carries the asker bot
            // with the ROOM's thread id — open the room rather than asking
            // the bot to switch to a thread it does not own (a 404).
            if var room = state.rooms.first(where: {
                $0.threadId == target.threadId || ($0.tasks ?? []).contains(where: { $0.threadId == target.threadId })
            }) {
                if room.threadId != target.threadId {
                    do {
                        room = try await client.switchTask(groupId: room.id, threadId: target.threadId)
                        state.apply(.room(room))
                    } catch {
                        // A stale notification should still open the channel's
                        // current task instead of leaving the person nowhere.
                    }
                }
                notificationChat = .room(room)
                return
            }
            guard var selected = bot else { throw APIError.status(code: 404, message: "That agent no longer exists.") }
            if target.requiresTaskSwitch(activeThreadId: selected.threadId) {
                do {
                    selected = try await client.switchTask(botId: selected.id, threadId: target.threadId)
                    state.apply(.bot(selected))
                } catch {
                    // The thread may be gone (task deleted, stale payload).
                    // Landing in the bot's current chat still beats an error
                    // banner and no navigation at all.
                }
            }
            notificationChat = .bot(selected)
        } catch is CancellationError {
            // A refresh from the previous computer must not alert on the
            // newly selected connection after its generation guard rejects it.
        } catch { actionError = error.localizedDescription }
    }

    func consumeNotificationChat() { notificationChat = nil }

    /// A Home Screen quick action: a fresh chat on This iPhone, opened, and
    /// listening right away when `talking`.
    func startPhoneChat(talking: Bool) async {
        activatePhoneWorkspace()
        guard isPhoneWorkspace, let chibi = state.bot("iphone-chibi"),
              let bot = await createTask(for: chibi, title: nil) else { return }
        notificationChat = .bot(bot)
        if talking { voice.start(session: self, bot: bot, requiresComputer: false) }
    }

    // MARK: - Thread chips

    /// A tapped "Opened thread #Title on Scout" chip. Lands on that thread by
    /// the route a thread row uses, which only changes what this phone is
    /// looking at — a bot mid-turn keeps working where it was. A thread the
    /// computer no longer has still lands on the bot, with a notice, rather
    /// than nowhere.
    ///
    /// Returns the thread to select in place when the chip's bot is the one
    /// already on screen. Any other bot is pushed the way a notification is,
    /// and nil comes back.
    func openThread(_ ref: ThreadRef, shownBotId: String?) async -> String? {
        guard !Task.isCancelled else { return nil }
        if isPhoneWorkspace {
            guard ref.botId == "iphone-chibi",
                  phoneWorkspace?.thread(ref.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) != nil else {
                actionError = "That conversation is not in this iPhone workspace."
                return nil
            }
            guard editPhoneWorkspace({ _ = $0.select(ref.threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) }) else { return nil }
            actionError = nil
            if shownBotId == ref.botId { return ref.threadId }
            if let bot = state.bot(ref.botId) { notificationChat = .bot(bot) }
            return nil
        }
        // Known threads open like the thread picker: select this phone's
        // view without switching the computer's active conversation.
        if let selected = state.bot(ref.botId)?.projected(forThread: ref.threadId) {
            actionError = nil
            if selected.id == shownBotId { return ref.threadId }
            notificationChat = .bot(selected)
            return nil
        }
        guard let client else {
            actionError = "Pair this device with your computer to open that thread."
            return nil
        }
        let generation = streamGeneration
        let connectionID = client.connection.id
        let requestIsCurrent = {
            !Task.isCancelled && self.streamGeneration == generation && self.client?.connection.id == connectionID
        }
        actionError = nil
        do {
            var bot = state.bot(ref.botId)
            if bot == nil {
                try await hydrate(using: client)
                guard requestIsCurrent() else { return nil }
                bot = state.bot(ref.botId)
            }
            guard var selected = bot else { throw APIError.status(code: 404, message: "That agent no longer exists.") }
            if selected.threadId != ref.threadId {
                do {
                    selected = try await client.switchTask(botId: selected.id, threadId: ref.threadId)
                    guard requestIsCurrent() else { return nil }
                    state.apply(.bot(selected))
                } catch APIError.status(code: 404, message: _) {
                    guard requestIsCurrent() else { return nil }
                    // The thread may be gone (deleted since the chip was
                    // written). The bot's current thread, and a word about
                    // it, beats a dead tap.
                    actionError = "That thread is no longer on your computer."
                }
            }
            guard requestIsCurrent() else { return nil }
            if selected.id == shownBotId { return selected.threadId }
            notificationChat = .bot(selected)
        } catch is CancellationError {
        } catch {
            guard requestIsCurrent() else { return nil }
            actionError = error.localizedDescription
        }
        return nil
    }

    func react(to message: Message, in threadId: String, emoji: String) async {
        if isPhoneWorkspace {
            let account = phoneAccount, authorized = phoneAuthorizedAccounts
            editPhoneWorkspace { workspace in
                workspace.toggleReaction(threadID: threadId, messageID: message.id, emoji: emoji, account: account, authorizedAccounts: authorized)
            }
            return
        }
        guard let client else { return }
        do {
            let patched = try await client.toggleReaction(threadId: threadId, messageId: message.id, emoji: emoji)
            state.apply(.messagePatch(threadId: threadId, message: patched))
        } catch { actionError = error.localizedDescription }
    }

    func edit(_ message: Message, for bot: Bot, text: String) async {
        await perform { try await $0.edit(botId: bot.id, messageId: message.id, text: text, threadId: bot.threadId) }
    }

    func switchVersion(to message: Message, for bot: Bot) async {
        guard let client else { return }
        do {
            let leaf = try await client.setActiveBranch(botId: bot.id, messageId: message.id, threadId: bot.threadId)
            state.apply(.thread(threadId: bot.threadId, activeLeafId: leaf))
        } catch { actionError = error.localizedDescription }
    }

    func export(threadId: String, format: String) async -> URL? {
        if isPhoneWorkspace {
            guard let thread = phoneWorkspace?.thread(threadId, account: phoneAccount, authorizedAccounts: phoneAuthorizedAccounts) else { return nil }
            do {
                let data: Data
                if format == "json" {
                    data = try JSONEncoder().encode(thread.log.messages)
                } else {
                    data = Data(thread.log.messages.map { "## \($0.role.rawValue)\n\n\($0.text)" }.joined(separator: "\n\n").utf8)
                }
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("conversation-\(UUID().uuidString).\(format == "json" ? "json" : "md")")
                try data.write(to: url, options: [.atomic, .completeFileProtection])
                return url
            } catch { actionError = error.localizedDescription; return nil }
        }
        guard let client else { return nil }
        do {
            let exported = try await client.export(threadId: threadId, format: format)
            let name = URL(fileURLWithPath: exported.filename).lastPathComponent
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(name)
            try exported.data.write(to: url, options: .atomic)
            return url
        } catch {
            actionError = error.localizedDescription
            return nil
        }
    }

    // MARK: - PAW, frontier models and default MCP servers

    func loadPaw() async -> PawStatus? {
        guard let client else { return nil }
        do { return try await client.paw() }
        catch { actionError = error.localizedDescription; return nil }
    }

    func savePawAboutMe(_ text: String) async -> PawStatus? {
        guard let client else { return nil }
        do { return try await client.setPawAboutMe(text) }
        catch { actionError = error.localizedDescription; return nil }
    }

    func setUpPaw(_ interview: PawInterview) async -> PawStatus? {
        guard let client else { return nil }
        do { return try await client.setUpPaw(interview) }
        catch { actionError = error.localizedDescription; return nil }
    }

    func loadPawSuggestable() async -> [PawSuggestable] {
        guard let client else { return [] }
        do { return try await client.pawSuggestable() }
        catch { actionError = error.localizedDescription; return [] }
    }

    func suggestPawChange(path: String, why: String, text: String) async -> Bool {
        guard let client else { return false }
        do { _ = try await client.suggestPawChange(path: path, why: why, text: text); return true }
        catch { actionError = error.localizedDescription; return false }
    }

    func syncPaw() async -> PawStatus? {
        guard let client else { return nil }
        do { return try await client.syncPaw() }
        catch { actionError = error.localizedDescription; return nil }
    }

    func loadFrontierModels() async -> [FrontierModelsReport.Row] {
        guard let client else { return FrontierModelsReport.rows(instances: []) }
        let instances = (try? await client.instances()) ?? []
        return FrontierModelsReport.rows(instances: instances)
    }

    /// Muse Code's Meta sign-in on the paired computer (MuseCodeSignIn.swift).
    func startMuseCodeSignIn() async throws -> EngineSignIn {
        guard let client else { throw APIError.transport("Not connected to your computer.") }
        return try await client.startMuseCodeSignIn()
    }

    func museCodeSignInStatus(flowId: String) async throws -> EngineSignIn {
        guard let client else { throw APIError.transport("Not connected to your computer.") }
        return try await client.museCodeSignInStatus(flowId: flowId)
    }

    func cancelMuseCodeSignIn(flowId: String) async {
        try? await client?.cancelMuseCodeSignIn(flowId: flowId)
    }

    /// nil when the computer is older than this route; the view then shows
    /// the defaults without their state.
    func loadMcpDefaults() async -> [McpDefaultStatus]? {
        guard let client else { return nil }
        return try? await client.mcpDefaults()
    }

    func refreshNotificationAuthorization() async {
        notificationAuthorization = await NotificationCoordinator.shared.authorizationStatus()
        notificationAuthorizationResolved = true
    }

    func enableNotifications() async {
        if notificationAuthorization == .denied {
            if let url = URL(string: UIApplication.openSettingsURLString) {
                await UIApplication.shared.open(url)
            }
            return
        }
        _ = await NotificationCoordinator.shared.requestAuthorization()
        await refreshNotificationAuthorization()
        NotificationCoordinator.shared.setBadge(state.unreadCount)
    }

    var notificationStatusText: String {
        switch notificationAuthorization {
        case .authorized: return "On"
        case .provisional: return "Quietly on"
        case .ephemeral: return "Temporarily on"
        case .denied: return "Off in Settings"
        case .notDetermined: return "Not enabled"
        @unknown default: return "Unknown"
        }
    }

    @discardableResult
    func perform(quietly: Bool = false, _ body: (CompanionClient) async throws -> Void) async -> Bool {
        guard let client else { return false }
        do {
            try await body(client)
            return true
        } catch let error as APIError where error.isUnauthorized {
            status = .unauthorized
        } catch {
            if !quietly { actionError = error.localizedDescription }
        }
        return false
    }

    // MARK: - Gemini Live Full-Duplex Voice

    func geminiLiveStatus() async throws -> GeminiLiveStatus {
        guard let client else { throw APIError.transport("Not connected to a remote Atomic computer.") }
        return try await client.geminiLiveStatus()
    }

    func createGeminiLiveSession(
        botId: String,
        model: String? = nil,
        voice: String? = nil,
        language: String? = nil
    ) async throws -> GeminiLiveSession {
        guard let client else { throw APIError.transport("Not connected to a remote Atomic computer.") }
        return try await client.createGeminiLiveSession(botId: botId, model: model, voice: voice, language: language)
    }

    func revokeGeminiLiveSession(interactionId: String, authToken: String) async throws {
        guard let client else { return }
        try await client.revokeGeminiLiveSession(interactionId: interactionId, authToken: authToken)
    }

    func delegateGeminiLive(botId: String, request: String) async throws -> GeminiLiveDelegation {
        guard let client else { throw APIError.transport("Not connected to a remote Atomic computer.") }
        return try await client.delegateGeminiLive(botId: botId, request: request)
    }

    func pollGeminiLiveDelegation(id: String) async throws -> GeminiLiveDelegation {
        guard let client else { throw APIError.transport("Not connected to a remote Atomic computer.") }
        return try await client.pollGeminiLiveDelegation(id: id)
    }

    func controlGeminiLive(botId: String, action: String) async throws -> GeminiLiveControlResponse {
        guard let client else { throw APIError.transport("Not connected to a remote Atomic computer.") }
        return try await client.controlGeminiLive(botId: botId, action: action)
    }
}
