// The home screen.
//
// Shaped like a messaging app's chat list: your avatar, search and + along
// the top; the device you are in as the title; big pinned avatars (Chibi
// first, then your pins); then one flat list with one row per bot or group chat, newest first. Threads live
// inside each chat behind its title's thread switcher, so the home screen
// never lists them. Running work shows as one quiet pill, only while
// something is running or waiting on you.
import SwiftUI
import CompanionCore

struct ChatListView: View {
    @Environment(Session.self) private var session
    @State private var query = ""
    @State private var homeView = "Chats"
    @AppStorage(PrefKey.activityDetail) private var activityDetail = ActivityDetail.hidden.rawValue
    /// Driven so that making a bot can open it. Value-based navigation alone
    /// cannot push without a tap, and a new bot appearing silently at the
    /// bottom of the roster is a poor answer to pressing +.
    @State private var path: [Chat] = []
    @State private var layout = DuoLayout(width: 0, height: 0)
    @State private var chatAction: DuoChatAction?
    @State private var fullScreen = false
    @State private var showingTasks = false
    @State private var searchHits: [SearchHit] = []
    @State private var searching = false
    @State private var searchOpen = false
    @State private var showingUpdates = false
    @State private var needsYouOnly = false
    @State private var showingReady = false
    @State private var showingNewGroup = false
    @State private var showingNewSection = false
    /// Channels and rooms on the paired computer's Chibitek sign-in; nil
    /// until loaded, and when Team Rooms are off or signed out.
    @State private var teamRooms: TeamRoomsList?
    @State private var creatingTeamRoom: TeamRoomKind?
    @State private var joiningTeamRoom = false
    @State private var openTeamRoom: TeamRoomTarget?
    @FocusState private var searchFocused: Bool

    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                if !fullScreen { homeSwitcher }
                HStack(spacing: 0) {
                    if layout.showsSplit {
                        NavigationStack { rosterContent.toolbar(.hidden, for: .navigationBar) }
                            .frame(width: 300)
                            .accessibilityIdentifier("duo-roster")
                        Divider()
                    }
                    conversationStack
                    if showsRail && layout.sideInset == 0 {
                        shortcutRail.frame(height: min(railContentHeight, geometry.size.height - 24))
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if showsRail && layout.sideInset > 0 {
                        shortcutRail
                            // Keep the top of the system status column clear.
                            .frame(height: min(railContentHeight, max(44, geometry.size.height - 192)))
                            .padding(.bottom, 12)
                            .offset(x: layout.sideInset)
                    }
                }
            }
            .onGeometryChange(for: DuoLayout.self) {
                DuoLayout(width: $0.size.width, height: $0.size.height + $0.safeAreaInsets.bottom,
                          trailingInset: $0.safeAreaInsets.trailing, topInset: $0.safeAreaInsets.top)
            } action: { layout = $0 }
            .onPreferenceChange(FullScreenKey.self) { fullScreen = $0 }
            // A bot that stopped for you grows out of the island over
            // whatever screen is open — roster or any pushed chat — not just
            // the home list. The one conversation already showing that card
            // inline is the only place it stays folded.
            .overlay(alignment: .top) {
                if CompanionLayout.supportsIslandPresentation {
                    let update = session.state.updates.first { $0.kind == .needsYou }
                    NeedsYouIsland(
                        update: update.flatMap { path.last?.conversationID == $0.chat.conversationID ? nil : $0 },
                        hasIsland: IslandGeometry.hasIsland(topInset: geometry.safeAreaInsets.top)
                    ) { chat in openChat(chat) }
                }
            }
        }
    }

    private var homeSwitcher: some View {
        HStack {
            Menu {
                ForEach(["Chats", "Teams", "Channels"], id: \.self) { view in
                    Button {
                        homeView = view
                        path = []
                        openTeamRoom = nil
                        query = ""
                        searchOpen = false
                    } label: {
                        if homeView == view {
                            Label(LocalizedStringKey(view), systemImage: "checkmark")
                        } else {
                            Text(LocalizedStringKey(view))
                        }
                    }
                    .accessibilityIdentifier("home-view-\(view.lowercased())")
                }
            } label: {
                HStack(spacing: 6) {
                    Text(LocalizedStringKey(homeView)).font(.headline)
                    Image(systemName: "chevron.down").font(.caption.weight(.semibold))
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .accessibilityLabel("Chats, Teams and Channels")
            .accessibilityValue(Text(LocalizedStringKey(homeView)))
            .accessibilityIdentifier("home-view-switcher")
            Spacer()
        }
        .padding(.horizontal, 20)
        .background(.bar)
    }

    private var rosterContent: some View {
            GeometryReader { geo in
            VStack(spacing: 0) {
                header
                DeviceSwitcher().padding(.horizontal, 16).padding(.bottom, 8)
                if searchOpen { searchBar }

                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 0) {
                        if query.isEmpty {
                            // Waiting + ready only (never archived or idle threads), old
                            // approvals folded into one, shown as "10+" past ten.
                            let readyCount = ReadyQueue30Day.badgeCount(
                                ReadyQueueView.entries(session.state.bots),
                                nowMillis: Date().timeIntervalSince1970 * 1000)
                            if readyCount > 0, homeView == "Chats" {
                                Button { showingReady = true } label: {
                                    HStack {
                                        Label("Ready for you", systemImage: "tray.full")
                                        Spacer()
                                        Text(BadgeCount.text(readyCount))
                                            .font(.subheadline.weight(.semibold).monospacedDigit())
                                            .foregroundStyle(.white)
                                            .padding(.horizontal, 8).padding(.vertical, 2)
                                            .background(Capsule().fill(Color.accentColor))
                                    }
                                    .font(.body).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                    .contentShape(Rectangle())
                                }
                                .padding(.horizontal)
                                .accessibilityLabel("Ready for you")
                                .accessibilityValue(BadgeCount.text(readyCount))
                                .accessibilityIdentifier("ready-queue-open")
                            }
                            if homeView == "Channels" {
                                if teamRoomsReady {
                                    teamRoomSections
                                } else {
                                    ContentUnavailableView("Channels unavailable", systemImage: "number",
                                        description: Text("Connect to your computer with Team Rooms enabled and signed in."))
                                }
                            } else if homeView == "Teams" {
                                teamSections
                            } else {
                                if !searchOpen, let pill = activityPill { pill.padding(.bottom, 6) }
                                let roster = self.roster
                                if !roster.pinned.isEmpty { pinnedRow(roster.pinned) }
                                if PocketChibiDevices.shared.isPaired, session.hasPocketChibiChat { pocketChibiRow }
                                homeRows(roster.list)
                            }
                        } else {
                            searchResults
                        }
                    }
                    .padding(.bottom, 24)
                }
                .refreshable {
                    await session.refresh()
                    await reloadTeamRooms()
                }
                .overlay {
                    if homeView != "Channels", rosterIsEmpty, query.isEmpty, case .connecting = session.status {
                        // The first load after launch: Chibi's animated mark, like
                        // the desktop startup window, until the roster arrives.
                        // The words live in the status line under the title.
                        AnimatedChibiMark(size: 120)
                            .accessibilityElement()
                            .accessibilityLabel("Connecting")
                    } else if homeView != "Channels", rosterIsEmpty, session.isPhoneWorkspace, query.isEmpty {
                        ContentUnavailableView {
                            Label("Couldn't open this workspace", systemImage: "exclamationmark.triangle")
                        } description: {
                            Text(session.phoneWorkspaceLocked || session.phoneWorkspaceError == nil
                                 ? "Your saved conversations have not been replaced. Unlock your iPhone and try again."
                                 : "Your saved conversations have not been replaced. \(session.phoneWorkspaceError ?? "")")
                        } actions: {
                            Button("Try again") { session.reloadPhoneAccount() }
                        }
                    } else if homeView != "Channels", rosterIsEmpty {
                        ContentUnavailableView(
                            query.isEmpty ? "No bots yet" : "Nothing matches",
                            systemImage: query.isEmpty ? "bubble.left.and.bubble.right" : "magnifyingglass",
                            description: Text(
                                query.isEmpty
                                    ? (session.isPhoneWorkspace ? "Start a chat with the + button. It runs on this iPhone." : "Bots you create on your computer show up here.")
                                    : "No chat matches \u{201C}\(query)\u{201D}."
                            )
                        )
                    }
                }
            }
            // top-aligned: the roster fills downward from the header
            .frame(maxWidth: CompanionLayout.rosterWidth, maxHeight: .infinity, alignment: .top)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            // The needs-you island lives at the window level (see body) so it
            // follows the person into any open chat, not just this roster.
            }
    }

    private var conversationStack: some View {
        NavigationStack(path: $path) {
            Group {
                if layout.showsSplit {
                    ContentUnavailableView("Choose a chat", systemImage: "bubble.left.and.bubble.right")
                } else {
                    rosterContent
                }
            }
            .toolbar(.hidden, for: .navigationBar)
            .task(id: session.isPhoneWorkspace) {
                if session.isPhoneWorkspace, path.isEmpty, let bot = session.state.bot("iphone-chibi") {
                    openChat(.bot(bot))
                }
            }
            .navigationDestination(for: Chat.self) { chat in
                ChatView(chat: chat, shortcutAction: Binding(
                    get: { path.last == chat ? chatAction : nil },
                    set: { chatAction = $0 }
                ))
            }
            .sheet(isPresented: $showingReady) { ReadyQueueView() }
            .onChange(of: session.notificationChat) { _, chat in
                guard let chat else { return }
                openChat(chat)
                session.consumeNotificationChat()
            }
            .task {
                if let chat = session.notificationChat {
                    openChat(chat)
                    session.consumeNotificationChat()
                }
            }
#if DEBUG
            // Preview-only routes let the screenshot harness reach screens
            // that normally require a paired computer and a tap.
            .task {
                if ProcessInfo.processInfo.arguments.contains("-open-new-section") {
                    showingNewSection = true
                }
                if ProcessInfo.processInfo.arguments.contains("-open-first"),
                   path.isEmpty, let first = roster.all.first {
                    openChat(first.chat)
                }
            }
#endif
            .sheet(isPresented: $showingUpdates) {
                UpdatesSheet(needsYouOnly: $needsYouOnly) { chat in
                    showingUpdates = false
                    openChat(chat)
                }
            }
            .sheet(isPresented: $showingNewGroup) {
                NewGroupSheet { room in
                    showingNewGroup = false
                    openChat(.room(room))
                }
            }
            .sheet(isPresented: $showingNewSection) {
                NewSectionSheet()
            }
            .navigationDestination(item: $openTeamRoom) { target in
                TeamRoomView(roomId: target.id, title: target.title)
            }
            .sheet(item: $creatingTeamRoom) { kind in
                NewTeamRoomSheet(kind: kind) { target in
                    creatingTeamRoom = nil
                    showTeamRoom(target)
                }
            }
            .sheet(isPresented: $joiningTeamRoom, onDismiss: { session.pendingTeamRoomJoinLink = nil }) {
                TeamRoomJoinSheet(initialLink: session.pendingTeamRoomJoinLink ?? "") { target in
                    joiningTeamRoom = false
                    showTeamRoom(target)
                }
            }
            .onChange(of: session.pendingTeamRoomJoinLink) { _, link in
                if link != nil { joiningTeamRoom = true }
            }
            .task(id: "\(String(describing: session.connection?.id))|\(teamRoomsReachable)") {
                // Unread counts for the Channels list. The computer pushes no
                // room frames to the phone, so a slow poll keeps them close.
                guard teamRoomsReachable else { teamRooms = nil; return }
                if session.pendingTeamRoomJoinLink != nil { joiningTeamRoom = true }
                while !Task.isCancelled {
                    await reloadTeamRooms()
                    try? await Task.sleep(for: .seconds(30))
                }
            }
            .task(id: query) {
                let expected = query
                guard expected.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2 else {
                    searchHits = []
                    searching = false
                    return
                }
                searching = true
                defer {
                    if query == expected { searching = false }
                }
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled, query == expected else { return }
                let hits = await session.search(expected)
                guard !Task.isCancelled, query == expected else { return }
                searchHits = hits
            }
        }
    }

    private var showsRail: Bool { layout.showsRail && !fullScreen }

    private func openChat(_ chat: Chat) {
        if layout.showsSplit { path = [chat] } else { path.append(chat) }
    }

    private var railContentHeight: CGFloat {
        if !session.isPhoneWorkspace, case .bot = path.last { return 330 }
        return 276
    }

    private var shortcutRail: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(spacing: 10) {
                railButton("All chats", symbol: "bubble.left.and.bubble.right", id: "all") {
                    path = []
                    query = ""
                    searchOpen = false
                }
                railButton("Needs you", symbol: "hand.raised", id: "needs-you") {
                    needsYouOnly = true
                    showingUpdates = true
                }
                .overlay(alignment: .topTrailing) {
                    let count = session.state.updates.filter { $0.kind == .needsYou }.count
                    if count > 0 {
                        Text(BadgeCount.text(count))
                            .font(.caption2.bold().monospacedDigit())
                            .padding(4)
                            .foregroundStyle(.white)
                            .background(.orange, in: Capsule())
                            .accessibilityHidden(true)
                            .allowsHitTesting(false)
                    }
                }
                .accessibilityValue("\(BadgeCount.text(session.state.updates.filter { $0.kind == .needsYou }.count)) waiting")
                railButton("Tasks", symbol: "checklist", id: "tasks") {
                    if path.last?.supportsTasks == true { chatAction = .tasks } else { showingTasks = true }
                }
                if !session.isPhoneWorkspace, case .bot = path.last {
                    railButton("Computer", symbol: "display", id: "computer") { chatAction = .computer }
                }
                createMenu
                    .accessibilityLabel("New chat")
                    .accessibilityIdentifier("duo-new-chat")
                railButton("Search", symbol: "magnifyingglass", id: "search") {
                    if !layout.showsSplit { path = [] }
                    searchOpen = true
                    searchFocused = true
                }
            }
            .padding(8)
        }
        .frame(width: 60)
        .glassSheet(cornerRadius: 30)
        .padding(.horizontal, 8)
        .accessibilityIdentifier("duo-shortcuts")
        .sheet(isPresented: $showingTasks) {
            if session.isPhoneWorkspace, let bot = session.state.bot("iphone-chibi") {
                TaskManagerView(chat: .bot(bot)) { threadID in
                    if let selected = session.state.bot(bot.id)?.projected(forThread: threadID) {
                        showingTasks = false
                        openChat(.bot(selected))
                    }
                }
            } else {
                NavigationStack { TasksRoutinesView() }
            }
        }
    }

    private func railButton(_ title: String, symbol: String, id: String, action: @escaping () -> Void) -> some View {
        GlassButton(systemImage: symbol, action: action)
            .accessibilityLabel(title)
            .accessibilityIdentifier("duo-\(id)")
    }

    // MARK: - Top bar

    /// Your avatar on the left (it opens Settings), search and + on the
    /// right. The device you are in is the title under this row, with its
    /// connection status beneath it.
    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            NavigationLink { SettingsView() } label: {
                ProfileAvatar(name: session.profileName, size: 36, letters: 2)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Settings")
            .accessibilityValue(session.connection.map { LocalizedStringKey("Connected to \($0.name)") }
                ?? "Not paired")

            Spacer(minLength: 8)

            GlassGroup(spacing: 8) {
                HStack(spacing: 8) {
                    GlassButton(systemImage: "magnifyingglass", size: 44, weight: .semibold) {
                        Haptics.selection()
                        searchOpen = true
                        searchFocused = true
                    }
                    .accessibilityLabel("Search")

                    createMenu
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 10)
    }

    /// New conversations, plus the walkie-talkie, which talks to every bot
    /// at once and so belongs to no single chat. Creating bots and sections
    /// needs the admin scope; a chat-only phone is not shown buttons the
    /// server would refuse.
    private var createMenu: some View {
        Menu {
            if session.isPhoneWorkspace {
                // This iPhone's workspace is one local chat; groups need a computer.
                Button("New thread", systemImage: "square.and.pencil", action: createPhoneThread)
                    .accessibilityIdentifier("create-phone-thread")
            } else {
                if session.canAdminister {
                    Button("New bot", systemImage: "square.and.pencil", action: createBot)
                }
                Button("New group", systemImage: "person.3") {
                    Haptics.selection()
                    showingNewGroup = true
                }
                if teamRoomsReady {
                    Button("New channel", systemImage: "number") { creatingTeamRoom = .channel }
                    Button("Join with a link", systemImage: "link") { joiningTeamRoom = true }
                }
            }
            if session.canAdminister {
                Button("New section", systemImage: "folder.badge.plus", action: openNewSection)
                    .disabled(!hasVisibleBots)
            }
            Divider()
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 19, weight: .medium))
                .foregroundStyle(Color.primary)
                .frame(width: 44, height: 44)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .glassCapsule()
        .accessibilityLabel("New conversation")
        .accessibilityIdentifier("create-menu")
    }

    private func createPhoneThread() {
        Haptics.selection()
        guard let bot = session.state.bot("iphone-chibi") else { return }
        Task {
            guard let updated = await session.createTask(for: bot, title: nil) else { return }
            path = []
            openChat(.bot(updated))
        }
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(Color.secondary)
                    .accessibilityHidden(true)
                TextField("Search", text: $query)
                    .submitLabel(.search)
                    .autocorrectionDisabled()
                    .focused($searchFocused)
                    .accessibilityIdentifier("home-search")
                if !query.isEmpty {
                    Button {
                        query = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill").foregroundStyle(Color.secondary)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear search")
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .glassCapsule(interactive: false)

            Button("Cancel") {
                query = ""
                searchOpen = false
                searchFocused = false
            }
            .foregroundStyle(Color.primary)
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
        .transition(.move(edge: .top).combined(with: .opacity))
    }

    // MARK: - Running work

    /// One quiet pill while something is working or waiting on you; absent
    /// otherwise. Tapping it lists every running thread.
    private var activityPill: AnyView? {
        let updates = session.state.updates.filter { $0.kind != .toReview }
        guard let first = updates.first else { return nil }
        let chats = Set(updates.map(\.chat.id)).count
        let text: String
        if first.kind == .needsYou {
            text = chats > 1
                ? String(localized: "\(first.chat.name) needs you · \(chats - 1) more")
                : String(localized: "\(first.chat.name) needs you")
        } else {
            text = chats > 1
                ? String(localized: "\(chats) bots working")
                : String(localized: "\(first.chat.name) is working")
        }
        return AnyView(
            Button {
                Haptics.selection()
                needsYouOnly = false
                showingUpdates = true
            } label: {
                HStack(spacing: 6) {
                    if first.kind == .needsYou {
                        Image(systemName: "hand.raised.fill")
                            .foregroundStyle(Color.orange)
                    } else {
                        ProgressView().controlSize(.mini)
                    }
                    Text(verbatim: text)
                        .lineLimit(1)
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(Color.secondary)
                .padding(.horizontal, 12)
                .padding(.vertical, 6)
                .frame(minHeight: 32)
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .glassCapsule()
            .frame(maxWidth: .infinity)
            .accessibilityLabel(text)
            .accessibilityHint("Shows what your bots are doing")
            .accessibilityIdentifier("updates-button")
        )
    }

    // MARK: - Pinned

    private func pinnedRow(_ pinned: [HomeEntry]) -> some View {
        let movable = session.isPhoneWorkspace ? [] : session.state.movablePins(in: pinned).map(\.id)
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 20) {
                ForEach(pinned) { entry in
                    Button {
                        open(entry)
                    } label: {
                        PinnedTile(entry: entry)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("pinned.\(entry.id)")
                    .modifier(PinMoveActions(entry: entry, movable: movable))
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 8)
        }
        .padding(.bottom, 6)
    }

    /// On every device's list, because the talks are on this iPhone only.
    private var pocketChibiRow: some View {
        Button { Task { await session.openPocketChibiChat() } } label: {
            HStack(spacing: 12) {
                Image("ChibiOrchestrator").resizable().scaledToFit().frame(width: 44, height: 44).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Pocket Chibi").font(.body.weight(.semibold)).foregroundStyle(Color.primary)
                    Text("What you said to it, on this iPhone").font(.subheadline).foregroundStyle(Color.secondary)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 20).frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("home.pocket-chibi")
    }

    // MARK: - List

    @ViewBuilder
    private func homeRows(_ entries: [HomeEntry]) -> some View {
        ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
            // Two columns: the open chat's row stays lightly tinted so the
            // list says which one is on the right. One column: the list is
            // off screen while a chat is open, so nothing to mark.
            let selected = layout.showsSplit && path.last?.id == entry.id
            Button {
                open(entry)
            } label: {
                HomeRow(entry: entry, last: index == entries.count - 1, selected: selected)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("home.\(entry.id)")
            .accessibilityAddTraits(selected ? .isSelected : [])
        }
    }

    @ViewBuilder
    private var teamSections: some View {
        let sections = session.state.sidebarSections
        let sectionIDs = Set(sections.flatMap { $0.chiefs.map(\.id) + $0.bots.map(\.id) + $0.channels.map(\.id) })
        let general = roster.all.filter { !sectionIDs.contains($0.id) }
        if !general.isEmpty {
            sectionLabel(Text("General")).padding(.vertical, 8)
            homeRows(general)
        }
        ForEach(sections) { section in
            let ids = Set(section.chiefs.map(\.id) + section.bots.map(\.id) + section.channels.map(\.id))
            sectionLabel(Text(verbatim: section.name)).padding(.vertical, 8)
            homeRows(roster.all.filter { ids.contains($0.id) })
        }
    }

    // MARK: - Channels and Team Rooms

    /// Team Rooms belong to the computer's Chibitek sign-in: only the
    /// owner's own (Administrator) pairing reaches them.
    private var teamRoomsReachable: Bool { !session.isPhoneWorkspace && session.canAdminister }

    private var teamRoomsReady: Bool {
        teamRoomsReachable && teamRooms?.enabled == true && teamRooms?.status?.state == "ready"
    }

    @ViewBuilder
    private var teamRoomSections: some View {
        if teamRoomsReady, let teamRooms {
            HStack {
                sectionLabel(Text("Channels"))
                Spacer()
                Menu {
                    Button("New channel", systemImage: "number") { creatingTeamRoom = .channel }
                    Button("New room", systemImage: "person.3") { creatingTeamRoom = .room }
                    Button("Join with a link", systemImage: "link") { joiningTeamRoom = true }
                } label: {
                    Image(systemName: "plus").font(.footnote.weight(.semibold))
                        .frame(width: 44, height: 32)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(Text("New room or channel"))
                .padding(.trailing, 8)
            }
            .padding(.top, 14)
            let channels = teamRooms.channels.filter { !$0.archived }
            if channels.isEmpty {
                Button { creatingTeamRoom = .channel } label: {
                    Label("Make a channel for your team", systemImage: "number")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 20)
            }
            ForEach(channels) { room in teamRoomButton(room) }
            let rooms = teamRooms.plainRooms.filter { !$0.archived }
            if !rooms.isEmpty {
                sectionLabel(Text("Team Rooms")).padding(.top, 14).padding(.bottom, 4)
                ForEach(rooms) { room in teamRoomButton(room) }
            }
        }
    }

    private func teamRoomButton(_ room: TeamRoomSummary) -> some View {
        Button {
            Haptics.selection()
            showTeamRoom(TeamRoomTarget(id: room.id, title: room.title))
        } label: {
            TeamRoomRow(room: room)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 20)
        .accessibilityIdentifier("team-room.\(room.id)")
    }

    private func showTeamRoom(_ target: TeamRoomTarget) {
        if layout.showsSplit { path = [] }
        openTeamRoom = target
        Task { await reloadTeamRooms() }
    }

    private func reloadTeamRooms() async {
        guard teamRoomsReachable, let list = await session.loadTeamRoomsQuietly() else { return }
        teamRooms = list
    }

    private func open(_ entry: HomeEntry) {
        Haptics.selection()
        openChat(entry.chat)
    }

    // MARK: - Search

    @ViewBuilder
    private var searchResults: some View {
        let chats = roster.all.filter(matches)
        if !chats.isEmpty {
            sectionLabel(Text("Chats")).padding(.top, 10).padding(.bottom, 4)
            homeRows(chats)
        }

        let threads = matchingThreads
        if !threads.isEmpty {
            sectionLabel(Text("Threads")).padding(.top, 14).padding(.bottom, 4)
            ForEach(threads, id: \.task.threadId) { match in
                if let projected = match.bot.projected(forThread: match.task.threadId) {
                    Button { openChat(.bot(projected)) } label: {
                        HStack(spacing: 12) {
                            BotAvatarView(bot: match.bot, size: 32, state: .idle, animated: false)
                            BotThreadRow(
                                task: match.task,
                                queued: session.state.pendingQueued[match.task.threadId]?.isEmpty == false
                            )
                        }
                        .padding(.vertical, 6)
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, 20)
                    .accessibilityIdentifier("thread.\(match.task.threadId)")
                }
            }
        }

        if !searchHits.isEmpty {
            HStack {
                sectionLabel(Text("Messages"))
                Spacer()
                if searching { ProgressView().controlSize(.small) }
            }
            .padding(.top, 14)
            .padding(.bottom, 4)

            ForEach(searchHits) { hit in
                Button {
                    Task {
                        if let chat = await session.open(hit) {
                            Haptics.selection()
                            openChat(chat)
                        }
                    }
                } label: {
                    SearchHitRow(hit: hit)
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 16)
            }
        } else if searching {
            ProgressView()
                .controlSize(.small)
                .frame(maxWidth: .infinity)
                .padding(.top, 24)
        }
    }

    private func matches(_ entry: HomeEntry) -> Bool {
        entry.chat.name.localizedCaseInsensitiveContains(query)
            || entry.chat.subtitle.localizedCaseInsensitiveContains(query)
            || entry.preview.localizedCaseInsensitiveContains(query)
    }

    /// Thread titles and folder names across every visible bot, so a
    /// thread is still one search away now that the home screen does not
    /// list them.
    private var matchingThreads: [(bot: Bot, task: BotTask)] {
        let queued = session.state.queuedThreadIds
        return session.state.bots.filter { $0.hidden != true && $0.tasks != nil }.flatMap { bot in
            bot.threadGroups(matching: query, queuedThreadIds: queued)
                .flatMap(\.tasks)
                .map { (bot: bot, task: $0) }
        }
    }

    // MARK: - Actions

    private var hasVisibleBots: Bool {
        session.state.bots.contains { $0.hidden != true }
    }

    private func openNewSection() {
        Haptics.selection()
        showingNewSection = true
    }

    private func createBot() {
        Task {
            if let bot = await session.createBot() {
                Haptics.success()
                openChat(.bot(bot))
            }
        }
    }

    // MARK: - Data

    /// The reader's activity level, which the roster preview folds by.
    private var activity: ActivityDetail { ActivityDetail.saved(activityDetail) }

    private var roster: HomeRoster { session.state.homeRoster(activity: activity) }

    private var rosterIsEmpty: Bool {
        if query.isEmpty {
            return session.state.rooms.isEmpty && !session.state.bots.contains { $0.hidden != true }
        }
        return !roster.all.contains(where: matches) && matchingThreads.isEmpty
            && searchHits.isEmpty && !searching
    }

    private func sectionLabel(_ text: Text) -> some View {
        text
            .textCase(.uppercase)
            .font(.footnote.weight(.semibold))
            .tracking(0.4)
            .foregroundStyle(Color.secondary)
            .padding(.horizontal, 20)
            .accessibilityAddTraits(.isHeader)
    }
}

// MARK: - Avatars, tiles and rows

/// A chat's face: a bot's own avatar (Chibi's built-in art included), or a
/// group's first two members overlapped.
struct HomeAvatar: View {
    let chat: Chat
    let size: CGFloat
    var state: MausState = .idle
    var animated = false
    @Environment(Session.self) private var session

    var body: some View {
        switch chat {
        case let .bot(bot):
            BotAvatarView(bot: bot, size: size, state: state, animated: animated)
        case let .room(room):
            let bots = room.memberIds.compactMap { session.state.bot($0) }
            ZStack {
                Circle().fill(Color.secondary.opacity(0.14))
                if let first = bots.first {
                    BotAvatarView(bot: first, size: size * 0.56, state: .happy, animated: false)
                        .offset(x: -size * 0.14, y: -size * 0.1)
                }
                if bots.count > 1 {
                    BotAvatarView(bot: bots[1], size: size * 0.48, state: .happy, animated: false)
                        .padding(2)
                        .background(Circle().fill(Color(uiColor: .systemBackground)))
                        .offset(x: size * 0.17, y: size * 0.14)
                }
                if bots.isEmpty {
                    Image(systemName: "person.3.fill")
                        .font(.system(size: size * 0.32))
                        .foregroundStyle(Color.secondary)
                }
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
        }
    }
}

/// A big pinned avatar with the name beneath it, the way a messaging app's
/// pinned row reads.
struct PinnedTile: View {
    let entry: HomeEntry
    @ScaledMetric(relativeTo: .body) private var size: CGFloat = 64
    @Environment(Session.self) private var session

    var body: some View {
        VStack(spacing: 6) {
            HomeAvatar(
                chat: entry.chat, size: size,
                state: MausState.forChat(entry.chat, in: session.state),
                animated: entry.working
            )
            .overlay(alignment: .topTrailing) { badge }

            Text(entry.chat.name)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Color.primary)
                .lineLimit(1)
        }
        .frame(width: size + 20)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(HomeRow.accessibilityText(entry))
        .accessibilityAddTraits(.isButton)
    }

    @ViewBuilder
    private var badge: some View {
        if entry.waiting {
            Image(systemName: "hand.raised.circle.fill")
                .font(.system(size: 18))
                .foregroundStyle(.white, Color.orange)
                .background(Circle().fill(Color(uiColor: .systemBackground)).padding(-2))
        } else if entry.unread {
            Circle()
                .fill(Color.accentColor)
                .frame(width: 14, height: 14)
                .overlay(Circle().stroke(Color(uiColor: .systemBackground), lineWidth: 2))
        }
    }
}

/// One bot or group chat: avatar, name, time, the newest message, and
/// whatever state its threads are in, folded into one line.
struct HomeRow: View {
    let entry: HomeEntry
    var last = false
    var selected = false
    @Environment(\.colorScheme) private var colorScheme
    @ScaledMetric(relativeTo: .body) private var avatarSize: CGFloat = 56
    @Environment(Session.self) private var session

    var body: some View {
        HStack(alignment: .center, spacing: 14) {
            HomeAvatar(
                chat: entry.chat, size: avatarSize,
                state: MausState.forChat(entry.chat, in: session.state),
                animated: entry.working
            )

            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(entry.chat.name)
                        .font(.body.weight(entry.unread ? .bold : .semibold))
                        .foregroundStyle(Color.primary)
                        .lineLimit(1)
                        .layoutPriority(1)
                    if entry.chat.isPersonalBot { PersonalBadge() }
                    Spacer(minLength: 4)
                    Text(RelativeStamp.list(entry.lastActivity))
                        .font(.subheadline)
                        .foregroundStyle(entry.unread ? Color.accentColor : Color.secondary)
                        .fixedSize()
                }

                HStack(alignment: .center, spacing: 6) {
                    status
                    Text(entry.preview.isEmpty ? " " : entry.preview)
                        .font(.subheadline)
                        .foregroundStyle(Color.secondary)
                        .lineLimit(2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if entry.unread {
                        Circle()
                            .fill(Color.accentColor)
                            .frame(width: 10, height: 10)
                            .accessibilityHidden(true)
                    }
                }
            }
            .padding(.vertical, 14)
            .overlay(alignment: .bottom) {
                if !last { Divider() }
            }
        }
        .padding(.horizontal, 20)
        .contentShape(Rectangle())
        // System blue follows the Appearance setting (light, dark or system)
        // on its own; the opacity just keeps it a wash rather than a block.
        .background {
            if selected {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(Color.blue.opacity(colorScheme == .dark ? 0.24 : 0.12))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.accessibilityText(entry))
        .accessibilityAddTraits(.isButton)
    }

    /// Waiting outranks working: it is the one that needs a person.
    @ViewBuilder
    private var status: some View {
        if entry.waiting {
            Label("Waiting on you", systemImage: "hand.raised.fill")
                .labelStyle(.titleAndIcon)
                .font(.caption.weight(.semibold))
                .foregroundStyle(Color.orange)
                .lineLimit(1)
                .fixedSize()
        } else if entry.working {
            ProgressView()
                .controlSize(.mini)
                .accessibilityHidden(true)
        }
    }

    static func accessibilityText(_ entry: HomeEntry) -> String {
        var parts = [entry.chat.name]
        if entry.chat.isPersonalBot { parts.append(String(localized: "Private")) }
        if entry.waiting { parts.append(String(localized: "Waiting on you")) }
        else if entry.working { parts.append(String(localized: "Working")) }
        if entry.unread { parts.append(String(localized: "Unread")) }
        if !entry.preview.isEmpty { parts.append(entry.preview) }
        let stamp = RelativeStamp.list(entry.lastActivity)
        if !stamp.isEmpty { parts.append(stamp) }
        return parts.joined(separator: ", ")
    }
}

/// The small "Private" badge on the Private Bot (shared/personal-bot.ts).
struct PersonalBadge: View {
    var body: some View {
        Label("Private", systemImage: "lock.fill")
            .labelStyle(.titleAndIcon)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Color.accentColor.opacity(0.15), in: Capsule())
            .lineLimit(1)
            .fixedSize()
            .accessibilityHidden(true)
    }
}

struct SearchHitRow: View {
    let hit: SearchHit

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: hit.role == .user ? "person.fill" : "bubble.left.fill")
                .foregroundStyle(Color.secondary)
                .frame(width: 26, height: 26)
                .background(Circle().fill(Color.secondary.opacity(0.13)))

            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(hit.name).font(.system(size: 15, weight: .semibold))
                    if let task = hit.task, !task.isEmpty {
                        Text(task).font(.system(size: 12)).foregroundStyle(Color.secondary)
                    }
                    Spacer()
                    Text(RelativeStamp.list(hit.at))
                        .font(.system(size: 12))
                        .foregroundStyle(Color.secondary)
                }
                Text(hit.snippet)
                    .font(.system(size: 14))
                    .foregroundStyle(Color.secondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }
}

/// Timestamps the way a messaging app writes them.
enum RelativeStamp {
    /// Roster: time today, weekday this week, date beyond that.
    static func list(_ at: Double) -> String {
        guard at > 0 else { return "" }
        let date = Date(timeIntervalSince1970: at / 1000)
        let calendar = Calendar.current
        if calendar.isDateInToday(date) {
            return date.formatted(date: .omitted, time: .shortened)
        }
        if calendar.isDateInYesterday(date) { return "Yesterday" }
        if let week = calendar.date(byAdding: .day, value: -6, to: Date()), date > week {
            return date.formatted(.dateTime.weekday(.wide))
        }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }

    /// In a transcript: enough to place a gap in the conversation.
    static func separator(_ date: Date) -> String {
        let calendar = Calendar.current
        let time = date.formatted(date: .omitted, time: .shortened)
        if calendar.isDateInToday(date) { return "Today \(time)" }
        if calendar.isDateInYesterday(date) { return "Yesterday \(time)" }
        return "\(date.formatted(.dateTime.day().month(.abbreviated))) \(time)"
    }
}


private struct ReadyQueueView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    private var entries: [(Bot, BotTask)] { Self.entries(session.state.bots) }

    static func entries(_ bots: [Bot]) -> [(Bot, BotTask)] {
        var rows: [(Bot, BotTask)] = []
        for bot in bots where bot.hidden != true {
            for task in bot.tasks ?? [] {
                if task.routineRunId != nil || task.archivedAt != nil { continue }
                if ["team incidents", "primary bot sweeps"].contains(task.title.lowercased()) { continue }
                rows.append((bot, task))
            }
        }
        return rows.sorted { a, b in
            if a.1.readyPriority != b.1.readyPriority { return a.1.readyPriority < b.1.readyPriority }
            let left = a.1.readyResult?.at ?? a.1.updatedAt ?? a.1.createdAt
            let right = b.1.readyResult?.at ?? b.1.updatedAt ?? b.1.createdAt
            return left == right ? a.1.threadId < b.1.threadId : left > right
        }
    }

    private func status(_ task: BotTask) -> String {
        switch task.readyPriority {
        case 0: return "Waiting for you"
        case 1: return "Ready to review"
        case 2: return "Working"
        default: return "Conversation"
        }
    }
    private func open(_ bot: Bot, _ task: BotTask) {
        Task {
            _ = await session.openThread(ThreadRef(botId: bot.id, threadId: task.threadId, title: task.title), shownBotId: nil)
            await session.reviewResult(botId: bot.id, task: task)
            dismiss()
        }
    }
    private func row(_ bot: Bot, _ task: BotTask) -> some View {
        Button { open(bot, task) } label: {
            VStack(alignment: .leading, spacing: 6) {
                Text(task.title).font(.body).foregroundStyle(.primary)
                Text(bot.name + " · " + status(task)).font(.subheadline).foregroundStyle(.secondary)
            }.fixedSize(horizontal: false, vertical: true).frame(minHeight: 44)
        }.buttonStyle(.plain)
    }
    var body: some View {
        NavigationStack {
            // Attention, not history: waiting, ready and working only. A finished
            // result older than 30 days is auto-closed by the server; old
            // approvals fold into one "Older items" group (ReadyQueue30Day).
            let split = ReadyQueue30Day.queue(entries, nowMillis: Date().timeIntervalSince1970 * 1000)
            let working = entries.filter { $0.1.readyPriority == 2 }
            List {
                if split.recent.isEmpty && split.older.isEmpty && working.isEmpty {
                    Text("All caught up").foregroundStyle(.secondary)
                }
                ForEach(split.recent + working, id: \.1.threadId) { entry in
                    row(entry.0, entry.1)
                }
                if !split.older.isEmpty {
                    DisclosureGroup("Older items (\(BadgeCount.text(split.older.count)))") {
                        ForEach(split.older, id: \.1.threadId) { entry in
                            row(entry.0, entry.1)
                        }
                    }
                    .accessibilityIdentifier("ready-queue-older")
                }
            }.navigationTitle("Ready for you")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}

/// Long-press Move Left / Move Right / Unpin (and the same VoiceOver
/// actions) on a pinned tile. Chibi always leads the row and pins itself
/// server-side, so it never offers Unpin. The order is shared with the
/// desktop, as is the `pinned: false` Unpin sends.
private struct PinMoveActions: ViewModifier {
    @Environment(Session.self) private var session
    let entry: HomeEntry
    let movable: [String]

    /// Chibi is the built-in orchestrator; unpinning it would not stick.
    private var unpinnable: Bool {
        guard !session.isPhoneWorkspace else { return false }
        if case let .bot(bot) = entry.chat { return bot.builtin == nil }
        return true
    }

    func body(content: Content) -> some View {
        let left = movable.contains(entry.id) && movable.first != entry.id
        let right = movable.contains(entry.id) && movable.last != entry.id
        let unpin = unpinnable
        if left || right || unpin {
            content
                .contextMenu {
                    if left { Button("Move Left", systemImage: "arrow.left") { move(-1) } }
                    if right { Button("Move Right", systemImage: "arrow.right") { move(1) } }
                    if unpin {
                        Button("Unpin", systemImage: "pin.slash", role: .destructive) {
                            Task {
                                if await session.unpin(entry) { Haptics.selection() }
                            }
                        }
                    }
                }
                .accessibilityAction(named: "Move left") { if left { move(-1) } }
                .accessibilityAction(named: "Move right") { if right { move(1) } }
                .accessibilityAction(named: "Unpin") {
                    if unpin {
                        Task {
                            if await session.unpin(entry) { Haptics.selection() }
                        }
                    }
                }
        } else {
            content
        }
    }

    private func move(_ direction: Int) {
        Task {
            if await session.movePinned(entry, by: direction) { Haptics.selection() }
        }
    }
}
