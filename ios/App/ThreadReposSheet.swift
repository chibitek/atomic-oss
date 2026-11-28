import SwiftUI
import CompanionCore

/// Link repos to this thread from the conversation itself: the ones already
/// on the computer (registered or found under ~/repos) and, through the
/// computer's GitHub sign-in, a clone into ~/repos. The computer registers and
/// links a clone when it finishes, so leaving the sheet does not lose it.
struct ThreadReposSheet: View {
    let chat: Chat
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var discovered: [DiscoveredRepo] = []
    @State private var github: GitHubRepoList?
    @State private var githubLoading = false
    @State private var search = ""
    @State private var busy = false
    @State private var cloning: Set<String> = []
    @State private var failures: [String: String] = [:]

    /// `MAX_LINKED_REPOS` in `shared/repos.ts`.
    private static let maxLinked = 8

    private var current: Chat {
        switch chat {
        case let .bot(bot):
            guard let live = session.state.bot(bot.id) else { return chat }
            return .bot(live.projected(forThread: bot.threadId) ?? live)
        case let .room(room):
            return session.state.rooms.first(where: { $0.id == room.id }).map(Chat.room) ?? chat
        }
    }

    private var linkedIds: [String] { current.repoIds(for: current.currentTask) }
    private var linked: [LinkedRepo] { linkedIds.compactMap { id in session.linkedRepos.first { $0.id == id } } }
    private var registeredUnlinked: [LinkedRepo] { session.linkedRepos.filter { !linkedIds.contains($0.id) } }
    private var discoveredNew: [DiscoveredRepo] { discovered.filter { $0.repoId == nil } }
    private var full: Bool { linkedIds.count >= Self.maxLinked }
    private var githubMatches: [GitHubRepo] {
        let needle = search.trimmingCharacters(in: .whitespaces).lowercased()
        let repos = github?.repos.filter { $0.repoId.map { !linkedIds.contains($0) } ?? true } ?? []
        return Array((needle.isEmpty ? repos : repos.filter { $0.nameWithOwner.lowercased().contains(needle) }).prefix(50))
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if linked.isEmpty {
                        Text("No repo linked yet. The bot works in the first repo you link.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(linked) { repo in
                        HStack {
                            Label(repo.name, systemImage: "folder.fill")
                            Spacer()
                            if repo.id == linkedIds.first {
                                Text("Primary").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .swipeActions {
                            Button("Unlink", role: .destructive) { set(linkedIds.filter { $0 != repo.id }) }
                        }
                    }
                } header: {
                    Text("Linked to this thread")
                } footer: {
                    if full { Text("Up to \(Self.maxLinked) repos per thread.") }
                    else if !linked.isEmpty { Text("Swipe a repo to unlink it. The primary repo stays once the thread has started.") }
                }

                if !registeredUnlinked.isEmpty || !discoveredNew.isEmpty {
                    Section("On your computer") {
                        ForEach(registeredUnlinked) { repo in
                            addRow(repo.name, detail: nil) { set(linkedIds + [repo.id]) }
                        }
                        ForEach(discoveredNew) { repo in
                            addRow(repo.name, detail: "Not added yet") { link(path: repo.path) }
                        }
                    }
                }

                Section {
                    if let github, let error = github.error {
                        Text(error).foregroundStyle(.secondary)
                    } else if githubLoading && github == nil {
                        ProgressView()
                    } else {
                        TextField("Find a GitHub repo", text: $search)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        ForEach(githubMatches) { repo in
                            githubRow(repo)
                        }
                        if github != nil && githubMatches.isEmpty {
                            Text("No GitHub repos match.").foregroundStyle(.secondary)
                        }
                    }
                } header: {
                    Text("From GitHub")
                } footer: {
                    Text("A clone lands in ~/repos on your computer and is linked when it finishes.")
                }
            }
            .navigationTitle("Repos")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .disabled(busy)
            .task { await load() }
            .task(id: cloning.isEmpty) { await pollClones() }
        }
    }

    private func addRow(_ name: String, detail: LocalizedStringKey?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                Label(name, systemImage: "folder")
                Spacer()
                if let detail { Text(detail).font(.caption).foregroundStyle(.secondary) }
                Image(systemName: "plus.circle").foregroundStyle(.tint)
            }
        }
        .disabled(full)
        .foregroundStyle(.primary)
    }

    @ViewBuilder
    private func githubRow(_ repo: GitHubRepo) -> some View {
        let isCloning = cloning.contains(repo.nameWithOwner)
        Button {
            if let repoId = repo.repoId { set(linkedIds + [repoId]) } else { clone(repo) }
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(repo.nameWithOwner)
                        if repo.private { Image(systemName: "lock.fill").font(.caption2).foregroundStyle(.secondary) }
                    }
                    if let failure = failures[repo.nameWithOwner] {
                        Text(failure).font(.caption).foregroundStyle(.red)
                    } else if let description = repo.description, !description.isEmpty {
                        Text(description).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer()
                if isCloning { ProgressView() }
                else if repo.repoId != nil { Text("Added").font(.caption).foregroundStyle(.secondary) }
                else { Text("Clone").font(.caption).foregroundStyle(.tint) }
            }
        }
        .disabled(full || isCloning)
        .foregroundStyle(.primary)
    }

    private func load() async {
        async let found = session.discoverRepos()
        githubLoading = true
        async let listing = session.githubRepos()
        discovered = await found?.repos ?? []
        github = await listing
        githubLoading = false
        cloning = Set(github?.clones.filter { $0.state == "cloning" }.map(\.nameWithOwner) ?? [])
    }

    private func set(_ ids: [String]) {
        busy = true
        Task {
            await session.setThreadRepos(threadId: current.threadId, repoIds: ids)
            busy = false
        }
    }

    private func link(path: String) {
        busy = true
        Task {
            if await session.linkThreadRepo(threadId: current.threadId, path: path) {
                discovered = await session.discoverRepos()?.repos ?? discovered
            }
            busy = false
        }
    }

    private func clone(_ repo: GitHubRepo) {
        failures[repo.nameWithOwner] = nil
        cloning.insert(repo.nameWithOwner)
        Task {
            guard let job = await session.cloneGitHubRepo(nameWithOwner: repo.nameWithOwner, threadId: current.threadId) else {
                cloning.remove(repo.nameWithOwner)
                return
            }
            apply(job)
        }
    }

    /// The clone runs on the computer; ask every two seconds until it settles.
    private func pollClones() async {
        while !cloning.isEmpty, !Task.isCancelled {
            try? await Task.sleep(for: .seconds(2))
            guard let listing = await session.githubRepos() else { continue }
            github = listing
            listing.clones.forEach(apply)
        }
    }

    private func apply(_ job: CloneJob) {
        switch job.state {
        case "cloning": cloning.insert(job.nameWithOwner)
        case "failed":
            cloning.remove(job.nameWithOwner)
            failures[job.nameWithOwner] = job.error ?? "The clone failed."
        default:
            cloning.remove(job.nameWithOwner)
        }
    }
}
