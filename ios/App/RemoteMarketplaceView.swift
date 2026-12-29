import CompanionCore
import SwiftUI

/// All mutations use the connection captured when this screen opened.
struct RemoteMarketplaceView: View {
    @Environment(Session.self) private var session
    @State private var query: String
    @State private var data: RemoteMarketplace?
    @State private var busy = false
    @State private var error: String?
    @State private var connectionID: String?

    init(query: String = "") { _query = State(initialValue: query) }

    var body: some View {
        Form {
            Section {
                Label(session.connection?.displayTitle ?? "No computer connected", systemImage: "desktopcomputer")
                Text("These connections belong to the selected computer. Changes apply to its bots on their next turn.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            if session.isPhoneWorkspace || !session.canAdminister {
                Section {
                    Text("Select a connected computer with Administrator access to manage its Marketplace. This iPhone has its own Skills & tools settings.")
                }
            } else if let data {
                Section {
                    Toggle("Use connections from Claude", isOn: Binding(get: { data.claudeEnabled }, set: {
                        enabled in Task { await perform(.claude(enabled: enabled)) }
                    }))
                    Link("Manage connections in Claude", destination: URL(string: "https://claude.ai/settings/connectors")!)
                } header: { Text("Through your Claude account") } footer: {
                    Text("Sign in to the same Claude account used on the computer. These connections work with bots on the Claude engine. Turning this on does not sign in or verify a connection.")
                }
                Section("Configured on the computer") {
                    if data.servers.isEmpty { Text("No connections added yet.").foregroundStyle(.secondary) }
                    ForEach(data.servers.filter { query.isEmpty || $0.name.localizedCaseInsensitiveContains(query) }) { server in
                        Toggle(server.name, isOn: Binding(get: { server.enabled }, set: {
                            enabled in Task { await perform(.server(name: server.name, enabled: enabled)) }
                        }))
                    }
                    Text("Enabled means available to permitted bots, not signed in or tested. Finish any required sign-in on the computer. Organization and bot access rules still apply.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("Official connections") {
                    ForEach(data.featured.filter { $0.matches(query) }) { entry in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(entry.name).font(.headline)
                            Text(entry.description).font(.subheadline).foregroundStyle(.secondary)
                            if entry.added == true { Label("Added", systemImage: "checkmark.circle") }
                            else { Button("Add \(entry.name)") { Task { await perform(.add(featuredID: entry.id)) } } }
                        }.padding(.vertical, 4)
                    }
                }
                Section("Available through Claude") {
                    ForEach(data.claude.filter { $0.matches(query) }) { entry in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(entry.name).font(.headline)
                            Text(entry.description).font(.subheadline).foregroundStyle(.secondary)
                            Link("Connect \(entry.name) through Claude", destination: URL(string: "https://claude.ai/settings/connectors")!)
                        }.padding(.vertical, 4)
                    }
                }
                if !query.isEmpty && !data.featured.contains(where: { $0.matches(query) }) && !data.claude.contains(where: { $0.matches(query) }) {
                    Section { Text("No catalog match. Built-in accounts and custom connection setup are still managed on the computer.") }
                }
            }
            if busy { ProgressView("Updating Marketplace…") }
            if let error {
                Section {
                    Text(error).foregroundStyle(.secondary).accessibilityIdentifier("marketplace-error")
                    Button("Try again") { Task { await perform(.load) } }
                }
            }
        }
        .disabled(busy)
        .navigationTitle("Marketplace")
        .searchable(text: $query, prompt: "Search connections")
        .toolbar { Button("Refresh", systemImage: "arrow.clockwise") { Task { await perform(.load) } }.disabled(busy) }
        .task(id: session.connection?.id) {
            busy = false
            data = nil
            error = nil
            connectionID = session.connection?.id
            await perform(.load)
        }
    }

    @MainActor private func perform(_ action: RemoteMarketplaceAction) async {
        guard !busy, !session.isPhoneWorkspace, session.canAdminister, let connectionID else { return }
        busy = true
        defer { if self.connectionID == connectionID { busy = false } }
        do {
            let updated = try await session.remoteMarketplace(connectionID: connectionID, action: action)
            guard self.connectionID == connectionID else { return }
            data = updated
            error = nil
        } catch is CancellationError { }
        catch {
            guard self.connectionID == connectionID else { return }
            self.error = "Marketplace could not be updated. \(error.localizedDescription) If this computer runs an older Atomic, update it first."
        }
    }
}

struct RemoteMarketplaceSheet: View {
    let query: String
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            RemoteMarketplaceView(query: query)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
        }
    }
}

struct MarketplaceCardView: View {
    let chat: Chat
    let card: MarketplaceCardData
    @State private var showingMarketplace = false
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(card.name, systemImage: "storefront").font(.headline)
            Text(card.source == "claude" ? "Connect through the Claude account used on your computer."
                 : card.source == "added" ? "Already added on your computer. To let this bot use it, open Atomic there, then the bot's settings, Access, MCP servers."
                 : "Review this connection in your computer's Marketplace.")
                .font(.subheadline).foregroundStyle(.secondary)
            Button("Open Marketplace") { showingMarketplace = true }
                .buttonStyle(.bordered)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MausPalette.color(chat.color).opacity(0.12), in: RoundedRectangle(cornerRadius: 22))
        .sheet(isPresented: $showingMarketplace) { RemoteMarketplaceSheet(query: card.query) }
    }
}
