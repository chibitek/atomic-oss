import Foundation

/// Real workspace state owned by this iPhone. Account ownership remains private
/// when a conversation switches between cloud and on-device execution.
public struct PhoneWorkspace: Codable, Equatable, Sendable {
    public struct Thread: Codable, Equatable, Identifiable, Sendable {
        public var id: String
        public var title: String
        public fileprivate(set) var accountScope: String?
        public var cloudExecution: Bool?
        public var engineMode: EngineMode?
        public var providerID: String?
        public var cloudAccountID: String?
        public var additionalAccountScopes: Set<String>?
        public var requiredAccounts: Set<String> { (additionalAccountScopes ?? []).union(accountScope.map { [$0] } ?? []) }
        public var usesCloud: Bool { cloudExecution ?? (accountScope != nil) }
        public var model: String
        public var folderID: String?
        public var pinned = false
        public var archivedAt: Double?
        public var createdAt: Double
        public var updatedAt: Double
        public var draft = ""
        public var reactions: [String: [Reaction]]?
        public var log = LocalChatLog()
    }
    public struct Folder: Codable, Equatable, Identifiable, Sendable {
        public var id: String
        public var name: String
    }
    public private(set) var threads: [Thread] = []
    public private(set) var folders: [Folder] = []
    public private(set) var selectedID: String?
    private var importedScopes: Set<String> = []
    public init() {}

    private enum CodingKeys: String, CodingKey { case threads, folders, selectedID, importedScopes }
    private struct Lossy<T: Decodable>: Decodable {
        let value: T?
        init(from decoder: Decoder) throws { value = try? T(from: decoder) }
    }
    /// One unreadable thread or folder must not hide every other saved conversation.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        threads = (try c.decodeIfPresent([Lossy<Thread>].self, forKey: .threads) ?? []).compactMap(\.value)
        folders = (try c.decodeIfPresent([Lossy<Folder>].self, forKey: .folders) ?? []).compactMap(\.value)
        selectedID = try? c.decodeIfPresent(String.self, forKey: .selectedID)
        importedScopes = (try? c.decodeIfPresent(Set<String>.self, forKey: .importedScopes)) ?? []
        if let id = selectedID, !threads.contains(where: { $0.id == id }) { selectedID = threads.last?.id }
    }

    public func visibleThreads(account: String?, authorizedAccounts: Set<String> = []) -> [Thread] {
        threads.filter { $0.requiredAccounts.isSubset(of: authorizedAccounts.union(account.map { [$0] } ?? [])) }
    }

    /// Every photo and file still named by a conversation.
    public var attachmentIDs: Set<String> {
        Set(threads.flatMap { $0.log.messages.flatMap { ($0.attachments ?? []).map(\.id) } })
    }

    public func thread(_ id: String, account: String?, authorizedAccounts: Set<String> = []) -> Thread? {
        visibleThreads(account: account, authorizedAccounts: authorizedAccounts).first { $0.id == id }
    }

    @discardableResult
    public mutating func create(title: String? = nil, model: String = "apple", account: String? = nil, select: Bool = true) -> Thread {
        let now = Date().timeIntervalSince1970 * 1000
        let thread = Thread(id: UUID().uuidString,
                            title: ComputerNaming.cleaned(title) ?? "New thread",
                            accountScope: account, model: model, createdAt: now, updatedAt: now)
        threads.append(thread)
        if select || selectedID == nil { selectedID = thread.id }
        return thread
    }

    /// Explicit model selection keeps the transcript. Once bound to an account,
    /// a thread stays private to that account even when executing on-device.
    @discardableResult
    public mutating func chooseModel(_ model: String, cloud: Bool, threadID: String, account: String?, authorizedAccounts: Set<String> = [], providerID: String? = nil, cloudAccountID: String? = nil) -> Bool {
        guard thread(threadID, account: account, authorizedAccounts: authorizedAccounts) != nil, !cloud || account != nil else { return false }
        return update(threadID, account: account, authorizedAccounts: authorizedAccounts) {
            if cloud {
                $0.additionalAccountScopes = $0.requiredAccounts
                $0.accountScope = account
                $0.providerID = providerID
                $0.cloudAccountID = cloudAccountID
            }
            $0.cloudExecution = cloud
            $0.model = model
            $0.engineMode = nil
        }
    }

    @discardableResult
    public mutating func toggleReaction(threadID: String, messageID: String, emoji: String, account: String?, authorizedAccounts: Set<String> = []) -> Bool {
        guard EmojiCatalog.contains(emoji),
              let thread = thread(threadID, account: account, authorizedAccounts: authorizedAccounts),
              thread.log.messages.contains(where: { $0.id == messageID }) else { return false }
        return update(threadID, account: account, authorizedAccounts: authorizedAccounts) { thread in
            var reactions = thread.reactions ?? [:]
            var values = reactions[messageID] ?? []
            if let index = values.firstIndex(where: { $0.emoji == emoji && $0.by == "user" }) { values.remove(at: index) }
            else { values.append(Reaction(emoji: emoji, by: "user")) }
            reactions[messageID] = values.isEmpty ? nil : values
            thread.reactions = reactions.isEmpty ? nil : reactions
        }
    }

    public mutating func select(_ id: String, account: String?, authorizedAccounts: Set<String> = []) -> Bool {
        guard thread(id, account: account, authorizedAccounts: authorizedAccounts) != nil else { return false }
        selectedID = id
        return true
    }

    /// Account checks apply to every mutation, including late asynchronous replies.
    @discardableResult
    public mutating func update(_ id: String, account: String?, authorizedAccounts: Set<String> = [], _ edit: (inout Thread) -> Void) -> Bool {
        guard let index = threads.firstIndex(where: { $0.id == id }),
              threads[index].requiredAccounts.isSubset(of: authorizedAccounts.union(account.map { [$0] } ?? [])) else { return false }
        edit(&threads[index])
        return true
    }

    @discardableResult
    public mutating func append(_ message: LocalChatMessage, to id: String, account: String?, authorizedAccounts: Set<String> = []) -> Bool {
        update(id, account: account, authorizedAccounts: authorizedAccounts) {
            $0.log.append(message)
            $0.updatedAt = message.createdAt.timeIntervalSince1970 * 1000
            if $0.title == "New thread", message.role == .user {
                $0.title = Self.title(for: message.text) ?? ComputerNaming.cleaned(message.attachments?.first?.name) ?? "New thread"
            }
        }
    }

    /// A thread's name from its first message: the first line, with any
    /// link reduced to its host so a pasted URL does not become the title.
    static func title(for text: String?) -> String? {
        guard let line = text?.split(whereSeparator: \.isNewline).first else { return nil }
        let words = line.split(separator: " ").map { word -> String in
            guard word.hasPrefix("http://") || word.hasPrefix("https://"),
                  let host = URL(string: String(word))?.host else { return String(word) }
            return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
        }
        return ComputerNaming.cleaned(words.joined(separator: " "))
    }

    @discardableResult
    public mutating func createFolder(_ name: String) -> Folder? {
        guard let name = ComputerNaming.cleaned(name) else { return nil }
        let folder = Folder(id: UUID().uuidString, name: name)
        folders.append(folder)
        return folder
    }

    public mutating func renameFolder(_ id: String, to name: String) -> Bool {
        guard let name = ComputerNaming.cleaned(name), let index = folders.firstIndex(where: { $0.id == id }) else { return false }
        folders[index].name = name
        return true
    }

    public mutating func removeFolder(_ id: String) {
        folders.removeAll { $0.id == id }
        for index in threads.indices where threads[index].folderID == id { threads[index].folderID = nil }
    }

    public mutating func remove(_ id: String, account: String?, authorizedAccounts: Set<String> = []) -> Bool {
        guard thread(id, account: account, authorizedAccounts: authorizedAccounts) != nil else { return false }
        threads.removeAll { $0.id == id }
        if selectedID == id { selectedID = visibleThreads(account: account, authorizedAccounts: authorizedAccounts).first?.id }
        return true
    }

    /// Import each previous single-conversation store once. The source is
    /// retained by the caller until this workspace has been saved successfully.
    public mutating func importHistory(_ snapshot: SubscriptionHistorySnapshot, account: String?) {
        let scope = account.map { "ollama:\($0)" } ?? "local"
        guard !importedScopes.contains(scope) else { return }
        if !snapshot.log.messages.isEmpty || !snapshot.draft.isEmpty {
            let thread = create(model: snapshot.model.isEmpty ? "apple" : snapshot.model, account: account)
            update(thread.id, account: account) {
                $0.log = snapshot.log
                $0.draft = snapshot.draft
                $0.title = Self.title(for: snapshot.log.messages.first?.text) ?? "Saved conversation"
                $0.createdAt = snapshot.log.messages.first.map { $0.createdAt.timeIntervalSince1970 * 1000 } ?? $0.createdAt
                $0.updatedAt = snapshot.log.messages.last.map { $0.createdAt.timeIntervalSince1970 * 1000 } ?? $0.updatedAt
            }
        }
        importedScopes.insert(scope)
    }

    public func search(_ query: String, account: String?, authorizedAccounts: Set<String> = []) -> [SearchHit] {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard query.count >= 2 else { return [] }
        return visibleThreads(account: account, authorizedAccounts: authorizedAccounts).flatMap { thread in
            thread.log.messages.compactMap { message in
                guard let range = message.text.range(of: query, options: .caseInsensitive) else { return nil }
                let start = message.text.distance(from: message.text.startIndex, to: range.lowerBound)
                return SearchHit(threadId: thread.id, messageId: message.id,
                                 at: message.createdAt.timeIntervalSince1970 * 1000,
                                 role: message.role == .user ? .user : .bot, kind: .text,
                                 snippet: message.text, matchStart: start,
                                 matchLength: message.text.distance(from: range.lowerBound, to: range.upperBound),
                                 botId: "iphone-chibi", name: "Chibi", task: thread.title, onActivePath: true)
            }
        }
    }

    /// Project into the exact wire models already rendered by ChatListView,
    /// ChatView and TaskPicker. No second transcript or navigation model.
    public func state(account: String?, authorizedAccounts: Set<String> = []) -> CompanionState {
        let visible = visibleThreads(account: account, authorizedAccounts: authorizedAccounts)
        guard let selected = visible.first(where: { $0.id == selectedID }) ?? visible.first else { return CompanionState() }
        let tasks = visible.map { thread in
            BotTask(threadId: thread.id, title: thread.title, createdAt: thread.createdAt,
                    modelSelection: ModelSelection(instanceId: thread.usesCloud ? (thread.providerID ?? "ollama") : "on-device", model: thread.model),
                    projectId: thread.folderID, archivedAt: thread.archivedAt, pinned: thread.pinned, updatedAt: thread.updatedAt)
        }
        let selection = ModelSelection(instanceId: selected.usesCloud ? (selected.providerID ?? "ollama") : "on-device", model: selected.model)
        var bot = Bot(id: "iphone-chibi", threadId: selected.id, name: "Chibi", title: "", description: PhoneRunLocation(selection).summary,
                      notifications: false, color: "#f97316", unread: false,
                      modelSelection: selection,
                      createdAt: threads.first?.createdAt ?? selected.createdAt)
        bot.builtin = "chibi"
        bot.pinned = true
        bot.tasks = tasks
        bot.projects = folders.map { BotProject(id: $0.id, name: $0.name) }
        var state = CompanionState()
        state.bots = [bot]
        for thread in visible {
            // One linear chain. The store treats user messages that share a
            // parent as alternates of each other (the "N of M" switcher).
            var previousId: String?
            state.messages[thread.id] = thread.log.messages.map { local in
                var message = local.transcriptMessage
                message.reactions = thread.reactions?[local.id]
                message.parentId = previousId
                previousId = message.id
                return message
            }
            state.hasMore[thread.id] = false
        }
        return state
    }
}

public struct PhoneWorkspaceStore: Sendable {
    public let url: URL
    public init(url: URL) { self.url = url }
    public func load() throws -> PhoneWorkspace {
        do { return try JSONDecoder().decode(PhoneWorkspace.self, from: Data(contentsOf: url)) }
        catch CocoaError.fileReadNoSuchFile { return PhoneWorkspace() }
    }
    public func save(_ workspace: PhoneWorkspace) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(workspace).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
