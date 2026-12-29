// Settings stays status-first. Network details and destructive pairing
// controls live one level deeper so the everyday screen remains calm.
import SwiftUI
import CompanionCore
import UIKit

struct SettingsView: View {
    @AppStorage(PrefKey.appearance) private var appearance = AppAppearance.light.rawValue
    @Environment(Session.self) private var session
    @State private var enablingNotifications = false
    @AppStorage(PrefKey.activityDetail) private var activityDetail = ActivityDetail.hidden.rawValue
    @AppStorage(PrefKey.islandIntro) private var islandIntro = IslandIntro.oncePerBot.rawValue
    @AppStorage(PrefKey.language) private var language = AppLanguage.system.rawValue
    @AppStorage(PrefKey.onDeviceIntelligence) private var onDeviceEnabled = true
    @AppStorage(PrefKey.engineSwitchBanner) private var engineSwitchBanner = false
    @State private var feedbackScreenshot: Data?
    @State private var showingFeedback = false
    private let onConnect: (() -> Void)?

    init(onConnect: (() -> Void)? = nil) {
        self.onConnect = onConnect
    }

    var body: some View {
        Form {
            StikiAccountSection()
            PocketChibiSection()
            Section("Help") {
                NavigationLink("Atomic handbook") { HandbookView() }
            }
            Section("On this device") {
                if session.isPhoneWorkspace {
                    NavigationLink("Skills & tools") { PhoneCapabilitiesView() }
                        .accessibilityIdentifier("phone-skills-tools-link")
                    NavigationLink("AI & accounts") { PhoneProviderAccountsView() }
                        .accessibilityIdentifier("phone-ai-accounts-link")
                    NavigationLink("Personalization") { PhonePersonalizationView() }
                        .accessibilityIdentifier("phone-personalization-link")
                }
#if DEBUG
                if ProcessInfo.processInfo.arguments.contains("-legacy-local-chat-preview") {
                    NavigationLink("Local chat and models") { LocalChatView() }.accessibilityIdentifier("local-chat-link")
                }
#endif
                NavigationLink("On-device models") { DownloadedModelsView(session: session) }
                    .accessibilityIdentifier("local-models-link")
                NavigationLink("Voice mode") { WalkieVoiceSheet(models: session.downloadedModels) { session.voice.sample(session: session) } }
                    .accessibilityIdentifier("voice-mode-link")
            }
            Section("Appearance") {
                Picker("Appearance", selection: $appearance) {
                    ForEach(AppAppearance.allCases, id: \.rawValue) { option in
                        Text(LocalizedStringKey(option.label)).tag(option.rawValue)
                    }
                }
                .accessibilityIdentifier("appearance-picker")
            }
            if !session.isPhoneWorkspace {
                Section {
                    NavigationLink("Marketplace") { RemoteMarketplaceView() }
                        .accessibilityIdentifier("remote-marketplace-link")
                    NavigationLink("Available bot modes") { WorkModeSettingsView() }
                    NavigationLink("Bot collaboration") { CollaborationSettingsView() }
                } header: { Text("On \(session.connection?.displayTitle ?? "your computer")") }
                footer: { Text("Settings for the connected computer, separate from this iPhone.") }
            }
            Section("Computer") {
                if let connection = session.connection {
                    NavigationLink {
                        ConnectedComputersView()
                    } label: {
                        ComputerSettingsRow(
                            name: Text(verbatim: connection.displayTitle),
                            status: computerStatusText,
                            connected: session.status == .live
                        )
                    }
                } else {
                    Button {
                        onConnect?()
                    } label: {
                        ComputerSettingsRow(
                            name: Text("Connect a computer"),
                            status: Text("Not connected"),
                            connected: false
                        )
                    }
                    .disabled(onConnect == nil)
                }
            }

            Section {
                if notificationsAreEnabled {
                    notificationRow
                        .accessibilityHint(notificationAccessibilityHint)
                } else {
                    Button {
                        enablingNotifications = true
                        Task {
                            await session.enableNotifications()
                            enablingNotifications = false
                        }
                    } label: {
                        notificationRow
                    }
                    .disabled(enablingNotifications)
                    .accessibilityHint(notificationAccessibilityHint)
                }
            } footer: {
                Text("Alerts arrive while Atomic is open or was recently in the background. Closed-app delivery is not available yet.")
            }

            Section {
                Toggle(isOn: Binding(
                    get: { ActivityDetail.saved(activityDetail) != .hidden },
                    set: { activityDetail = ($0 ? ActivityDetail.full : .hidden).rawValue }
                )) {
                    Label {
                        Text("Show background activity")
                    } icon: {
                        SettingsIcon(symbol: "wrench.and.screwdriver.fill", color: .purple)
                    }
                }
                .accessibilityIdentifier("show-background-activity")

                Picker(selection: $islandIntro) {
                    ForEach(IslandIntro.allCases, id: \.rawValue) { option in
                        Text(LocalizedStringKey(option.label)).tag(option.rawValue)
                    }
                } label: {
                    Label {
                        Text("Bot intro animation")
                    } icon: {
                        SettingsIcon(symbol: "sparkles", color: .pink)
                    }
                }

                NavigationLink {
                    QuickRepliesEditor()
                } label: {
                    Label {
                        Text("Quick Replies")
                    } icon: {
                        SettingsIcon(symbol: "bolt.fill", color: .yellow)
                    }
                }
            } header: {
                Text("Chat")
            } footer: {
                Text(LocalizedStringKey(ActivityDetail.saved(activityDetail).caption))
            }

            Section {
                Picker(selection: $language) {
                    ForEach(AppLanguage.allCases) { option in
                        Text(option.label).tag(option.rawValue)
                    }
                } label: {
                    Label {
                        Text("Language")
                    } icon: {
                        SettingsIcon(symbol: "globe", color: .teal)
                    }
                }
            } footer: {
                Text("Changes the language inside Atomic. Buttons drawn by iOS itself follow the phone's language, which you can set for this app in iOS Settings.")
            }

            Section {
                Toggle(isOn: $engineSwitchBanner) {
                    Label {
                        Text("Engine switch banner")
                    } icon: {
                        SettingsIcon(symbol: "arrow.triangle.swap", color: .orange)
                    }
                }
                .accessibilityIdentifier("engine-switch-banner-toggle")
            } footer: {
                Text("When a turn moves to another engine, a short line in the chat names the new engine and when the old one resets, then fades. On this iPhone only.")
            }

            Section {
                LabeledContent {
                    Text(onDeviceStatus)
                        .multilineTextAlignment(.trailing)
                } label: {
                    Label {
                        Text("Status")
                    } icon: {
                        SettingsIcon(symbol: "sparkles", color: .indigo)
                    }
                }
                .accessibilityIdentifier("on-device-status")
                Toggle(isOn: $onDeviceEnabled) {
                    Label {
                        Text("Quick actions and offline answers")
                    } icon: {
                        SettingsIcon(symbol: "wand.and.stars", color: .purple)
                    }
                }
                .disabled(!session.onDeviceAvailability.isAvailable)
                .accessibilityIdentifier("on-device-toggle")
            } header: {
                Text("Apple Intelligence on this iPhone")
            } footer: {
                if session.isPhoneWorkspace {
                    Text("Rewrite, Summarize, Translate and Draft a reply in the + menu, and chat with Apple Intelligence as a model on this iPhone. Everything runs on this iPhone.")
                } else {
                    Text("Rewrite, Summarize, Translate and Draft a reply in the + menu, and Answer on this iPhone while your computer is unreachable. Runs on this iPhone and puts results in the composer for you to send. Your messages still go to your computer as always.")
                }
            }

            if session.connection != nil {
                Section("Workspace") {
                    NavigationLink {
                        TasksRoutinesView()
                    } label: {
                        Label {
                            Text("Threads & Routines")
                        } icon: {
                            SettingsIcon(symbol: "calendar.badge.clock", color: .orange)
                        }
                    }

                    // Team Rooms belong to the computer's Chibitek sign-in:
                    // only the owner's own (admin) pairing reaches them.
                    if session.canAdminister {
                        NavigationLink {
                            TeamRoomsView()
                        } label: {
                            Label {
                                Text("Team Rooms")
                            } icon: {
                                SettingsIcon(symbol: "person.3", color: .teal)
                            }
                        }
                    }

                    // PAW belongs to the computer's owner (the server
                    // refuses a chat-only session).
                    if session.canAdminister {
                        NavigationLink {
                            PawView()
                        } label: {
                            Label {
                                Text("PAW")
                            } icon: {
                                SettingsIcon(symbol: "folder.badge.person.crop", color: .indigo)
                            }
                        }
                        .accessibilityIdentifier("paw-link")
                    }

                    NavigationLink {
                        FrontierModelsView()
                    } label: {
                        Label {
                            Text("Frontier models")
                        } icon: {
                            SettingsIcon(symbol: "sparkles", color: .pink)
                        }
                    }
                    .accessibilityIdentifier("frontier-models-link")
                }
            }

            Section {
                Button {
                    // Capture what is on screen before the sheet covers it.
                    feedbackScreenshot = FeedbackEnvironment.captureScreen()
                    showingFeedback = true
                } label: {
                    Label {
                        Text("Send Feedback")
                            .foregroundStyle(.primary)
                    } icon: {
                        SettingsIcon(symbol: "exclamationmark.bubble.fill", color: .orange)
                    }
                }
                NavigationLink {
                    AboutView()
                } label: {
                    Label {
                        Text("About")
                    } icon: {
                        SettingsIcon(symbol: "info.circle.fill", color: .gray)
                    }
                }
            } footer: {
                Text("Report a bug or suggest an idea to the Chibitek team.")
            }
        }
        .sheet(isPresented: $showingFeedback) {
            FeedbackView(screenshot: feedbackScreenshot, connectionStatus: String(describing: session.status))
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .task { await session.refreshNotificationAuthorization() }
        .task { await session.refreshOnDeviceAvailability() }
    }

    private var onDeviceStatus: String {
        switch session.onDeviceAvailability {
        case .available: onDeviceEnabled ? "Ready" : "Available, turned off"
        case let .unavailable(reason): reason.message
        }
    }

    private var notificationsAreEnabled: Bool {
        switch session.notificationAuthorization {
        case .authorized, .provisional, .ephemeral: return true
        default: return false
        }
    }

    private var notificationAccessibilityHint: LocalizedStringKey {
        if notificationsAreEnabled { return "Notifications are enabled" }
        if session.notificationAuthorization == .denied { return "Opens device Settings" }
        return "Asks for permission to send notifications"
    }

    private var notificationRow: some View {
        HStack(spacing: 12) {
            SettingsIcon(symbol: "bell.fill", color: .red)
            Text("Notifications")
                .foregroundStyle(.primary)
            Spacer()
            if enablingNotifications {
                ProgressView()
                    .controlSize(.small)
            } else {
                Text(LocalizedStringKey(session.notificationStatusText))
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var statusText: Text { session.status.settingsText }

    private var computerStatusText: Text {
        guard session.connections.count > 1 else { return statusText }
        return statusText + Text(verbatim: " · ") + Text("\(session.connections.count) saved")
    }
}

private struct ComputerSettingsRow: View {
    let name: Text
    let status: Text
    let connected: Bool

    var body: some View {
        HStack(spacing: 12) {
            ZStack {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(MausPalette.color("blue").opacity(0.14))
                    .frame(width: 38, height: 38)
                Image(systemName: "laptopcomputer")
                    .foregroundStyle(MausPalette.color("blue"))
            }
            .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 3) {
                name
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                HStack(spacing: 5) {
                    Circle()
                        .fill(connected ? Color.green : Color.secondary)
                        .frame(width: 7, height: 7)
                    status
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

private struct SettingsIcon: View {
    let symbol: String
    let color: Color

    var body: some View {
        Image(systemName: symbol)
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 28, height: 28)
            .background(color, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .accessibilityHidden(true)
    }
}

struct ConnectedComputersView: View {
    @Environment(Session.self) private var session
    @State private var pendingRemoval: Connection?
    @State private var renaming: Connection?
    @State private var renameText = ""

    /// The dialog interpolates the computer's own name. With no name there is
    /// copy to fall back to, rather than an English word inside a translated
    /// sentence.
    private var removalTitle: LocalizedStringKey {
        guard let pendingRemoval else { return "Remove this computer?" }
        return "Remove \(displayName(pendingRemoval).title)?"
    }

    private var otherComputers: [Connection] {
        session.connections.filter { $0.id != session.connection?.id }
    }

    private var names: [String: ComputerDisplayName] {
        ComputerNaming.displayNames(for: session.connections)
    }

    private func displayName(_ computer: Connection) -> ComputerDisplayName {
        names[computer.id] ?? ComputerDisplayName(title: computer.displayTitle, subtitle: nil)
    }

    var body: some View {
        List {
            if let active = session.connection {
                Section("Current computer") {
                    NavigationLink {
                        ConnectionSecurityView()
                    } label: {
                        CurrentComputerRow(name: displayName(active), link: session.linkStatus)
                    }
                    .contextMenu { renameButton(for: active) }
                    .swipeActions(edge: .leading) { renameButton(for: active) }
                    .accessibilityIdentifier("computers.current")

                    if case let .failed(problem) = session.linkStatus {
                        ComputerProblemView(
                            problem: problem,
                            onRetry: {
                                Haptics.selection()
                                session.retryConnection()
                            },
                            onPairAgain: {
                                Haptics.selection()
                                session.beginPairing()
                            }
                        )
                    }
                }
            }

            if !otherComputers.isEmpty {
                Section("Other computers") {
                    ForEach(otherComputers) { computer in
                        let name = displayName(computer)
                        HStack(spacing: 12) {
                            ProfileAvatar(name: name.title, size: 38)
                            ComputerNameLabel(name: name)
                            Spacer()
                            Button("Use") {
                                Haptics.selection()
                                session.switchComputer(to: computer.id)
                            }
                            .buttonStyle(.borderless)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(MausPalette.color("blue"))
                            .accessibilityIdentifier("computers.use.\(computer.id)")
                            .accessibilityHint("Switches Atomic to this computer and connects")
                        }
                        .contentShape(Rectangle())
                        .contextMenu { renameButton(for: computer) }
                        .swipeActions {
                            Button("Remove", role: .destructive) {
                                pendingRemoval = computer
                            }
                            renameButton(for: computer)
                        }
                    }
                }
            }

            Section {
                Button {
                    Haptics.selection()
                    session.beginPairing()
                } label: {
                    Label("Connect another computer", systemImage: "plus.circle.fill")
                }
            } footer: {
                Text("Each computer is paired separately. Only the selected computer is active at a time.")
            }
        }
        .navigationTitle("Computers")
        .navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(
            removalTitle,
            isPresented: Binding(
                get: { pendingRemoval != nil },
                set: { if !$0 { pendingRemoval = nil } }
            ),
            titleVisibility: .visible
        ) {
            Button("Remove from this device", role: .destructive) {
                guard let pendingRemoval else { return }
                session.forgetConnection(id: pendingRemoval.id)
                self.pendingRemoval = nil
            }
            Button("Cancel", role: .cancel) { pendingRemoval = nil }
        } message: {
            Text("This removes the saved connection from this device only.")
        }
        .alert(
            "Rename computer",
            isPresented: Binding(
                get: { renaming != nil },
                set: { if !$0 { renaming = nil } }
            )
        ) {
            TextField("Name", text: $renameText)
                .textInputAutocapitalization(.words)
            Button("Save") {
                if let renaming { session.renameComputer(id: renaming.id, to: renameText) }
                renaming = nil
            }
            Button("Cancel", role: .cancel) { renaming = nil }
        } message: {
            Text("This name is only used on this iPhone. Leave it empty to use the computer\u{2019}s own name.")
        }
    }

    private func renameButton(for computer: Connection) -> some View {
        Button {
            renameText = computer.customName ?? ""
            renaming = computer
        } label: {
            Label("Rename", systemImage: "pencil")
        }
        .tint(MausPalette.color("blue"))
    }
}

private struct ComputerNameLabel: View {
    let name: ComputerDisplayName

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: name.title)
                .foregroundStyle(.primary)
                .lineLimit(1)
            if let subtitle = name.subtitle {
                Text(verbatim: subtitle)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
    }
}

private struct CurrentComputerRow: View {
    let name: ComputerDisplayName
    let link: ComputerLinkStatus?

    var body: some View {
        HStack(spacing: 12) {
            ProfileAvatar(name: name.title, size: 38)
            VStack(alignment: .leading, spacing: 3) {
                ComputerNameLabel(name: name)
                linkLine
                    .font(.footnote)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var linkLine: some View {
        switch link {
        case .connecting:
            HStack(spacing: 6) {
                ProgressView().controlSize(.mini)
                Text("Connecting\u{2026}").foregroundStyle(.secondary)
            }
        case let .connected(kind):
            Label {
                Text(verbatim: ComputerLinkStatus.connected(kind).summary)
            } icon: {
                Image(systemName: kind == .tailnet ? "lock.shield.fill" : "wifi")
            }
            .foregroundStyle(Color.green)
        case .failed:
            Label("Not connected", systemImage: "exclamationmark.triangle.fill")
                .foregroundStyle(Color.red)
        case nil:
            EmptyView()
        }
    }
}

private struct ComputerProblemView: View {
    let problem: ComputerConnectionProblem
    let onRetry: () -> Void
    let onPairAgain: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(verbatim: problem.message)
                .font(.footnote)
                .foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("computers.problem")
            HStack(spacing: 12) {
                if problem.requiresPairing {
                    Button("Pair again", action: onPairAgain)
                        .buttonStyle(.borderedProminent)
                } else {
                    Button("Retry", action: onRetry)
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("computers.retry")
                }
            }
            .controlSize(.small)
        }
        .padding(.vertical, 4)
    }
}

struct ConnectionSecurityView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingSignOut = false
    @State private var editingAddress = false
    @State private var addressText = ""
    @State private var showingFullAddress = false
    @State private var copiedAddress = false
    @State private var refreshing = false

    var body: some View {
        Form {
            if let connection = session.connection {
                Section {
                    HStack(spacing: 14) {
                        ProfileAvatar(name: connection.displayTitle, size: 46)
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: connection.displayTitle)
                                .font(.headline)
                            Label {
                                session.status.settingsText
                            } icon: {
                                Image(systemName: session.status == .live ? "checkmark.circle.fill" : "circle.dotted")
                            }
                                .font(.subheadline)
                                .foregroundStyle(session.status == .live ? Color.green : Color.secondary)
                        }
                    }
                    .padding(.vertical, 4)
                    .accessibilityElement(children: .combine)
                }

                Section {
                    DisclosureGroup("Connection details") {
                        VStack(alignment: .leading, spacing: 12) {
                            Group {
                                if showingFullAddress {
                                    Text(connection.displayAddress)
                                        .textSelection(.enabled)
                                } else {
                                    Text(shortened(connection.displayAddress))
                                        .lineLimit(1)
                                        .truncationMode(.middle)
                                }
                            }
                            .font(.footnote.monospaced())
                            .foregroundStyle(.secondary)

                            HStack(spacing: 16) {
                                Button(showingFullAddress ? "Hide full address" : "Show full address") {
                                    showingFullAddress.toggle()
                                }
                                Button(copiedAddress ? "Copied" : "Copy") {
                                    UIPasteboard.general.string = connection.displayAddress
                                    copiedAddress = true
                                    Task {
                                        try? await Task.sleep(for: .seconds(2))
                                        copiedAddress = false
                                    }
                                }
                            }
                            .font(.subheadline.weight(.medium))
                        }
                        .padding(.top, 10)
                    }

                    Button("Edit address") {
                        addressText = connection.displayAddress
                        editingAddress = true
                    }
                }

                Section("Troubleshooting") {
                    troubleshootingText
                        .font(.subheadline)
                        .foregroundStyle(.secondary)

                    Button {
                        refreshing = true
                        Task {
                            await session.refresh()
                            refreshing = false
                        }
                    } label: {
                        HStack {
                            Text("Try reconnecting")
                            if refreshing {
                                Spacer()
                                ProgressView().controlSize(.small)
                            }
                        }
                    }
                    .disabled(refreshing)
                }

                Section {
                    Button("Remove connection from this device", role: .destructive) {
                        confirmingSignOut = true
                    }
                }
            } else {
                ContentUnavailableView("No computer connected", systemImage: "laptopcomputer.slash")
            }
        }
        .navigationTitle("Connection & Security")
        .navigationBarTitleDisplayMode(.inline)
        .alert("Edit address", isPresented: $editingAddress) {
            TextField("Computer address", text: $addressText)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Save") {
                if !session.updateAddress(addressText) {
                    session.actionError = "That address doesn't look right. Copy it from Phone settings and try again."
                }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Use the address shown in Phone settings on your computer. Your pairing is kept.")
        }
        .confirmationDialog(
            "Remove this connection?",
            isPresented: $confirmingSignOut,
            titleVisibility: .visible
        ) {
            Button("Remove from this device", role: .destructive) {
                session.signOut()
                dismiss()
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This removes the connection from this device only. It does not revoke this device on your Mac. To remove Mac-side access, open Atomic → Settings → Phone and remove it there.")
        }
    }

    /// Our copy, except for `.offline`, whose text the computer itself sent and
    /// which is shown exactly as it arrived.
    private var troubleshootingText: Text {
        switch session.status {
        case .live:
            return Text("This computer is connected and responding normally.")
        case .connecting:
            return Text("Atomic is trying the saved connection automatically.")
        case let .offline(reason):
            return Text(verbatim: reason)
        case .unauthorized:
            return Text("This device was removed from the computer. Pair it again to reconnect.")
        case .unpaired:
            return Text("This device is not paired with a computer.")
        }
    }

    private func shortened(_ address: String) -> String {
        guard address.count > 14 else { return address }
        let leadingCount = min(20, max(8, address.count - 8))
        return "\(address.prefix(leadingCount))…\(address.suffix(6))"
    }
}

private extension Session.Status {
    var settingsText: Text {
        switch self {
        case .live: return Text("Connected")
        case .connecting: return Text("Connecting…")
        case .unpaired: return Text("Not paired")
        case .unauthorized: return Text("Needs pairing")
        case .offline: return Text("Offline")
        }
    }
}
