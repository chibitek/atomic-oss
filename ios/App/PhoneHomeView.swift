import SwiftUI
import CompanionCore

/// The phone is always the initial workspace. Pairing is an optional destination.
struct RootView: View {
    @Environment(Session.self) private var session
    @AppStorage("companion.onboarding.welcomeSeen") private var welcomeSeen = false
    @AppStorage("atomic.phoneChat.provider") private var provider = "ollama"
#if DEBUG
    @State private var legacyConversation = SubscriptionConversation()
#endif
    /// Opens on whichever device was used last: this iPhone or a computer.
    /// The device switcher on Home writes the same key.
    @AppStorage(DeviceSwitcher.lastWorkspaceIsPhoneKey) private var onPhone = true
    /// Starts above the 20 point floor so a phone with a top inset never
    /// draws the padded frame before it is measured.
    @State private var topInset: CGFloat = 20
    /// "Dictate with Atomic" (Action Button, Shortcuts, Siri, quick action)
    /// opens this on either workspace.
    @State private var quickDictation = QuickDictationRequests.shared
    @State private var quickActions = HomeQuickActions.shared

    var body: some View {
        Group {
            if !welcomeSeen {
                PhoneSetupView(provider: $provider) { welcomeSeen = true }
            } else {
                VStack(spacing: 0) {
                    // Home carries the switcher as its title; screens without
                    // Home (pairing, welcome) still need a way back.
                    if showsCompactSwitcher {
                        DeviceSwitcher(compact: true).padding(.horizontal)
                    }
                    if onPhone {
#if DEBUG
                        if ProcessInfo.processInfo.arguments.contains("-legacy-local-chat-preview") {
                            NavigationStack {
                                if provider == "ollama" { SubscriptionChatView(conversation: legacyConversation) }
                                else { LocalChatView(isRoot: true) }
                            }
                        } else {
                            ChatListView().task { session.activatePhoneWorkspace() }
                        }
#else
                        ChatListView().task { session.activatePhoneWorkspace() }
#endif
                    } else {
                        ConnectedWorkspaceView()
                    }
                }
                // A window without a top inset (iPhone Duo puts its status bar
                // on the side) would put headers on the edge, where the system
                // edge gesture takes taps. The old workspace bar hid this.
                // Measured by SwiftUI: reading the UIKit window from this body
                // (IslandGeometry.topInset) froze Home's NavigationStack on a
                // real iPhone, so no bot or Settings would open (build 76).
                .padding(.top, topInset < 20 ? 20 : 0)
                .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.top } action: { topInset = $0 }
            }
        }
        .onAppear {
            // The last computer can be gone (forgotten or unpaired) since the
            // app last ran: fall back to this iPhone rather than pairing.
            if !onPhone && session.connection == nil && !session.pairingRequested { onPhone = true }
        }
        .sheet(isPresented: $quickDictation.isPresented) {
            QuickDictationView()
        }
        .onChange(of: quickActions.pending, initial: true) { _, action in
            guard let action else { return }
            quickActions.pending = nil
            run(action)
        }
        .onChange(of: session.isPhoneWorkspace) { _, selectedPhone in
            onPhone = selectedPhone
        }
        .onChange(of: session.pairingRequested) { _, requested in
            if !requested && session.connection == nil { onPhone = true }
        }
        .onChange(of: session.pairingInvite) { _, invite in
            if invite != nil { welcomeSeen = true; onPhone = false; session.beginPairing() }
        }
        // On both workspaces: a computer that cannot be opened leaves the person
        // on This iPhone, which without this looks like the choice was ignored.
        .alert(
            "Something went wrong",
            isPresented: Binding(
                get: { session.actionError != nil },
                set: { if !$0 { session.actionError = nil } }
            ),
            presenting: session.actionError
        ) { _ in
            Button("OK", role: .cancel) { session.actionError = nil }
        } message: { message in
            Text(message)
        }
    }

    /// Quick actions land on This iPhone: they work with no computer paired.
    private func run(_ action: HomeQuickAction) {
        switch action {
        case .dictate:
            QuickDictationRequests.shared.open()
        case .newChat, .talk:
            guard welcomeSeen else { return }
            session.endPairing()
            onPhone = true
            Task { await session.startPhoneChat(talking: action == .talk) }
        }
    }

    private var showsCompactSwitcher: Bool {
#if DEBUG
        if onPhone && ProcessInfo.processInfo.arguments.contains("-legacy-local-chat-preview") { return true }
#endif
        return !onPhone && (session.connection == nil || session.pairingRequested)
    }
}

/// The selected device as Home's title, with its connection status under it.
/// Tap to open the Devices sheet: switch, rename or add a device there.
struct DeviceSwitcher: View {
    static let lastWorkspaceIsPhoneKey = "atomic.lastWorkspaceIsPhone"
    /// One line, for screens that are not Home.
    var compact = false
    @Environment(Session.self) private var session
    @AppStorage(lastWorkspaceIsPhoneKey) private var onPhone = true
    @AppStorage("atomic.phoneWorkspace.nickname") private var phoneNickname = ""
    @State private var showingDevices = false
    /// Switching can remove this view (Home gives way to the computer), so the
    /// sheet runs its choice only once it has finished dismissing.
    @State private var pendingChoice: (() -> Void)?

    var body: some View {
        Button {
            Haptics.selection()
            showingDevices = true
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(title).lineLimit(1).truncationMode(.tail)
                    Image(systemName: "chevron.down")
                        .font(compact ? .caption : .subheadline.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                .font(compact ? .subheadline : .largeTitle.bold())
                if !compact { statusLine }
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Workspace")
        .accessibilityValue(title)
        .accessibilityHint("Shows your devices")
        .accessibilityIdentifier("workspace-picker")
        .sheet(isPresented: $showingDevices, onDismiss: {
            pendingChoice?()
            pendingChoice = nil
        }) {
            DevicesSheet { pendingChoice = $0 }.presentationDetents([.medium, .large])
        }
    }

    private var title: String {
        if onPhone { return ComputerNaming.cleaned(phoneNickname) ?? "This iPhone" }
        guard let connection = session.connection else { return "Add a device" }
        return ComputerNaming.displayNames(for: session.connections)[connection.id]?.title ?? connection.displayTitle
    }

    /// The one loading and connection state on Home. Only the selected device
    /// has a live status; the sheet does not guess at the others.
    @ViewBuilder private var statusLine: some View {
        let (text, color): (String, Color) = {
            if onPhone { return ("On this iPhone", .secondary) }
            switch session.status {
            case .live: return ("Connected", .green)
            case .connecting: return ("Connecting\u{2026}", .secondary)
            case let .offline(reason): return (reason, .orange)
            case .unauthorized: return ("This device was unpaired on the computer.", .red)
            case .unpaired: return ("Not paired", .secondary)
            }
        }()
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(text).font(.footnote).foregroundStyle(color == .green ? .secondary : color).lineLimit(1)
        }
        .animation(.default, value: session.status)
        .accessibilityIdentifier("workspace-status")
    }
}

/// Every device this iPhone works in. Tap to switch; swipe or touch and hold
/// to rename. Nicknames stay on this iPhone.
struct DevicesSheet: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @AppStorage(DeviceSwitcher.lastWorkspaceIsPhoneKey) private var onPhone = true
    @AppStorage("atomic.phoneWorkspace.nickname") private var phoneNickname = ""
    /// Hands the switch to the presenter, which runs it after dismissal.
    let choose: (@escaping () -> Void) -> Void
    @State private var renameTarget: String?
    @State private var renamePresented = false
    @State private var draft = ""

    var body: some View {
        let names = ComputerNaming.displayNames(for: session.connections)
        NavigationStack {
            List {
                row(ComputerNaming.cleaned(phoneNickname) ?? "This iPhone", icon: "iphone",
                    selected: onPhone, id: "phone-workspace") {
                    session.endPairing()
                    onPhone = true
                } rename: {
                    renameTarget = nil
                    draft = phoneNickname
                    renamePresented = true
                }
                ForEach(session.connections) { connection in
                    let title = names[connection.id]?.title ?? connection.displayTitle
                    row(title, icon: ComputerNaming.symbol(for: title),
                        selected: !onPhone && session.connection?.id == connection.id,
                        id: "workspace-\(connection.id)") {
                        session.switchComputer(to: connection.id)
                        if !session.isPhoneWorkspace { onPhone = false }
                    } rename: {
                        renameTarget = connection.id
                        draft = connection.customName ?? ""
                        renamePresented = true
                    }
                }
#if DEBUG
                if ProcessInfo.processInfo.arguments.contains("-phone-external-switch-preview") {
                    Button("External computer switch") {
                        choose { session.switchComputer(to: "preview-current") }
                        dismiss()
                    }.accessibilityIdentifier("external-computer-switch")
                }
#endif
                Section {
                    Button {
                        choose {
                            session.beginPairing()
                            onPhone = false
                        }
                        dismiss()
                    } label: {
                        Label("Add a device", systemImage: "plus")
                    }.accessibilityIdentifier("device-add")
                }
            }
            .navigationTitle("Devices")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
        .alert("Device nickname", isPresented: $renamePresented) {
            TextField("Nickname", text: $draft)
            Button("Save") {
                if let id = renameTarget { session.renameComputer(id: id, to: draft) }
                else { phoneNickname = ComputerNaming.cleaned(draft) ?? "" }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("This nickname is saved on this iPhone. Leave it empty to use the device name.")
        }
    }

    private func row(_ title: String, icon: String, selected: Bool, id: String,
                     action: @escaping () -> Void, rename: @escaping () -> Void) -> some View {
        Button {
            choose(action)
            dismiss()
        } label: {
            HStack(spacing: 12) {
                Image(systemName: icon)
                    .font(.title3)
                    .frame(width: 32)
                    .foregroundStyle(selected ? Color.accentColor : Color.secondary)
                Text(title).foregroundStyle(.primary).lineLimit(1).truncationMode(.tail)
                Spacer()
                if selected { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
            }
            .frame(minHeight: 44)
        }
        .swipeActions(edge: .trailing) {
            Button("Rename", systemImage: "pencil", action: rename).tint(.blue)
        }
        .contextMenu { Button("Rename", systemImage: "pencil", action: rename) }
        .accessibilityLabel(title)
        .accessibilityValue(selected ? "Selected" : "")
        .accessibilityAction(named: "Rename", rename)
        .accessibilityIdentifier(id)
    }
}

private struct PhoneSetupView: View {
    @Binding var provider: String
    let finish: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var step = 0
    private let titles = ["Meet Chibi", "Choose how to chat", "Your workspaces, together"]
    private let details = [
        "Your assistant starts here on your iPhone. No computer connection is required.",
        "Use your Ollama account for cloud chat, or Apple Intelligence and downloaded models on this device.",
        "Your iPhone is home. Add other Atomic workspaces whenever you need them, then choose a workspace from the menu."
    ]

    var body: some View {
        VStack {
            ScrollView {
                VStack(spacing: 24) {
                    AnimatedChibiMark(size: 160).padding(.top, 36)
                    Text(titles[step]).font(.largeTitle.bold()).multilineTextAlignment(.center)
                    Text(details[step]).font(.title3).foregroundStyle(.secondary).multilineTextAlignment(.center)
                    if step == 1 {
                        Picker("Chat provider", selection: $provider) {
                            Text("Ollama account").tag("ollama")
                            Text("On-device models").tag("local")
                        }.pickerStyle(.segmented)
                        Text(provider == "ollama" ? "Connect your account from chat. Ollama account usage limits and billing apply." : "Model availability depends on your device. Downloaded models need storage space.")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                }.padding(28).frame(maxWidth: 600).frame(maxWidth: .infinity)
            }
            Text("Step \(step + 1) of 3").font(.caption).foregroundStyle(.secondary)
            Button(step == 2 ? "Start chatting" : "Continue") {
                if step == 2 { finish() }
                else { withAnimation(reduceMotion ? nil : .easeInOut) { step += 1 } }
            }.buttonStyle(.borderedProminent).controlSize(.large).padding()
            if step > 0 { Button("Back") { step -= 1 }.padding(.bottom) }
        }
        .background(LinearGradient(colors: [Color.accentColor.opacity(0.12), Color(uiColor: .systemBackground)], startPoint: .top, endPoint: .bottom))
    }
}
