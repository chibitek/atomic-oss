import CompanionCore
import CoreImage.CIFilterBuiltins
import PhotosUI
import SwiftUI

/// Team Rooms and Channels through the paired computer
/// (docs/chibitek/team-room-plan.md, Section 8): read a room, reply,
/// @mention a bot, make a room or channel, invite people with a link, join
/// from a link, and add your own bots. Every person brings their own Chibi,
/// so bots are labeled with their owner. A bot's share settings stay on the
/// computer. A bot's approvals arrive as its own cards in its "Team Room"
/// conversation, answered like any other.
struct TeamRoomsView: View {
    @Environment(Session.self) private var session
    @State private var list: TeamRoomsList?
    @State private var loading = true
    @State private var creating: TeamRoomKind?
    @State private var joining = false
    @State private var opened: TeamRoomTarget?

    var body: some View {
        List {
            if let list, !list.enabled {
                ContentUnavailableView("Team Rooms are off", systemImage: "person.3",
                                       description: Text("Team Rooms are off on your computer."))
            } else if let status = list?.status, status.state != "ready" {
                ContentUnavailableView("Sign in on your computer", systemImage: "person.badge.key",
                                       description: Text("Team Rooms use your computer's chieOS sign-in. Sign in there first."))
            } else if let list, list.rooms.isEmpty, !loading {
                ContentUnavailableView {
                    Label("No rooms yet", systemImage: "person.3")
                } description: {
                    Text("Make a channel or room, or join one with an invite link.")
                } actions: {
                    Button("New channel") { creating = .channel }
                    Button("Join with a link") { joining = true }
                }
            } else if let list {
                if !list.channels.isEmpty {
                    Section("Channels") {
                        ForEach(list.channels) { room in
                            NavigationLink {
                                TeamRoomView(roomId: room.id, title: room.title)
                            } label: {
                                TeamRoomRow(room: room)
                            }
                        }
                    }
                }
                Section {
                    ForEach(list.plainRooms) { room in
                        NavigationLink {
                            TeamRoomView(roomId: room.id, title: room.title)
                        } label: {
                            TeamRoomRow(room: room)
                        }
                    }
                } header: {
                    if !list.plainRooms.isEmpty { Text("Rooms") }
                } footer: {
                    if let name = list.status?.name {
                        Text("Signed in on your computer as \(name)")
                    }
                }
            }
        }
        .navigationTitle("Team Rooms")
        .toolbar {
            if list?.enabled == true, list?.status?.state == "ready" {
                ToolbarItem(placement: .primaryAction) {
                    TeamRoomsCreateMenu(creating: $creating, joining: $joining)
                }
            }
        }
        .navigationDestination(item: $opened) { target in
            TeamRoomView(roomId: target.id, title: target.title)
        }
        .sheet(item: $creating) { kind in
            NewTeamRoomSheet(kind: kind) { target in
                creating = nil
                opened = target
                Task { await reload() }
            }
        }
        .sheet(isPresented: $joining) {
            TeamRoomJoinSheet(initialLink: "") { target in
                joining = false
                opened = target
                Task { await reload() }
            }
        }
        .task { await reload() }
        .refreshable { await reload() }
    }

    private func reload() async {
        list = await session.loadTeamRooms()
        loading = false
    }
}

/// A room to push, by id and title.
struct TeamRoomTarget: Hashable, Identifiable {
    let id: String
    let title: String
}

enum TeamRoomKind: String, Identifiable {
    case channel, room
    var id: String { rawValue }
}

/// "New channel", "New room", "Join with a link": the same three choices
/// wherever rooms are listed.
struct TeamRoomsCreateMenu: View {
    @Binding var creating: TeamRoomKind?
    @Binding var joining: Bool

    var body: some View {
        Menu {
            Button("New channel", systemImage: "number") { creating = .channel }
            Button("New room", systemImage: "person.3") { creating = .room }
            Button("Join with a link", systemImage: "link") { joining = true }
        } label: {
            Image(systemName: "plus")
        }
        .accessibilityLabel(Text("New room or channel"))
    }
}

struct TeamRoomRow: View {
    let room: TeamRoomSummary

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: room.isChannel ? "number" : "person.3")
                .foregroundStyle(.secondary)
                .frame(width: 24)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(room.title)
                    .fontWeight(room.unread > 0 ? .semibold : .regular)
                    .lineLimit(1)
                Text(room.companies.joined(separator: ", "))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer()
            if room.unread > 0 {
                Text("\(room.unread)")
                    .font(.caption2.bold())
                    .padding(.horizontal, 6)
                    .background(Capsule().fill(.tint))
                    .foregroundStyle(.white)
                    .accessibilityLabel(Text("\(room.unread) unread"))
            }
        }
    }
}

// MARK: - New room or channel

struct NewTeamRoomSheet: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    let kind: TeamRoomKind
    let onCreated: (TeamRoomTarget) -> Void
    @State private var title = ""
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(kind == .channel ? "Channel name" : "Room name", text: $title)
                        .onChange(of: title) { _, value in
                            if value.count > 120 { title = String(value.prefix(120)) }
                        }
                } footer: {
                    if kind == .channel {
                        Text("A channel is an ongoing space for your team. Everyone adds their own Chibi, and anyone you invite with a link can join.")
                    } else {
                        Text("A room is for one piece of work. Invite people with a link and add your bots.")
                    }
                }
            }
            .navigationTitle(kind == .channel ? "New channel" : "New room")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") { Task { await create() } }
                        .disabled(busy || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }

    private func create() async {
        let name = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        busy = true
        defer { busy = false }
        if let made = await session.teamRoomResult({ try await $0.createTeamRoom(title: name, channel: kind == .channel) }) {
            onCreated(TeamRoomTarget(id: made.roomId, title: name))
        }
    }
}

// MARK: - Join with a link

/// Paste, scan or open an invite link, see who is there, then join. A link
/// never joins by itself.
struct TeamRoomJoinSheet: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    let initialLink: String
    let onJoined: (TeamRoomTarget) -> Void
    @State private var link = ""
    @State private var preview: TeamRoomJoinPreview?
    @State private var previewedLink: String?
    @State private var loading = false
    @State private var scanning = false

    private var linkIsValid: Bool { TeamRoomInviteLink.token(from: link) != nil }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://auth.example.invalid/atomic/join/…", text: $link, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.URL)
                        .onChange(of: link) { _, _ in preview = nil; previewedLink = nil }
                    HStack {
                        Button("Paste", systemImage: "doc.on.clipboard") {
                            if let text = UIPasteboard.general.string { link = text.trimmingCharacters(in: .whitespacesAndNewlines) }
                        }
                        Spacer()
                        Button("Scan QR code", systemImage: "qrcode.viewfinder") { scanning = true }
                    }
                    .buttonStyle(.borderless)
                } header: {
                    Text("Invite link")
                } footer: {
                    if !link.isEmpty, !linkIsValid {
                        Text("This invite link is not valid.").foregroundStyle(.red)
                    }
                }

                if let preview {
                    if preview.crossCompany {
                        Section {
                            TeamRoomCrossCompanyBanner(companies: preview.companies)
                        }
                    }
                    Section {
                        Text(preview.room.title).font(.headline)
                        if let by = preview.invitedBy {
                            Text("Invited by \(by)").font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                    Section("People") {
                        ForEach(Array(preview.members.enumerated()), id: \.offset) { _, member in
                            Text("\(member.name) · \(member.company ?? String(localized: "No company"))")
                        }
                    }
                    Section("Bots") {
                        if preview.bots.isEmpty {
                            Text("No bots yet").foregroundStyle(.secondary)
                        } else {
                            ForEach(preview.bots) { bot in Text(bot.name) }
                        }
                    }
                    if !preview.canJoin {
                        Section {
                            Text(preview.reason ?? String(localized: "You can't join this room with this sign-in."))
                                .foregroundStyle(.red)
                        }
                    }
                } else if loading {
                    Section { ProgressView() }
                }
            }
            .navigationTitle("Join a room")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if let preview, previewedLink == link {
                        Button("Join") { Task { await join(preview) } }
                            .disabled(!preview.canJoin || loading)
                    } else {
                        Button("Preview") { Task { await loadPreview() } }
                            .disabled(!linkIsValid || loading)
                    }
                }
            }
            .sheet(isPresented: $scanning) {
                PairingScannerSheet(prompt: "Point the camera at the invite QR code") { payload in
                    guard TeamRoomInviteLink.token(from: payload) != nil else { return "That QR code is not an invite link." }
                    link = payload
                    Task { await loadPreview() }
                    return nil
                }
            }
            .task {
                if link.isEmpty, !initialLink.isEmpty {
                    link = initialLink
                    await loadPreview()
                }
            }
        }
    }

    private func loadPreview() async {
        let current = link
        guard TeamRoomInviteLink.token(from: current) != nil else { return }
        loading = true
        defer { loading = false }
        let result = await session.teamRoomResult { try await $0.previewTeamRoomJoin(link: current) }
        guard link == current else { return }
        preview = result
        previewedLink = result == nil ? nil : current
    }

    private func join(_ preview: TeamRoomJoinPreview) async {
        loading = true
        defer { loading = false }
        if let joined = await session.teamRoomResult({ try await $0.joinTeamRoom(link: link) }) {
            onJoined(TeamRoomTarget(id: joined.roomId, title: preview.room.title))
        }
    }
}

struct TeamRoomCrossCompanyBanner: View {
    let companies: [String]

    var body: some View {
        // No close button on purpose: the plan's banner cannot be dismissed.
        Label {
            Text("This room includes people from other companies: \(companies.joined(separator: ", ")).")
        } icon: {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
        }
        .font(.footnote)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - A room

struct TeamRoomView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    let roomId: String
    let title: String
    @State private var room: TeamRoomDetail?
    @State private var draft = ""
    @State private var sending = false
    @State private var attachments: [PendingMessageAttachment] = []
    /// One draft keeps one id until it is sent or changed, so a retry never posts it twice.
    @State private var draftId = UUID().uuidString
    @State private var preparing = false
    @State private var pickingPhotos = false
    @State private var pickingFiles = false
    @State private var pickedPhotos: [PhotosPickerItem] = []
    @State private var openingFile: String?
    @State private var preview: FilePreviewItem?
    @State private var showingMembers = false
    @State private var showingInvite = false
    @State private var confirmingLeave = false
    @State private var confirmingClose = false
    @State private var notice: LocalizedStringKey?

    var body: some View {
        VStack(spacing: 0) {
            if let room, room.crossCompany {
                TeamRoomCrossCompanyBanner(companies: room.companies)
                    .padding(10)
                    .background(Color.orange.opacity(0.12))
            }
            if let room, !room.bots.isEmpty {
                botStrip(room)
            }
            if let notice {
                Text(notice)
                    .font(.footnote)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .background(Color.secondary.opacity(0.1))
                    .task {
                        try? await Task.sleep(for: .seconds(3))
                        self.notice = nil
                    }
            }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        ForEach(room?.messages ?? []) { message in
                            TeamRoomMessageRow(roomId: roomId, message: message, openingFile: openingFile, open: open) {
                                Task { await saveToNexus(messageId: message.id) }
                            }
                                .id(message.id)
                        }
                        ForEach(room?.approvals ?? []) { approval in
                            Group {
                                if approval.isMine {
                                    Text("Waiting for you to approve: \(approval.summary)")
                                } else {
                                    Text("Waiting for \(approval.approverName) to approve: \(approval.summary)")
                                }
                            }
                                .font(.footnote)
                                .padding(8)
                                .background(RoundedRectangle(cornerRadius: 8).fill(Color.orange.opacity(0.12)))
                        }
                    }
                    .padding()
                }
                .onChange(of: room?.messages.last?.id) { _, last in
                    if let last { proxy.scrollTo(last, anchor: .bottom) }
                }
            }
            if room?.archived == false {
                let choices = TeamRoomMentions.choices(in: draft, names: room?.taggableNames ?? [])
                if !choices.isEmpty {
                    ScrollView(.horizontal) {
                        HStack {
                            ForEach(room?.bots.filter { choices.contains($0.displayName) } ?? []) { bot in
                                Button { mention(bot) } label: {
                                    Text(bot.available ? bot.displayName : "\(bot.displayName) · Away")
                                }
                                .buttonStyle(.bordered)
                                .accessibilityLabel(Text("Mention \(bot.displayName)"))
                            }
                            ForEach(room?.members.filter { !$0.isMe && choices.contains($0.name) } ?? []) { person in
                                Button(person.name) { draft = TeamRoomMentions.inserting(person.name, into: draft) }
                                    .buttonStyle(.bordered)
                                    .accessibilityLabel(Text("Mention \(person.name)"))
                            }
                            ForEach(room?.groupTags.filter { choices.contains($0) } ?? [], id: \.self) { tag in
                                Button { draft = TeamRoomMentions.inserting(tag, into: draft) } label: {
                                    Label("@\(tag)", systemImage: "person.3")
                                }
                                .buttonStyle(.bordered)
                                .accessibilityLabel(Text("Mention \(tag)"))
                            }
                        }
                    }
                    .padding(.horizontal, 10)
                }
                if !attachments.isEmpty || preparing {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(attachments) { attachment in
                                PendingAttachmentChip(attachment: attachment) {
                                    guard !sending else { return }
                                    attachments.removeAll { $0.id == attachment.id }
                                }
                            }
                            if preparing { ProgressView() }
                        }
                        .padding(.horizontal, 10)
                    }
                }
                HStack(alignment: .bottom) {
                    if room?.sendsFiles == true {
                        Menu {
                            Button("Photo Library", systemImage: "photo.on.rectangle") { pickingPhotos = true }
                            Button("Choose File", systemImage: "paperclip") { pickingFiles = true }
                        } label: {
                            Image(systemName: "plus.circle.fill").font(.title2).foregroundStyle(.secondary)
                        }
                        .accessibilityLabel(Text("Attach a file"))
                        .disabled(sending || preparing || attachments.count >= AttachmentPolicy.maximumItems)
                    }
                    TextField("Message the room. Use @ to tag a bot or a person.", text: $draft, axis: .vertical)
                        .textFieldStyle(.roundedBorder)
                        .lineLimit(1...5)
                    Button {
                        Task { await send() }
                    } label: {
                        Image(systemName: "arrow.up.circle.fill").font(.title2)
                    }
                    .accessibilityLabel(Text("Send"))
                    .disabled(sending || preparing || (attachments.isEmpty && draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                }
                .padding(10)
            } else if room?.archived == true {
                Text("This room is closed. You can still read it.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(10)
            }
        }
        .photosPicker(isPresented: $pickingPhotos, selection: $pickedPhotos,
                      maxSelectionCount: max(1, AttachmentPolicy.maximumItems - attachments.count),
                      matching: .images, preferredItemEncoding: .current)
        .onChange(of: pickedPhotos) { _, items in
            guard !items.isEmpty else { return }
            Task {
                await attach { try await AttachmentImporter.photos(items, addingTo: attachments) }
                pickedPhotos = []
            }
        }
        .fileImporter(isPresented: $pickingFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            Task { await attach { try await AttachmentImporter.files(result.get(), addingTo: attachments) } }
        }
        .fullScreenCover(item: $preview) { item in FilePreviewView(item: item) { preview = nil } }
        .onChange(of: draft) { draftId = UUID().uuidString }
        .onChange(of: attachments) { draftId = UUID().uuidString }
        .navigationTitle(room?.title ?? title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let room {
                ToolbarItem(placement: .primaryAction) { roomMenu(room) }
            }
        }
        .sheet(isPresented: $showingMembers) {
            if let room {
                TeamRoomMembersSheet(room: room) { await reload() }
            }
        }
        .sheet(isPresented: $showingInvite) {
            TeamRoomInviteSheet(roomId: roomId, title: room?.title ?? title)
        }
        .confirmationDialog("Leave this room?", isPresented: $confirmingLeave, titleVisibility: .visible) {
            Button("Leave", role: .destructive) {
                Task {
                    if await session.teamRoomAction({ try await $0.leaveTeamRoom(id: roomId) }) { dismiss() }
                }
            }
        } message: {
            Text("Your bots leave with you. You need a new invite link to come back.")
        }
        .confirmationDialog("Close this room for everyone?", isPresented: $confirmingClose, titleVisibility: .visible) {
            Button("Close room", role: .destructive) {
                Task { await act { try await $0.archiveTeamRoom(id: roomId) } }
            }
        } message: {
            Text("No one can post after this. Everyone can still read it.")
        }
        .task {
            // The computer pushes no room frames to the phone; a short poll
            // while the room is open keeps it current.
            while !Task.isCancelled {
                await reload()
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    /// Who is answering here, named "Chibi · Owner" by the computer since
    /// every person brings their own. Tap to @mention; hold for remove.
    private func botStrip(_ room: TeamRoomDetail) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(room.bots) { bot in
                    Button {
                        mention(bot)
                    } label: {
                        HStack(spacing: 4) {
                            Circle()
                                .fill(bot.available ? Color.green : Color.secondary.opacity(0.4))
                                .frame(width: 7, height: 7)
                            Text(bot.displayName).lineLimit(1)
                            if !bot.available {
                                Text("away").foregroundStyle(.secondary)
                            }
                        }
                        .font(.caption)
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(Capsule().fill(Color.secondary.opacity(0.12)))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(Text(bot.available ? "Mention \(bot.displayName)" : "Mention \(bot.displayName), away"))
                    .contextMenu {
                        Button("Mention", systemImage: "at") { mention(bot) }
                        if (bot.isMine || room.isOwner) && !room.archived {
                            Button("Remove from room", systemImage: "minus.circle", role: .destructive) {
                                Task { await act { try await $0.removeTeamRoomBot(roomBotId: bot.id) } }
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
        }
    }

    private func roomMenu(_ room: TeamRoomDetail) -> some View {
        Menu {
            Button("People and bots", systemImage: "person.2") { showingMembers = true }
            if room.isOwner && !room.archived {
                Button("Invite people", systemImage: "link") { showingInvite = true }
            }
            if !room.archived {
                let addable = room.addableBots(from: session.state.bots)
                Menu {
                    ForEach(addable) { bot in
                        Button(bot.name) {
                            Task { await act({ try await $0.addTeamRoomBot(id: roomId, botId: bot.id) }, done: "\(bot.name) joined the room") }
                        }
                    }
                    Section {
                        Text(room.isChannel
                             ? "In a channel, each person adds their own Chibi. Your Private Bot never joins a room."
                             : "Your Private Bot never joins a room.")
                    }
                } label: {
                    Label("Add my bot", systemImage: "plus.bubble")
                }
            }
            Button("Save room to Nexus", systemImage: "tray.and.arrow.down") {
                Task { await saveToNexus(messageId: nil) }
            }
            Divider()
            if room.isOwner {
                if !room.archived {
                    Button("Close room", systemImage: "archivebox", role: .destructive) { confirmingClose = true }
                }
            } else {
                Button("Leave", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { confirmingLeave = true }
            }
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .accessibilityLabel(Text("Room options"))
    }

    private func mention(_ bot: TeamRoomBot) {
        draft = TeamRoomMentions.inserting(bot.displayName, into: draft)
    }

    private func act(_ work: @escaping (CompanionClient) async throws -> Void, done: LocalizedStringKey? = nil) async {
        if await session.teamRoomAction(work), let done { notice = done }
        await reload()
    }

    private func saveToNexus(messageId: String?) async {
        await act({ try await $0.saveTeamRoomToNexus(id: roomId, messageId: messageId) }, done: "Saved to your Nexus")
    }

    private func reload() async {
        guard let loaded = await session.loadTeamRoom(roomId) else { return }
        let grew = loaded.messages.count != room?.messages.count
        room = loaded
        if grew { await session.markTeamRoomRead(roomId) }
    }

    private func attach(_ pick: () async throws -> [PendingMessageAttachment]) async {
        preparing = true
        defer { preparing = false }
        do {
            let picked = try await pick()
            if let large = picked.first(where: { $0.bytes > AttachmentPolicy.maximumTeamRoomFileBytes }) {
                throw AttachmentPolicyError.itemTooLarge(name: large.name, limitMB: 25)
            }
            attachments += picked
        } catch is CancellationError {
        } catch { session.actionError = error.localizedDescription }
    }

    private func open(_ file: TeamRoomFile) {
        guard openingFile == nil else { return }
        openingFile = file.id
        Task {
            preview = await session.previewTeamRoomFile(roomId: roomId, file: file)
            openingFile = nil
        }
    }

    private func send() async {
        let body = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty || !attachments.isEmpty else { return }
        sending = true
        if await session.postTeamRoom(roomId, body: body, attachments: attachments, clientMsgId: draftId) {
            draft = ""
            attachments = []
        }
        sending = false
        await reload()
    }
}

// MARK: - People and bots

struct TeamRoomMembersSheet: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State var room: TeamRoomDetail
    let changed: () async -> Void

    var body: some View {
        NavigationStack {
            List {
                Section("People") {
                    ForEach(room.members) { member in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(member.isMe ? "\(member.name) (you)" : member.name)
                                Text(member.company).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if member.role == "owner" {
                                Text("Owner").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .swipeActions {
                            if room.isOwner && !member.isMe && !room.archived {
                                Button("Remove", role: .destructive) {
                                    Task { await act { try await $0.removeTeamRoomMember(id: room.id, userId: member.userId) } }
                                }
                            }
                        }
                    }
                }
                Section {
                    ForEach(room.bots) { bot in
                        HStack {
                            Text(bot.displayName)
                            Spacer()
                            if !bot.available { Text("away").font(.caption).foregroundStyle(.secondary) }
                        }
                        .swipeActions {
                            if (bot.isMine || room.isOwner) && !room.archived {
                                Button("Remove", role: .destructive) {
                                    Task { await act { try await $0.removeTeamRoomBot(roomBotId: bot.id) } }
                                }
                            }
                        }
                    }
                } header: {
                    Text("Bots")
                } footer: {
                    Text("Each bot answers for its owner and shares only what its owner allows. Share settings are on the owner's computer.")
                }
            }
            .navigationTitle("People and bots")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }

    private func act(_ work: @escaping (CompanionClient) async throws -> Void) async {
        guard await session.teamRoomAction(work) else { return }
        await changed()
        if let fresh = await session.loadTeamRoom(room.id) { room = fresh }
    }
}

// MARK: - Invite links

struct TeamRoomInviteSheet: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    let roomId: String
    let title: String
    @State private var expiryDays = TeamRoomInviteLink.defaultExpiryDays
    @State private var maxUses: Int? = TeamRoomInviteLink.defaultMaxUses
    @State private var link: String?
    @State private var invites: TeamRoomInvites?
    @State private var busy = false
    @State private var copied = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Expires", selection: $expiryDays) {
                        Text("In 1 day").tag(1)
                        Text("In 7 days").tag(7)
                        Text("In 30 days").tag(30)
                    }
                    Picker("Uses", selection: $maxUses) {
                        Text("1 person").tag(Int?.some(1))
                        Text("10 people").tag(Int?.some(10))
                        Text("No limit").tag(Int?.none)
                    }
                    Button("Create link", systemImage: "link") { Task { await create() } }
                        .disabled(busy)
                } footer: {
                    Text("Anyone with the link can see who is in the room before joining. Send it only to the people you mean.")
                }

                if let link {
                    Section("New link") {
                        Text(link).font(.footnote.monospaced()).textSelection(.enabled)
                        if let qr = Self.qrCode(link) {
                            Image(uiImage: qr)
                                .interpolation(.none)
                                .resizable()
                                .scaledToFit()
                                .frame(maxWidth: 200)
                                .frame(maxWidth: .infinity)
                                .accessibilityLabel(Text("QR code for the invite link"))
                        }
                        HStack {
                            Button(copied ? LocalizedStringKey("Copied") : LocalizedStringKey("Copy"), systemImage: "doc.on.doc") {
                                UIPasteboard.general.string = link
                                copied = true
                            }
                            Spacer()
                            if let url = URL(string: link) {
                                ShareLink(item: url, subject: Text(title), message: Text("Join \(title) in Atomic")) {
                                    Label("Share", systemImage: "square.and.arrow.up")
                                }
                            }
                        }
                        .buttonStyle(.borderless)
                    }
                }

                Section("Links") {
                    if let invites, invites.invites.isEmpty {
                        Text("No links yet").foregroundStyle(.secondary)
                    }
                    ForEach(invites?.invites ?? []) { invite in
                        inviteRow(invite)
                    }
                }
            }
            .navigationTitle("Invite people")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
            .task { await load() }
        }
    }

    private func inviteRow(_ invite: TeamRoomInvite) -> some View {
        let state = invite.state()
        let joined = (invites?.joined ?? []).filter { $0.inviteId == invite.id }
        return VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(Self.label(state))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(state == .active ? Color.primary : Color.secondary)
                Spacer()
                if invite.revokedAt == nil, state != .expired {
                    Button("Turn off", role: .destructive) { Task { await revoke(invite.id) } }
                        .buttonStyle(.borderless)
                        .font(.subheadline)
                }
            }
            Group {
                if let max = invite.maxUses {
                    Text("Used \(invite.uses) of \(max)")
                } else {
                    Text("Used \(invite.uses), no limit")
                }
            }
            .font(.caption).foregroundStyle(.secondary)
            if let until = invite.expiresDate {
                Text("Until \(until.formatted(date: .abbreviated, time: .shortened))")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if !joined.isEmpty {
                Text("Joined: \(joined.map { "\($0.name)\($0.company.map { " (\($0))" } ?? "")" }.joined(separator: ", "))")
                    .font(.caption)
            }
        }
    }

    private static func label(_ state: TeamRoomInvite.State) -> LocalizedStringKey {
        switch state {
        case .active: "Active"
        case .revoked: "Turned off"
        case .expired: "Expired"
        case .usedUp: "Used up"
        }
    }

    static func qrCode(_ text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 8, y: 8)),
              let image = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return UIImage(cgImage: image)
    }

    private func load() async {
        invites = await session.teamRoomResult { try await $0.teamRoomInvites(id: roomId) }
    }

    private func create() async {
        busy = true
        defer { busy = false }
        let days = expiryDays
        let uses = maxUses
        if let made = await session.teamRoomResult({ try await $0.createTeamRoomInvite(id: roomId, expiryDays: days, maxUses: uses) }) {
            link = made.link
            copied = false
        }
        await load()
    }

    private func revoke(_ inviteId: String) async {
        await session.teamRoomAction { try await $0.revokeTeamRoomInvite(inviteId: inviteId) }
        await load()
    }
}

private struct TeamRoomMessageRow: View {
    let roomId: String
    let message: TeamRoomMessage
    let openingFile: String?
    let open: (TeamRoomFile) -> Void
    let saveToNexus: () -> Void

    var body: some View {
        if message.kind == "system" {
            Text(message.body)
                .font(.footnote.italic())
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
        } else {
            VStack(alignment: .leading, spacing: 2) {
                // The menu sits on the name: the text below keeps its own
                // touch-and-hold selection.
                Menu {
                    Button("Save to Nexus", systemImage: "tray.and.arrow.down", action: saveToNexus)
                    Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.body }
                } label: {
                    Text(message.author)
                        .font(.caption.bold())
                        .foregroundStyle(message.kind == "bot" ? Color.accentColor : Color.primary)
                }
                .accessibilityHint(Text("Save to Nexus or copy"))
                // Selectable by touch and hold, with links that open in the
                // browser or copy from a long-press menu.
                if !message.words.isEmpty {
                    SelectableInlineText(source: message.words, markdown: false, style: .body)
                }
                ForEach(message.files ?? []) { file in
                    TeamRoomFileCard(roomId: roomId, file: file, opening: openingFile == file.id) { open(file) }
                }
                if message.turnStatus == "waiting_approval" {
                    Text("Waiting for the bot's owner to approve")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                } else if message.turnStatus != nil {
                    Text("A bot is answering")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}

/// A file in a room: a picture shows itself, anything else its name and
/// size. Tapping opens it, where it can be shared or saved.
private struct TeamRoomFileCard: View {
    @Environment(Session.self) private var session
    let roomId: String
    let file: TeamRoomFile
    let opening: Bool
    let open: () -> Void
    @State private var picture: UIImage?

    var body: some View {
        Button(action: open) {
            if let picture {
                Image(uiImage: picture)
                    .resizable().scaledToFill()
                    .frame(maxWidth: 240).frame(height: 176)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .contentShape(RoundedRectangle(cornerRadius: 12))
            } else {
                HStack(spacing: 8) {
                    Image(systemName: file.isPicture ? "photo" : "doc.fill").foregroundStyle(Color.accentColor)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(file.name).font(.footnote.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                        Text(ByteCountFormatter.string(fromByteCount: Int64(file.size), countStyle: .file))
                            .font(.caption2).foregroundStyle(.secondary)
                    }
                    if opening { ProgressView() }
                }
                .padding(.horizontal, 10)
                // A picture keeps the height it will have, so nothing jumps.
                .frame(height: file.isPicture ? 176 : 48)
                .frame(maxWidth: 280, alignment: .leading)
                .background(Color.secondary.opacity(0.10), in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .buttonStyle(.plain)
        .padding(.top, 4)
        .accessibilityLabel(Text("Open \(file.name)"))
        .task {
            guard file.isPicture, picture == nil, let data = try? await session.teamRoomFile(roomId: roomId, file: file).data else { return }
            picture = await UIImage(data: data)?.byPreparingThumbnail(ofSize: CGSize(width: 720, height: 720 * 1.5))
        }
    }
}
