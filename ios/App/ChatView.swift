// One conversation: the transcript, the approval cards, and the composer.
//
// The transcript is whatever the harness folded — settled text, tool chips,
// option cards, screenshots. This renders those and nothing else; it does
// not re-derive anything from provider events, because the server already
// did that and having two folds is how two clients start disagreeing.
import SwiftUI
import CompanionCore
import PhotosUI
import UniformTypeIdentifiers
import ImageIO
// Unconditional, because the uses below are: `Color(uiColor:)` and
// `UIImage(data:)` are reached on every path through this file. A
// `canImport` guard around the import alone does not make the file portable
// — it only moves the failure from "no such module" to "no such type", and
// hides that this view is iOS-only behind something that looks like it
// isn't. The App target is iOS; CompanionCore is where the portable half
// lives.
import UIKit
import AVFoundation

struct ChatView: View {
    let chat: Chat
    @Binding var shortcutAction: DuoChatAction?
    @State private var selectedThreadId: String
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var draft = ""
    @State private var showingYouTube = false
    @State private var youTubeThreadID: String?
    @State private var showingTasks = false
    @State private var showingRepos = false
    @State private var showingModelName = false
    @StateObject private var modeState = BotWorkModeState()
    @State private var modeRetry = 0
    @State private var pendingMode: BotWorkModeConfirmation?
    @State private var changingMode = false
    @State private var showingComputer = false
    @State private var showingPlus = false
    @State private var pendingPlusAction: (() -> Void)?
    @State private var showingProfile = false
    @State private var showingModelChooser = false
    @State private var showCommandHUD = false
    @State private var shareFile: ShareFile?
    @State private var showingPhotoPicker = false
    @State private var showingFileImporter = false
    @State private var selectedPhotos: [PhotosPickerItem] = []
    @State private var attachments: [PendingMessageAttachment] = []
    private struct ComposerSnapshot {
        var text = ""
        var attachments: [PendingMessageAttachment] = []
        var error: String?
    }
    @State private var threadDrafts: [String: ComposerSnapshot] = [:]
    @State private var preparingAttachments = false
    @State private var sendingMessage = false
    @State private var attachmentError: String?
    @State private var openingFileName: String?
    @State private var fileOpenError: String?
    @State private var filePreview: FilePreviewItem?
    @State private var fileDownloadTask: Task<Void, Never>?
    @State private var fileDownloadRequestID: UUID?
    @State private var threadOpenTask: Task<Void, Never>?
    @FocusState private var composerFocused: Bool
    /// The message the next send answers (Reply in a message's menu).
    @State private var replyingTo: Session.ComposerReply?
    /// Held messages shown in full while typing (the chip expands them).
    @State private var queueExpanded = false
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @StateObject private var dictation = SpeechDictation()
    @StateObject private var watchPlayer = WatchPlayerController()
    /// The opening beat: the island grows with the bot's face in it, then
    /// shrinks away as the face settles into the header. `facePhase` is 1
    /// with the face in the island, 0 with it home in the header.
    @State private var islandExpanded = false
    @State private var islandVisible = false
    @State private var facePhase: CGFloat = 0

    @AppStorage(PrefKey.islandIntro) private var islandIntro = IslandIntro.oncePerBot.rawValue
    @AppStorage(PrefKey.islandSeen) private var islandSeen = ""
    @AppStorage(PrefKey.activityDetail) private var activityDetail = ActivityDetail.hidden.rawValue
    @AppStorage(PrefKey.quickReplies) private var quickReplies = ""
    @AppStorage(PrefKey.onDeviceIntelligence) private var onDeviceEnabled = true
    @AppStorage(PrefKey.engineSwitchBanner) private var engineSwitchBanner = true
    @State private var onDeviceWorking = false
    /// The composer holds text written on this phone, not yet edited away.
    @State private var onDeviceDraft = false
    @State private var showingTranslate = false

    init(chat: Chat, shortcutAction: Binding<DuoChatAction?> = .constant(nil)) {
        self.chat = chat
        _shortcutAction = shortcutAction
        _selectedThreadId = State(initialValue: chat.threadId)
    }

    /// The live bubble's scroll target. A constant because there is at most
    /// one per chat and it has no message id to borrow.
    static let liveBubbleId = "companion.live"

    /// The live chat record, so busy/unread stay current as frames land.
    private var current: Chat {
        switch chat {
        case let .bot(bot):
            if let view = session.state.bot(bot.id)?.projected(forThread: selectedThreadId) { return .bot(view) }
            // Keep the exact target until a removed thread dismisses. Never
            // briefly fall back to a sibling while the view is closing.
            var removed = bot
            removed.threadId = selectedThreadId
            removed.busy = false
            return .bot(removed)
        case let .room(room):
            return session.state.rooms.first { $0.id == room.id }.map(Chat.room) ?? chat
        }
    }

    /// Bot selection is local to this screen; another device's navigation
    /// must not move a draft, approval, or Stop action to a different thread.
    private var threadId: String { current.threadId }

    /// The video when this thread is a Watch-Along session.
    private var watchVideo: WatchVideo? {
        guard case let .bot(bot) = current else { return nil }
        return WatchAlong.video(for: bot.tasks?.first { $0.threadId == threadId })
    }

    private var selectedThreadWasRemoved: Bool {
        switch chat {
        case let .bot(bot):
            guard let live = session.state.bot(bot.id) else { return true }
            return live.tasks.map { !$0.contains { $0.threadId == selectedThreadId } } ?? false
        case let .room(room):
            // A room follows its own selected thread; only the room going
            // (deleted, or its last thread gone) leaves nothing to show.
            return !session.state.rooms.contains { $0.id == room.id }
        }
    }

    /// A task changes a bot's thread, but it does not make it a new bot.
    /// Intro history follows the chat itself so switching tasks cannot replay
    /// a once-per-bot greeting.
    private var islandIntroID: String {
        switch current {
        case let .bot(bot): "bot.\(bot.id)"
        case let .room(room): "room.\(room.id)"
        }
    }

    private var messages: [Message] {
        session.state.visibleTranscript(forThread: threadId)
    }

    /// The transcript as the reader has asked to see it: every chip, folded
    /// runs, or none at all.
    private var rows: [TranscriptRow] {
        transcriptRows(messages, detail: ActivityDetail.saved(activityDetail))
    }

    /// The composer's chip row, as edited in Settings.
    private var storedChips: [ActionChipItem] {
        QuickReply.decode(quickReplies).map {
            ActionChipItem(id: $0.id, title: $0.title, icon: $0.icon, prompt: $0.prompt)
        }
    }

    /// Unread elsewhere — what the back pill's badge counts, like Messages.
    private var unreadElsewhere: Int {
        let mine = current.unread ? 1 : 0
        return max(0, session.state.unreadCount - mine)
    }

    @ViewBuilder private var conversationLayout: some View {
        // Read the transcript once for this render. Pagination changes the
        // array as a unit; repeatedly reaching through ObservableObject for
        // every row only recomputes the same value.
        let transcript = rows
        // A VStack with the composer as a sibling, rather than a scroll view
        // with `.safeAreaInset`. The inset version sized itself to its
        // content, so a short transcript left the composer floating in the
        // middle of the screen with black beneath it. Here the scroll area is
        // explicitly told to take everything the composer does not.
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    // VStack, not LazyVStack. A lazy stack does not know how
                    // tall it is until its rows have been built, so
                    // `.defaultScrollAnchor(.bottom)` anchors against an
                    // estimate and the chat opens somewhere in the middle of
                    // the conversation. Building all of it up front makes the
                    // height exact and the anchor land on the newest message.
                    // A thread holds 50 messages until you ask for more, so
                    // there is nothing here worth being lazy about.
                    VStack(alignment: .leading, spacing: 6) {
                        // Only a preview tail is held until the page arrives.
                        if !session.state.hasLoadedPage(forThread: threadId) {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                        } else if session.state.hasMore[threadId] == true {
                            Button("Load earlier messages") {
                                // keep the reader where they were: after older
                                // messages are prepended, sit back on the one
                                // that used to be at the top
                                let anchor = transcript.first?.id
                                Task {
                                    await session.loadOlder(threadId: threadId)
                                    if let anchor { proxy.scrollTo(anchor, anchor: .top) }
                                }
                            }
                            .font(.footnote)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                        }

                        // Its own Equatable view: a keystroke re-renders
                        // ChatView, and without this every bubble rebuilt
                        // with it, which is what made typing lag.
                        TranscriptRowsView(
                            transcript: transcript,
                            versionGroups: session.state.versionGroups(inThread: threadId),
                            chat: current,
                            openLink: openLink,
                            openThread: openThread
                        )
                        .equatable()

                        // The reply as it is typed. It sits after the last
                        // settled message and disappears the moment the real
                        // one arrives — the store clears it on the same frame
                        // that appends the message, so there is never a beat
                        // where both are on screen.
                        if let live = session.state.streaming[threadId], !live.isEmpty {
                            StreamingBubble(text: live, reasoning: nil, color: current.color)
                                .id(Self.liveBubbleId)
                        } else if ActivityDetail.saved(activityDetail) != .hidden, let thinking = session.state.reasoning[threadId], !thinking.isEmpty {
                            // Only while there is no answer yet. Once tokens
                            // of the reply exist, the reasoning is behind us
                            // and showing both is just noise.
                            StreamingBubble(text: nil, reasoning: thinking, color: current.color)
                                .id(Self.liveBubbleId)
                        } else if current.busy {
                            TypingIndicatorView(tintColor: MausPalette.color(current.color))
                                .id(Self.liveBubbleId)
                                .accessibilityLabel("\(current.name) is working")
                        }

                        ForEach(session.localAnswers[threadId] ?? []) { answer in
                            LocalAnswerBubble(answer: answer, computerName: session.connection?.displayTitle) {
                                session.dismissLocalAnswer(answer, threadId: threadId)
                            }
                            .id(answer.id)
                        }
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 8)
                    .frame(maxWidth: CompanionLayout.chatWidth, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                // Reserve the complete header, including thread and model controls.
                // Floating controls otherwise cover messages when the keyboard opens.
                .safeAreaInset(edge: .top, spacing: 0) {
                    VStack(spacing: 0) {
                        // A short screen (landscape iPhone, folded wide)
                        // gives the header's height to the transcript while
                        // typing; dragging the keyboard away brings it back.
                        if !(composerFocused && verticalSizeClass == .compact) {
                            headerBar
                        }
                        if let watchVideo {
                            WatchStage(video: watchVideo, typing: composerFocused, controller: watchPlayer)
                        }
                    }
                    .background(.background)
                }
                .overlay(alignment: .top) {
                    // One face, in one layer, measured from the screen's top
                    // edge: it sits in the island while that is open and
                    // glides into its header slot when the island lets go.
                    GeometryReader { geometry in
                        // Under the workspace picker this view does not reach
                        // the screen's top edge, so the header slot is this
                        // view's own top, not the bottom of the status bar.
                        let screenTop = geometry.frame(in: .global).minY
                        let topInset = IslandGeometry.topInset
                        let hasIsland = IslandGeometry.hasIsland(topInset: topInset)
                        let islandSide: CGFloat = 220
                        // centred in the part of the square the hardware island does not cover
                        let islandFaceCentre = IslandGeometry.top + IslandGeometry.size.height + (islandSide - IslandGeometry.size.height) / 2
                        let headerFaceCentre = max(topInset, screenTop) + 26
                        let faceSize = 60 + 72 * facePhase
                        let faceCentre = headerFaceCentre + (islandFaceCentre - headerFaceCentre) * facePhase
                        ZStack(alignment: .top) {
                            if islandVisible {
                                IslandShell(expanded: islandExpanded, hasIsland: hasIsland, expandedSize: CGSize(width: islandSide, height: islandSide)) {
                                    Color.clear
                                }
                            }
                            ChatAvatarView(chat: current, size: faceSize, state: MausState.forChat(current, in: session.state), animated: MausState.forChat(current, in: session.state).showsActivity || islandExpanded, comets: islandExpanded)
                                .opacity(islandVisible ? 1 : 0)
                                .offset(y: faceCentre - faceSize / 2)
                                .allowsHitTesting(false)
                        }
                        .frame(maxWidth: .infinity, alignment: .top)
                        .offset(y: -screenTop)
                    }
                    .ignoresSafeArea(edges: .top)
                    .allowsHitTesting(false)
                }
                .task {
                    // grow, hold a beat, shrink — the face rides along
                    guard CompanionLayout.supportsIslandPresentation, !reduceMotion else { return }
                    // The intro is a greeting, and a greeting repeated every
                    // time you open a chat stops being one.
                    let intro = IslandIntro(rawValue: islandIntro) ?? .oncePerBot
                    switch intro {
                    case .never:
                        return
                    case .oncePerBot:
                        guard !IslandSeen.contains(islandIntroID, in: islandSeen) else { return }
                        islandSeen = IslandSeen.adding(islandIntroID, to: islandSeen)
                    case .always:
                        break
                    }
                    islandVisible = true
                    try? await Task.sleep(for: .milliseconds(40))
                    withAnimation(.spring(response: 0.5, dampingFraction: 0.8)) { islandExpanded = true; facePhase = 1 }
                    try? await Task.sleep(for: .milliseconds(1000))
                    withAnimation(.spring(response: 0.55, dampingFraction: 0.82)) { islandExpanded = false; facePhase = 0 }
                    try? await Task.sleep(for: .milliseconds(600))
                    islandVisible = false
                }
                // A conversation grows from the bottom: a transcript shorter
                // than the screen rests at the bottom, and opening a chat
                // starts on the newest message rather than the oldest.
                .defaultScrollAnchor(.bottom)
                // Tapping the transcript puts the keyboard away. The composer
                // is a sibling of this scroll view rather than inside it, so
                // nothing else here drops its focus — until this, the only way
                // back to the whole conversation was to leave the chat.
                // Simultaneous, not `.onTapGesture`: a tap that lands on a
                // link, a card button or a selected word still reaches the row
                // that owns it, and only also closes the keyboard.
                .simultaneousGesture(TapGesture().onEnded {
                    if composerFocused { composerFocused = false }
                })
                // And a drag down over the transcript pushes it away, the way
                // it does in Mail and Messages.
                .scrollDismissesKeyboard(.interactively)
                .onChange(of: transcript.last?.id) { _, _ in
                    guard let last = transcript.last else { return }
                    withAnimation { proxy.scrollTo(last.id, anchor: .bottom) }
                }
                // Follow the text as it arrives. Keyed on length rather than
                // the string so this fires once per delta batch, and without
                // animation — animating every token turns a smooth stream
                // into a stutter, because each scroll interrupts the last.
                .onChange(of: session.state.streaming[threadId]?.count ?? 0) { _, length in
                    guard length > 0 else { return }
                    proxy.scrollTo(Self.liveBubbleId, anchor: .bottom)
                }
                .onChange(of: session.focusedMessageId) { _, messageId in
                    guard let messageId,
                          messages.contains(where: { $0.id == messageId })
                    else { return }
                    withAnimation { proxy.scrollTo(messageId, anchor: .center) }
                    session.consumeFocus(messageId)
                }
                .task {
                    guard let messageId = session.focusedMessageId,
                          messages.contains(where: { $0.id == messageId })
                    else { return }
                    proxy.scrollTo(messageId, anchor: .center)
                    session.consumeFocus(messageId)
                }
            }
            .id(threadId)
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            if engineSwitchBanner, let change = session.state.engineSwitches[threadId] {
                EngineSwitchNotice(change: change)
            }
            if case .bot = current, !session.isPhoneWorkspace, let run = GoalRun.open(in: messages) {
                GoalBar(run: run) { command in
                    let chat = current
                    Task { await session.send(command, to: chat) }
                }
            }
            voicePill
            composer
#if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-phone-workspace-cancellation-preview") {
                Button("Release held reply") { session.debugReleaseHeldLocalChatRequests() }
                    .accessibilityIdentifier("phone-release-held")
            }
#endif
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
    }

    private var conversationNavigation: some View {
        conversationLayout
        .sheet(isPresented: $showingPlus, onDismiss: {
            let action = pendingPlusAction
            pendingPlusAction = nil
            action?()
        }) {
            ComposerActionsSheet(actions: plusActions) { action in
                pendingPlusAction = action.run
                showingPlus = false
            }
        }
        .toolbar(.hidden, for: .navigationBar)
        .navigationBarBackButtonHidden(true)
        .navigationDestination(isPresented: $showingComputer) {
            if case let .bot(bot) = current { ComputerView(bot: bot) }
        }
        .task { await session.refreshOnDeviceAvailability() }
        .confirmationDialog("Translate on this iPhone", isPresented: $showingTranslate, titleVisibility: .visible) {
            ForEach(Self.translationLanguages, id: \.self) { code in
                Button(Locale.current.localizedString(forLanguageCode: code) ?? code) {
                    let english = Locale(identifier: "en").localizedString(forLanguageCode: code) ?? code
                    runOnDevice(.translate(text: translationSource, language: english))
                }
            }
        } message: {
            Text(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                 ? "Translates the latest message into the composer."
                 : "Translates your draft.")
        }
        .task(id: threadId) {
            if selectedThreadWasRemoved { dismiss(); return }
            let openedChat = current
            session.openThreadId = openedChat.threadId
            if session.isPhoneWorkspace { draft = session.phoneDraft(threadID: openedChat.threadId) }
            if case let .bot(bot) = openedChat { Task { await session.noteThreadOpened(bot.threadId, for: bot) } }
            await session.loadThreadIfNeeded(openedChat.threadId)
            // opening a chat is what marks it read, exactly as on the desktop
            session.reopened(threadId: openedChat.threadId)
            if openedChat.unread { await session.markRead(openedChat) }
#if DEBUG
            // `-open-plus`: the + sheet up, for the screenshot harness
            if ProcessInfo.processInfo.arguments.contains("-open-plus") { showingPlus = true }
            // Profile parity screenshots without automating a tap through the
            // animated island/header transition.
            if ProcessInfo.processInfo.arguments.contains("-open-profile") { showingProfile = true }
            // `-focus-composer`: keyboard up, for the screenshot harness
            if ProcessInfo.processInfo.arguments.contains("-focus-composer") {
                try? await Task.sleep(for: .milliseconds(900))
                composerFocused = true
            }
#endif
        }
        .onChange(of: selectedThreadWasRemoved) { _, removed in
            if removed { dismiss() }
        }
        .onChange(of: session.state.hasLoadedPage(forThread: threadId)) { _, loaded in
            let requestedThread = threadId
            if !loaded { Task { await session.loadThreadIfNeeded(requestedThread) } }
        }
        // Saving rewrites this iPhone's whole workspace file, so wait for
        // a pause in typing rather than paying that on
        // every keystroke. Leaving the thread or the chat flushes it early.
        .task(id: draft) {
            let text = draft, thread = threadId
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled else { return }
            savePhoneDraft(text, threadID: thread)
        }
        .onChange(of: threadId) { _, _ in showingYouTube = false }
        .onChange(of: session.isPhoneWorkspace) { _, _ in showingYouTube = false }
        .sheet(isPresented: $showingYouTube) {
            YouTubeTranscriptView { text in
                guard session.isPhoneWorkspace, youTubeThreadID == threadId else { return }
                draft += (draft.isEmpty ? "" : "\n\n") + text
            }
        }
    }

    private var conversationLifecycle: some View {
        conversationNavigation
        .onChange(of: current.unread) { _, unread in
            // A message can arrive while this chat is already on screen. The
            // initial task above will not run again, so clear that new unread
            // bit here rather than leaving a badge on an open conversation.
            let readChat = current
            // Mark as Unread from a message menu must stick.
            guard !session.keptUnread.contains(readChat.threadId) else { return }
            if unread { Task { await session.markRead(readChat) } }
        }
        .onChange(of: session.leaveChatRequest) { _, request in
            guard let request, request == threadId else { return }
            session.leaveChatRequest = nil
            composerFocused = false
            dismiss()
        }
        .onChange(of: session.pendingReply) { _, reply in
            guard let reply, reply.threadId == threadId else { return }
            session.pendingReply = nil
            replyingTo = reply
            composerFocused = true
        }
        .onChange(of: threadId) { previous, next in
            dictation.stop()
            savePhoneDraft(draft, threadID: previous)
            threadDrafts[previous] = ComposerSnapshot(text: draft, attachments: attachments, error: attachmentError)
            let restored = threadDrafts.removeValue(forKey: next) ?? ComposerSnapshot()
            draft = session.isPhoneWorkspace ? session.phoneDraft(threadID: next) : restored.text
            attachments = restored.attachments
            attachmentError = restored.error
            selectedPhotos = []
            showCommandHUD = false
            showingPlus = false
            replyingTo = nil
            queueExpanded = false
            // The local task picker changed threads. A download
            // started in the previous task must not open a sheet (or surface
            // its error) in the new one when the network reply arrives late.
            resetFilePreview()
            cancelThreadOpen()
            rebindVoice(threadID: next)
        }
        .onChange(of: session.connection?.id) { _, _ in
            cancelThreadOpen()
        }
        .onAppear { rebindVoice(threadID: threadId) }
        .onDisappear {
            if session.openThreadId == threadId { session.openThreadId = nil }
            savePhoneDraft(draft, threadID: threadId)
            dictation.stop()
            resetFilePreview()
            cancelThreadOpen()
        }
    }

    var body: some View {
        conversationLifecycle
        .onChange(of: shortcutAction) { _, action in
            guard let action else { return }
            shortcutAction = nil
            switch action {
            case .tasks: showingTasks = current.supportsTasks
            case .computer: showingComputer = !session.isPhoneWorkspace && current.isBot
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active {
                dictation.stop()
                session.voice.suspend()
                savePhoneDraft(draft, threadID: threadId)
            } else {
                session.voice.resume()
            }
        }
        .sheet(item: Binding(get: { session.isPhoneWorkspace ? session.phoneCapabilities.approval : nil }, set: { if $0 == nil { session.phoneCapabilities.decide(false) } })) { request in
            PhoneToolApprovalView(request: request) { session.phoneCapabilities.decide($0, requestID: request.id) }
        }
        .onChange(of: showingComputer) { _, shown in
            if shown { dictation.stop() }
        }
        .onChange(of: showingTasks) { _, shown in
            if shown { dictation.stop() }
        }
        .onChange(of: showingProfile) { _, shown in
            if shown { dictation.stop() }
        }
        .onChange(of: showingPlus) { _, shown in
            if shown { dictation.stop() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey]
            let value = (raw as? NSNumber)?.uintValue ?? (raw as? UInt)
            if value == AVAudioSession.InterruptionType.began.rawValue {
                dictation.stop()
            }
        }
        .onChange(of: dictation.transcript) { _, spoken in
            // Always join against the text frozen at capture start. A newer
            // partial then replaces the older partial instead of duplicating it.
            draft = Dictation.draft(base: dictation.base, transcript: spoken)
        }
        .onChange(of: dictation.isListening) { _, listening in
            if listening { composerFocused = false }
        }
        .sheet(isPresented: $showingTasks) {
            if current.supportsTasks {
                TaskManagerView(chat: current) { selectedThreadId = $0 }
            }
        }
        .sheet(isPresented: $showingProfile) {
            if case let .bot(bot) = current { AgentProfileView(bot: bot) }
        }
        .sheet(isPresented: $showingRepos) {
            ThreadReposSheet(chat: current)
        }
        .sheet(isPresented: $showingModelChooser) {
            if case let .bot(bot) = current {
                NavigationStack {
                    Form { ModelChooserSection(bot: bot) }
                        .navigationTitle("Choose a model")
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .confirmationAction) { Button("Done") { showingModelChooser = false } }
                        }
                }
            }
        }
        .sheet(item: $shareFile) { file in
            ActivityShareSheet(items: [file.url])
        }
        .photosPicker(
            isPresented: $showingPhotoPicker,
            selection: $selectedPhotos,
            maxSelectionCount: max(1, AttachmentPolicy.maximumItems - attachments.count),
            matching: .images,
            preferredItemEncoding: .current
        )
        .onChange(of: selectedPhotos) { _, items in
            guard !items.isEmpty else { return }
            Task { await importPhotos(items) }
        }
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: [.item],
            allowsMultipleSelection: true,
            onCompletion: importFiles
        )
        .fullScreenCover(item: $filePreview) { preview in
            FilePreviewView(item: preview) {
                filePreview = nil
            }
        }
    }

    private func choosePhoneModel(_ model: String, cloud: Bool, accountID: String? = nil) {
        if let selected = session.choosePhoneModel(model, cloud: cloud, threadID: threadId, accountID: accountID) {
            selectedThreadId = selected
        }
    }

    // MARK: - Header

    /// Back on the left with the rest-of-app unread count, threads and the
    /// bot's computer on the right — a blurred strip to the top edge.
    private var headerBar: some View {
        HStack(alignment: .top) {
            Button { dismiss() } label: {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.left")
                        .font(.system(size: 17, weight: .semibold))
                    if unreadElsewhere > 0 {
                        Text(BadgeCount.text(unreadElsewhere))
                            .font(.system(size: 13, weight: .semibold))
                            .padding(.horizontal, 7)
                            .frame(minWidth: 22, minHeight: 22)
                            .background(Capsule().fill(Color.secondary.opacity(0.22)))
                    }
                }
                .foregroundStyle(Color.primary)
                .padding(.leading, 12)
                .padding(.trailing, unreadElsewhere > 0 ? 8 : 12)
                .frame(height: 44)
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .glassCapsule()
            .accessibilityLabel("Back")

            headerFace
                .frame(maxWidth: .infinity)

            HStack(spacing: 8) {
                if case .room = current, current.supportsTasks {
                    Button {
                        showingTasks = true
                    } label: {
                        Label("Threads", systemImage: "square.stack")
                            .font(.system(size: 14, weight: .medium))
                            .foregroundStyle(Color.primary)
                            .padding(.horizontal, 12)
                            .frame(height: 44)
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .glassCapsule()
                    .accessibilityIdentifier("header-threads")
                }
                if case let .bot(bot) = current {
                    Menu {
                        Button("Start a separate thread", systemImage: "plus.square.on.square") {
                            startSeparateThread(bot)
                        }
                        Button("Show all threads (\(threadCount(bot)))", systemImage: "square.stack") {
                            showingTasks = true
                        }
                        if !session.isPhoneWorkspace {
                            Button("Bot settings", systemImage: "gearshape") { showingProfile = true }
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Color.primary)
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .glassCapsule()
                    .accessibilityLabel("Thread options")
                    .accessibilityIdentifier("header-threads")
                }
                if case .bot = current, !session.isPhoneWorkspace {
                    GlassButton(systemImage: "display", size: 44, weight: .medium) {
                        showingComputer = true
                    }
                    .accessibilityLabel("Watch \(current.name)'s computer")
                }
            }
        }
        .chatHeaderContainer()

    }

    /// Thread and model controls share one reserved row below the avatar.
    private var headerFace: some View {
        HStack(spacing: 6) {
            Button {
                if current.supportsTasks { showingTasks = true }
                else { showingPlus = true }
            } label: {
                HStack(spacing: 6) {
                    ChatAvatarView(chat: current, size: 28, state: MausState.forChat(current, in: session.state), animated: false, comets: false)
                    ChatIdentityLabel(title: current.name,
                    subtitle: namesThread || (!current.isBot && (current.supportsTasks || !current.subtitle.isEmpty))
                        ? (current.supportsTasks ? current.threadTitle : current.subtitle) : nil,
                    symbol: current.supportsTasks ? "chevron.down" : "ellipsis")
                }
            }
            .buttonStyle(.plain)
            .glassCapsule()
            .accessibilityLabel(current.supportsTasks ? "Switch thread: \(current.threadTitle)" : "Open \(current.name) thread options")
            .accessibilityHint("Choose a conversation or start a new thread")
            .accessibilityIdentifier("thread-switcher")
        }
    }

    /// What the desktop shows beside the model picker: the model class, whose
    /// menu switches this thread (or the bot) to another class, GOD MODE, and
    /// linked repos.
    private func chooseWorkMode(_ mode: String, for bot: Bot) {
        Task { await applyWorkMode(mode, for: bot) }
    }

    @MainActor private func applyWorkMode(_ mode: String, nonce: String? = nil, for bot: Bot) async {
        guard !changingMode else { return }
        changingMode = true
        defer { changingMode = false }
        do {
            let result = try await session.botWorkMode(bot, mode: mode, nonce: nonce)
            guard current.id == bot.id else { return }
            modeState.accept(result); pendingMode = result.confirmation
        } catch { session.actionError = error.localizedDescription }
    }

    @ViewBuilder private func workModeMenu(_ bot: Bot) -> some View {
        Section("Mode for this bot") {
            Text((bot.workMode ?? modeState.status?.current) == "full" ? "God Mode: On" : "God Mode: Off")
            if (bot.workMode ?? modeState.status?.current) == "plan" {
                Button("Approve plan and continue in Ask") { chooseWorkMode("ask", for: bot) }
                    .disabled(changingMode || bot.busy == true)
            }
            ForEach(BotWorkModeOption.all.filter { $0.id != "plan" || modeState.status?.available.contains("plan") == true }) { option in
                Button { chooseWorkMode(option.id, for: bot) } label: {
                    Label(option.label, systemImage: (bot.workMode ?? modeState.status?.current) == option.id ? "checkmark" : option.symbol)
                }
                .disabled(changingMode || !(modeState.status?.available.contains(option.id) ?? false))
            }
            Text("Unavailable modes depend on Settings and this bot’s engines. Plan is not available for engines whose tools Atomic cannot control.")
            if let error = modeState.error {
                Text(error)
                Button("Retry mode controls") { modeRetry += 1 }
                    .disabled(changingMode || session.status != .live)
                    .accessibilityIdentifier("retry-mode-controls")
            }
        }
    }

    @ViewBuilder
    private var headerDetails: some View {
        let gradedClass = session.modelClassLabel(for: current)
        let classLabel: String? = {
            guard case let .bot(bot) = current, let choices = session.classChoices(for: bot) else { return gradedClass }
            return choices.effectiveClass(fallback: gradedClass.flatMap(ModelClass.init(rawValue:)))?.rawValue ?? gradedClass
        }()
        let repoLabel = current.repoLabel(in: session.linkedRepos)
        Group {
            if session.isPhoneWorkspace {
                Menu {
                    Section("Mode") { Text("Phone-only chat: no remote computer permissions") }
                    if case let .bot(bot) = current, let choices = session.classChoices(for: bot) {
                        Section("Model class for this thread") {
                            classButtons(bot, choices, mode: choices.threadMode, updateBotDefault: false)
                        }
                    }
                    Button(showingModelName ? "Show the class" : "Show the model", systemImage: "textformat") {
                        withAnimation(.snappy(duration: 0.2)) { showingModelName.toggle() }
                    }
                    Menu("Choose a model") {
                        Section("On this iPhone") {
                            Button("Apple Intelligence") { choosePhoneModel("apple", cloud: false) }
                                .disabled(!session.onDeviceReady)
                            ForEach(DownloadableModel.catalog) { model in
                                Button(model.label) { choosePhoneModel(model.id, cloud: false) }
                                    .disabled(!session.downloadedModels.installed.contains(model.id))
                            }
                        }
                        ForEach(session.phoneProviderAccounts) { account in
                            Menu(account.label) {
                                ForEach(Array(Set((session.phoneAccountModels[account.id] ?? []) + [account.defaultModel])).sorted(), id: \.self) { model in
                                    Button(model) { choosePhoneModel(model, cloud: true, accountID: account.id) }
                                }
                            }
                        }
                    }
                    Button("Refresh models") { Task { await session.refreshPhoneModels() } }
                } label: {
                    HStack(spacing: 4) {
                        Text(showingModelName ? (current.modelSelection?.model == "apple" ? "Apple Intelligence" : current.modelSelection?.model ?? "Choose model") : (classLabel ?? "Choose model"))
                            .lineLimit(1)
                        Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold))
                    }.headerDetailCapsule()
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Model class \(classLabel ?? "Choose model")")
                .accessibilityIdentifier("model-class-chip")
            } else if current.isBot || classLabel != nil || repoLabel != nil {
                HStack(spacing: 6) {
                    if case let .bot(bot) = current {
                        // Every list sits in a submenu: an open menu re-lays out
                        // on each live bot update, and a long one that had to
                        // scroll snapped back to its top while being scrolled.
                        Menu {
                            if session.canAdminister {
                                Button("Choose a model…", systemImage: "cpu") { showingModelChooser = true }
                                    .accessibilityIdentifier("choose-model")
                            }
                            if let choices = session.classChoices(for: bot), choices.disabled != true {
                            Menu("Model class for this thread") {
                                classButtons(bot, choices, mode: choices.threadMode, updateBotDefault: false)
                            }
                            Menu("Also make it \(bot.name)'s default") {
                                classButtons(bot, choices, mode: choices.bot, updateBotDefault: true)
                            }
                            Button(showingModelName ? "Show the class" : "Show the model", systemImage: "textformat") {
                                withAnimation(.snappy(duration: 0.2)) { showingModelName.toggle() }
                            }
                            }
                            Menu("Mode for this bot") { workModeMenu(bot) }
                        } label: {
                            HStack(spacing: 4) {
                                Text(verbatim: (showingModelName ? session.modelDisplayName(for: current) : classLabel) ?? "Model")
                                Text(BotWorkModeOption.label(bot.workMode ?? modeState.status?.current))
                                Image(systemName: "chevron.down")
                                    .font(.system(size: 9, weight: .bold))
                            }
                            .headerDetailCapsule()
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Model and mode: \(BotWorkModeOption.label(bot.workMode ?? modeState.status?.current))")
                        .accessibilityHint("Choose the model or class for this thread")
                        .accessibilityIdentifier("model-class-chip")
                    } else if let classLabel {
                        Button {
                            withAnimation(.snappy(duration: 0.2)) { showingModelName.toggle() }
                        } label: {
                            HStack(spacing: 4) {
                                Text(verbatim: showingModelName ? (session.modelDisplayName(for: current) ?? classLabel) : classLabel)
                                Image(systemName: showingModelName ? "chevron.up" : "chevron.down")
                                    .font(.system(size: 9, weight: .bold))
                            }
                            .headerDetailCapsule()
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(showingModelName ? "Model \(session.modelDisplayName(for: current) ?? classLabel)" : "Model class \(classLabel)")
                        .accessibilityHint("Shows the model this thread runs")
                        .accessibilityIdentifier("model-class-chip")
                    }
                    if let repoLabel {
                        Button { showingRepos = true } label: {
                            Label(repoLabel, systemImage: "folder")
                                .labelStyle(.titleAndIcon)
                                .headerDetailCapsule()
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Linked repo \(repoLabel)")
                        .accessibilityHint("Add or remove repos for this thread")
                        .accessibilityIdentifier("linked-repo")
                    }
                }
                .lineLimit(1)
            }
        }
        // Load from the bot/thread identity, not from an already-resolved
        // class label. Otherwise an ungraded model can never reveal the menu.
        .task(id: "\(session.connection?.id ?? "phone")-\(current.id)-\(current.modelSelection?.instanceId ?? "")-\(session.status == .live)-\(scenePhase == .active)-\(modeRetry)") {
            pendingMode = nil
            guard case let .bot(bot) = current, !session.isPhoneWorkspace,
                  session.status == .live, scenePhase == .active else {
                modeState.reset()
                return
            }
            await modeState.refresh { try await session.botWorkMode(bot) }
        }
        .confirmationDialog("Change this bot's mode?", isPresented: Binding(get: { pendingMode != nil }, set: { if !$0 { pendingMode = nil } }), titleVisibility: .visible) {
            if let request = pendingMode, case let .bot(bot) = current {
                Button("Enable \(BotWorkModeOption.label(request.mode))") {
                    pendingMode = nil
                    Task {
                        guard await BiometricApproval.authorize(reason: "Confirm this bot's mode") else { return }
                        await applyWorkMode(request.mode, nonce: request.nonce, for: bot)
                    }
                }
            }
            Button("Cancel", role: .cancel) { pendingMode = nil }
        } message: {
            Text(modeState.status?.current == "plan" ? "Approve the plan shown in this conversation and leave Plan mode? This changes all threads for this bot. Subsequent actions follow the selected mode." : "This changes all threads for this bot. God Mode permits actions without individual approval. Other bots keep their own settings.")
        }
        .task(id: classChoicesKey) {
            if case let .bot(bot) = current { await session.loadClassChoices(for: bot) }
        }
    }

    /// Reloads the class menu when the thread or the model it runs changes.
    private var classChoicesKey: String {
        guard case let .bot(bot) = current else { return "" }
        let selection = current.modelSelection
        return "\(bot.id)/\(bot.threadId)/\(selection?.instanceId ?? "")/\(selection?.model ?? "")"
    }

    /// Automatic and the four classes, each with the model it would run now;
    /// the current mode is checked, none when the model is pinned.
    @ViewBuilder
    private func classButtons(_ bot: Bot, _ choices: BotClassChoices, mode: EngineMode, updateBotDefault: Bool) -> some View {
        classButton("Automatic (by tier: \(choices.tierClass.rawValue))", detail: choices.automaticLabel, checked: mode.kind == "tier") {
            Task { await session.setModelClass(nil, updateBotDefault: updateBotDefault, for: bot) }
        }
        ForEach(choices.options, id: \.modelClass) { option in
            classButton(option.modelClass.rawValue, detail: option.label,
                        checked: mode.kind == "class" && mode.modelClass == option.modelClass) {
                Task { await session.setModelClass(option.modelClass, updateBotDefault: updateBotDefault, for: bot) }
            }
        }
    }

    private func classButton(_ title: String, detail: String?, checked: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(verbatim: title)
            Text(verbatim: detail ?? "Nothing ready in this class")
            if checked { Image(systemName: "checkmark") }
        }
    }

    // MARK: - The + sheet

    /// A bot with more than one conversation names the open one under its
    /// name, since opening the bot can land on any of them.
    private var namesThread: Bool {
        guard case let .bot(bot) = current else { return false }
        return threadCount(bot) > 1
    }

    private func threadCount(_ bot: Bot) -> Int {
        (bot.tasks ?? []).filter { $0.routineRunId == nil }.count
    }

    private func startSeparateThread(_ bot: Bot) {
        Task {
            if let created = await session.createTask(for: bot, title: nil) {
                selectedThreadId = created.threadId
            }
        }
    }

    private var plusActions: [ComposerAction] {
        let canAddAttachment = attachments.count < AttachmentPolicy.maximumItems
            && !preparingAttachments && !sendingMessage && !session.isPhoneWorkspace
        var out: [ComposerAction] = [
            ComposerAction(
                id: "photos", systemImage: "photo.on.rectangle", title: "Photo Library",
                subtitle: session.isPhoneWorkspace ? "Not supported by this iPhone’s chat providers" : "Add a photo to this message", disabled: !canAddAttachment
            ) { showingPhotoPicker = true },
            ComposerAction(
                id: "files", systemImage: "paperclip", title: "Choose File",
                subtitle: session.isPhoneWorkspace ? "Not supported by this iPhone’s chat providers" : "Add a document from Files", disabled: !canAddAttachment
            ) { showingFileImporter = true },
        ]
        if session.isPhoneWorkspace {
            out.append(ComposerAction(id: "youtube-captions", systemImage: "play.rectangle",
                title: "YouTube captions", subtitle: "Read a public video on this iPhone",
                disabled: sendingMessage) { youTubeThreadID = threadId; showingYouTube = true })
        }
        if onDeviceEnabled, session.onDeviceAvailability.isAvailable {
            let hasDraft = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            let hasConversation = !session.onDeviceTranscript(threadId: threadId).isEmpty
            let idle = !onDeviceWorking && !sendingMessage
            out.append(ComposerAction(
                id: "ai-rewrite", systemImage: "pencil.and.outline", title: "Rewrite",
                subtitle: "Polish your draft, on this iPhone", disabled: !idle || !hasDraft
            ) { runOnDevice(.rewrite(draft: draft)) })
            out.append(ComposerAction(
                id: "ai-summarize", systemImage: "text.line.first.and.arrowtriangle.forward", title: "Summarize",
                subtitle: "This conversation, on this iPhone", disabled: !idle || !hasConversation
            ) { runOnDevice(.summarize) })
            out.append(ComposerAction(
                id: "ai-translate", systemImage: "character.bubble", title: "Translate…",
                subtitle: hasDraft ? "Your draft, on this iPhone" : "The latest message, on this iPhone",
                disabled: !idle || translationSource.isEmpty
            ) { showingTranslate = true })
            out.append(ComposerAction(
                id: "ai-reply", systemImage: "arrowshape.turn.up.left", title: "Draft a reply",
                subtitle: "Written on this iPhone for you to edit", disabled: !idle || !hasConversation
            ) { runOnDevice(.draftReply) })
        }
        if !session.isPhoneWorkspace, current.supportsTasks {
            let linked = current.repoLabel(in: session.linkedRepos)
            out.append(ComposerAction(
                id: "repos", systemImage: "folder", title: "Repos",
                subtitle: linked.map { "Linked: \($0)" } ?? "Link a repo on your computer or from GitHub"
            ) { showingRepos = true })
        }
        if case let .bot(bot) = current {
            out.append(ComposerAction(
                id: "task", systemImage: "plus.square.on.square", title: "Start a separate thread",
                subtitle: "A new conversation with \(bot.name)"
            ) { startSeparateThread(bot) })
            out.append(ComposerAction(
                id: "tasks", systemImage: "square.stack", title: "Show all threads (\(threadCount(bot)))",
                subtitle: "Switch, rename or remove one"
            ) { showingTasks = true })
            out.append(ComposerAction(
                id: "settings", systemImage: "gearshape", title: "Bot settings",
                subtitle: session.isPhoneWorkspace ? "Choose this iPhone’s model from the chat header" : "Model, profile, voice and notifications", disabled: session.isPhoneWorkspace
            ) { showingProfile = true })
            out.append(ComposerAction(
                id: "computer", systemImage: "display", title: "Watch computer",
                subtitle: session.isPhoneWorkspace ? "Available for connected computers" : "Live view of what \(bot.name) is doing", disabled: session.isPhoneWorkspace
            ) { showingComputer = true })
        }
        if case let .room(room) = current, room.dm != true {
            out.append(ComposerAction(
                id: "task", systemImage: "plus.square.on.square", title: "New thread",
                subtitle: "Start a fresh conversation in \(room.name)",
                disabled: current.busy || hasPendingApproval
            ) { Task { await session.createTask(for: room, title: nil) } })
            out.append(ComposerAction(
                id: "tasks", systemImage: "square.stack", title: "Threads",
                subtitle: "Switch, rename or remove one"
            ) { showingTasks = true })
        }
        out.append(ComposerAction(
            id: "share", systemImage: "doc.plaintext", title: "Share transcript",
            subtitle: "This thread as Markdown"
        ) {
            Task {
                if let url = await session.export(threadId: current.threadId, format: "markdown") {
                    shareFile = ShareFile(url: url)
                }
            }
        })
        out.append(ComposerAction(
            id: "share-json", systemImage: "curlybraces", title: "Share as JSON",
            subtitle: "Structured transcript data"
        ) {
            Task {
                if let url = await session.export(threadId: current.threadId, format: "json") {
                    shareFile = ShareFile(url: url)
                }
            }
        })
        if current.busy, case let .bot(bot) = current {
            out.insert(ComposerAction(
                id: "stop", systemImage: "stop.fill", title: "Interrupt",
                subtitle: "Stop the current turn", destructive: true
            ) { Task { await session.interrupt(bot: bot) } }, at: 0)
        }
        return out
    }


    static let translationLanguages: [String] = {
        var codes = Locale.preferredLanguages.compactMap { Locale(identifier: $0).language.languageCode?.identifier }
        codes += ["en", "es", "fr", "de", "it", "pt", "ja", "zh", "ko"]
        var seen = Set<String>()
        return codes.filter { seen.insert($0).inserted }
    }()

    /// The draft when there is one, otherwise the newest message from the
    /// other side.
    private var translationSource: String {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
        return session.onDeviceTranscript(threadId: threadId).last { $0.role == .assistant }?.text ?? ""
    }

    /// Runs on the phone and puts the result in the composer. Never sends.
    private func runOnDevice(_ action: OnDeviceAction) {
        guard !onDeviceWorking else { return }
        let workingThread = threadId
        let draftAtStart = draft
        onDeviceWorking = true
        attachmentError = nil
        Task {
            defer { onDeviceWorking = false }
            do {
                let result = try await session.runOnDevice(action, threadId: workingThread)
                guard threadId == workingThread, draft == draftAtStart, !result.isEmpty else { return }
                draft = result
                onDeviceDraft = true
                Haptics.selection()
            } catch {
                if threadId == workingThread { attachmentError = error.localizedDescription }
            }
        }
    }

    private var waitingForComputer: [OutboxEntry] {
        session.waitingForComputer(threadId: threadId)
    }

    /// Writes only a change; opening a thread loads its draft into the
    /// composer, which must not cost a save of the same text.
    private func savePhoneDraft(_ text: String, threadID: String) {
        guard session.isPhoneWorkspace, text != session.phoneDraft(threadID: threadID) else { return }
        session.savePhoneDraft(text, threadID: threadID)
    }

    private var canSend: Bool {
        (!draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty)
            && !preparingAttachments && !sendingMessage
            && (!session.isPhoneWorkspace || !current.busy)
    }

    /// Messages the harness is holding for this thread. They sit above the
    /// composer rather than pretending to be part of the transcript: the
    /// turn that is still running owns the transcript's tail, and these
    /// words have not been said yet.
    private var heldSends: [QueuedSend] {
        session.state.pendingQueued[threadId] ?? []
    }

    private var hasPendingApproval: Bool {
        messages.contains { $0.card?.isPending == true }
    }

    private func submit(_ explicitText: String? = nil) {
        // This also cancels an in-flight permission prompt before it can
        // open the microphone after the message has already been sent.
        dictation.stop()
        let draftAtSend = draft
        let text = (explicitText ?? draftAtSend).trimmingCharacters(in: .whitespacesAndNewlines)
        let outgoingAttachments = attachments
        let chatAtSend = current
        guard !text.isEmpty || !outgoingAttachments.isEmpty,
              !preparingAttachments,
              !sendingMessage
        else { return }
        sendingMessage = true
        attachmentError = nil
        showCommandHUD = false
        showingPlus = false
        Task {
            let reply = replyingTo?.threadId == chatAtSend.threadId ? replyingTo : nil
            let sent = await session.send(
                text: text,
                attachments: outgoingAttachments,
                to: chatAtSend,
                replyToId: reply?.messageId
            )
            if sent, let reply, replyingTo == reply { replyingTo = nil }
            sendingMessage = false
            guard sent else {
                let failure = session.actionError ?? "Couldn't send this message. Try again."
                if threadId == chatAtSend.threadId { attachmentError = failure }
                else { threadDrafts[chatAtSend.threadId]?.error = failure }
                session.actionError = nil
                return
            }
            if threadId != chatAtSend.threadId {
                if threadDrafts[chatAtSend.threadId]?.text == draftAtSend { threadDrafts[chatAtSend.threadId]?.text = "" }
                if threadDrafts[chatAtSend.threadId]?.attachments.map(\.id) == outgoingAttachments.map(\.id) {
                    threadDrafts[chatAtSend.threadId]?.attachments = []
                }
                return
            }
            // HUD commands expand `/diff` into a longer prompt. Compare with
            // what was actually in the field at tap time, not the expanded
            // text, so the command clears without erasing a newer edit.
            if draft == draftAtSend {
                draft = ""
            }
            if attachments.map(\.id) == outgoingAttachments.map(\.id) {
                attachments = []
            }
            SoundEffects.playSent()
            Haptics.impact(.medium)
        }
    }

    private func importPhotos(_ items: [PhotosPickerItem]) async {
        guard !preparingAttachments, !sendingMessage else { return }
        let importingThread = threadId
        let existingAttachments = attachments
        let available = AttachmentPolicy.maximumItems - existingAttachments.count
        guard items.count <= available else {
            selectedPhotos = []
            attachmentError = "Send up to \(AttachmentPolicy.maximumItems) items at a time."
            return
        }

        preparingAttachments = true
        attachmentError = nil
        defer {
            preparingAttachments = false
            selectedPhotos = []
        }

        do {
            var imported: [PendingMessageAttachment] = []
            for (index, item) in items.enumerated() {
                guard let raw = try await item.loadTransferable(type: Data.self) else {
                    throw AttachmentImportError.unreadable("that photo")
                }
                let actualType = CGImageSourceCreateWithData(raw as CFData, nil)
                    .flatMap(CGImageSourceGetType)
                    .flatMap { UTType($0 as String) }
                let actualMime = actualType?.preferredMIMEType
                    .map(AttachmentPolicy.normalizedMIME)

                let data: Data
                let mime: String
                let fileExtension: String
                if let actualMime, AttachmentPolicy.imageMIMETypes.contains(actualMime) {
                    data = raw
                    mime = actualMime
                    fileExtension = actualType?.preferredFilenameExtension ?? "jpg"
                } else if let image = UIImage(data: raw),
                          let jpeg = image.jpegData(compressionQuality: 0.9) {
                    data = jpeg
                    mime = "image/jpeg"
                    fileExtension = "jpg"
                } else {
                    throw AttachmentImportError.unsupported("that photo")
                }

                let candidate = PendingMessageAttachment(
                    id: UUID(),
                    data: data,
                    name: items.count == 1 ? "Photo.\(fileExtension)" : "Photo \(index + 1).\(fileExtension)",
                    mime: mime,
                    kind: .image
                )
                try AttachmentPolicy.validate(existingAttachments + imported + [candidate])
                imported.append(candidate)
            }
            if threadId == importingThread { attachments.append(contentsOf: imported) }
            else { threadDrafts[importingThread, default: ComposerSnapshot()].attachments.append(contentsOf: imported) }
            Haptics.selection()
        } catch {
            if threadId == importingThread { attachmentError = error.localizedDescription }
            else { threadDrafts[importingThread]?.error = error.localizedDescription }
        }
    }

    private func importFiles(_ result: Result<[URL], Error>) {
        guard case let .success(urls) = result else {
            if case let .failure(error) = result { attachmentError = error.localizedDescription }
            return
        }
        guard !urls.isEmpty else { return }
        Task { await importFiles(urls) }
    }

    private func importFiles(_ urls: [URL]) async {
        guard !preparingAttachments, !sendingMessage else { return }
        let importingThread = threadId
        let existingAttachments = attachments
        let available = AttachmentPolicy.maximumItems - existingAttachments.count
        guard urls.count <= available else {
            attachmentError = "Send up to \(AttachmentPolicy.maximumItems) items at a time."
            return
        }

        preparingAttachments = true
        attachmentError = nil
        defer { preparingAttachments = false }

        do {
            var imported: [PendingMessageAttachment] = []
            for url in urls {
                let usedBytes = (existingAttachments + imported).reduce(0) { $0 + $1.data.count }
                let remainingBytes = max(0, AttachmentPolicy.maximumTotalBytes - usedBytes)
                let candidate = try await Task.detached(priority: .userInitiated) {
                    try Self.readImportedFile(url, remainingBytes: remainingBytes)
                }.value
                try AttachmentPolicy.validate(existingAttachments + imported + [candidate])
                imported.append(candidate)
            }
            if threadId == importingThread { attachments.append(contentsOf: imported) }
            else { threadDrafts[importingThread, default: ComposerSnapshot()].attachments.append(contentsOf: imported) }
            Haptics.selection()
        } catch {
            if threadId == importingThread { attachmentError = error.localizedDescription }
            else { threadDrafts[importingThread]?.error = error.localizedDescription }
        }
    }

    nonisolated private static func readImportedFile(
        _ url: URL,
        remainingBytes: Int
    ) throws -> PendingMessageAttachment {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }

        let values = try url.resourceValues(
            forKeys: [.contentTypeKey, .isRegularFileKey, .fileSizeKey]
        )
        guard values.isRegularFile != false else {
            throw AttachmentImportError.unreadable(url.lastPathComponent)
        }
        let name = url.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw AttachmentImportError.unreadable("that file") }
        let inferred = values.contentType ?? UTType(filenameExtension: url.pathExtension)
        let mime = AttachmentPolicy.normalizedMIME(
            inferred?.preferredMIMEType ?? "application/octet-stream"
        )
        guard let kind = AttachmentPolicy.kind(forMIME: mime) else {
            throw AttachmentImportError.unsupported(name)
        }
        let itemLimit = kind == .image
            ? AttachmentPolicy.maximumImageBytes
            : AttachmentPolicy.maximumFileBytes
        let readLimit = min(itemLimit, remainingBytes)
        if let fileSize = values.fileSize, fileSize > readLimit {
            throw AttachmentImportError.tooLarge(name, readLimit)
        }
        // Some document providers do not report a size. Never let that turn
        // into an unbounded read of a provider-controlled file: read one byte
        // past the remaining allowance and reject it before it can become a
        // large in-memory draft.
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: readLimit + 1) ?? Data()
        guard data.count <= readLimit else {
            throw AttachmentImportError.tooLarge(name, readLimit)
        }
        return PendingMessageAttachment(
            id: UUID(), data: data, name: name, mime: mime, kind: kind
        )
    }

    /// A chip that opened a thread on this bot switches this screen in
    /// place; one that opened a thread on a teammate pushes that chat.
    private func openThread(_ ref: ThreadRef) {
        cancelThreadOpen()
        let shownBotId: String? = current.isBot ? current.id : nil
        threadOpenTask = Task {
            let openedThreadId = await session.openThread(ref, shownBotId: shownBotId)
            guard !Task.isCancelled else { return }
            threadOpenTask = nil
            if let openedThreadId { selectedThreadId = openedThreadId }
        }
    }

    private func cancelThreadOpen() {
        threadOpenTask?.cancel()
        threadOpenTask = nil
    }

    private func openLink(_ url: URL, from message: Message) -> OpenURLAction.Result {
        guard let target = LocalMessageLink.resolve(url) else {
            fileOpenError = "This link can't be opened securely."
            return .handled
        }
        switch target {
        case let .thread(ref):
            fileOpenError = nil
            openThread(ref)
            return .handled
        case let .web(webURL):
            return .systemAction(webURL)
        case let .desktopFile(path):
            openFile(path: path, from: message)
            return .handled
        }
    }

    private func openFile(path: String, from message: Message) {
        fileDownloadTask?.cancel()
        let requestID = UUID()
        fileDownloadRequestID = requestID
        let requestedThreadID = threadId
        fileOpenError = nil
        let name = URL(fileURLWithPath: path).lastPathComponent
        openingFileName = name.isEmpty ? "file" : name
        let task = Task {
            let downloaded = await session.downloadFile(
                threadId: requestedThreadID,
                messageId: message.id,
                path: path
            )
            if let downloaded, let preview = FilePreviewItem(downloaded: downloaded) {
                // Own the temporary file before checking cancellation so an
                // old link tap cannot strand it between Session and the sheet.
                guard !Task.isCancelled, fileDownloadRequestID == requestID else {
                    preview.cleanUp()
                    return
                }
                openingFileName = nil
                filePreview?.cleanUp()
                filePreview = preview
                fileDownloadRequestID = nil
                fileDownloadTask = nil
                return
            }
            guard !Task.isCancelled, fileDownloadRequestID == requestID else { return }
            openingFileName = nil
            fileDownloadRequestID = nil
            fileDownloadTask = nil
            guard downloaded != nil else {
                fileOpenError = session.actionError ?? "Couldn't open that file. Try again."
                session.actionError = nil
                return
            }
            fileOpenError = "The downloaded file couldn't be previewed."
        }
        fileDownloadTask = task
    }

    /// End the preview lifecycle owned by the task that just left the screen.
    private func resetFilePreview() {
        fileDownloadTask?.cancel()
        fileDownloadTask = nil
        fileDownloadRequestID = nil
        openingFileName = nil
        fileOpenError = nil
        filePreview?.cleanUp()
        filePreview = nil
    }

    // MARK: - Composer

    /// Voice mode follows the open thread: switching chats rebinds it to
    /// the new bot, and a thread with no bot turns it off.
    private func rebindVoice(threadID: String) {
        guard session.voice.active else { return }
        guard let target = session.state.bot(forThread: threadID) else {
            session.voice.stop()
            return
        }
        var rebound = target
        rebound.threadId = threadID
        session.voice.bind(bot: rebound)
    }

    /// The live voice pill above the composer, Grok-style: what was heard
    /// or what the bot is doing, with an X that turns voice mode off.
    /// Tapping the pill interrupts the turn; the X closes voice mode.
    @ViewBuilder
    private var voicePill: some View {
        if session.voice.active {
            HStack(spacing: 10) {
                Image(systemName: "waveform")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Color.pink)
                    .symbolEffect(.pulse, isActive: session.voice.phase == .listening)
                Text(voiceStatusText)
                    .font(.system(size: 14))
                    .foregroundStyle(Color.primary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button {
                    session.voice.stop()
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 20))
                        .foregroundStyle(Color.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Turn voice mode off")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .contentShape(Capsule())
            .onTapGesture { Task { await session.voice.interrupt() } }
            .glassCapsule()
            .padding(.horizontal, 12)
            .accessibilityIdentifier("voice-pill")
            if let note = session.voice.note {
                Text(note)
                    .font(.system(size: 13))
                    .foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 16)
            }
        }
    }

    private var voiceStatusText: String {
        switch session.voice.phase {
        case .listening:
            return session.voice.heard.isEmpty ? "Listening…" : session.voice.heard
        case .sending, .waiting:
            return "Thinking…"
        case .speaking:
            return "Speaking — tap to interrupt"
        case .idle:
            return "Voice on"
        }
    }

    /// A round + and a glass pill with dictation and send inside it.
    private var composer: some View {
        VStack(spacing: 6) {
            // Held messages: the full list while reading, one chip inside the
            // composer while typing (tap it to bring the list back).
            if !heldSends.isEmpty && (!composerFocused || queueExpanded) {
                QueuedSendList(
                    sends: heldSends,
                    steerable: canSteerHeld,
                    steersAll: current.isBot,
                    steerInterrupts: session.liveSteerCapability(for: current) == false,
                    cancel: { send in
                        Task { await session.cancelQueued(send, threadId: threadId, in: current) }
                    },
                    steer: steerHeld,
                    collapse: composerFocused ? { withAnimation(.snappy(duration: 0.2)) { queueExpanded = false } } : nil
                )
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if let replyingTo, replyingTo.threadId == threadId {
                ReplyingToBar(preview: replyingTo.preview) { self.replyingTo = nil }
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if session.isComputerUnreachable || !waitingForComputer.isEmpty {
                OfflineOutboxView(
                    entries: waitingForComputer,
                    unreachable: session.isComputerUnreachable,
                    canAnswer: onDeviceEnabled && session.onDeviceAvailability.isAvailable,
                    remove: { session.removeFromOutbox($0) },
                    answer: { entry in
                        Task { await session.answerOnDevice(entry.text, threadId: entry.threadId) }
                    }
                )
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if onDeviceWorking {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Working on this iPhone…")
                        .font(.system(size: 13, weight: .medium))
                }
                .foregroundStyle(Color.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
                .accessibilityElement(children: .combine)
            } else if onDeviceDraft && !draft.isEmpty {
                OnThisIPhoneLabel()
                    .accessibilityIdentifier("on-device-result")
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 4)
            }

            if preparingAttachments || sendingMessage {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.small)
                    Text(preparingAttachments ? "Preparing attachments…" : "Sending…")
                        .font(.system(size: 13, weight: .medium))
                }
                .foregroundStyle(Color.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
                .accessibilityElement(children: .combine)
            }

            if let openingFileName {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.small)
                    Text("Opening \(openingFileName)…")
                        .font(.system(size: 13, weight: .medium))
                        .lineLimit(1)
                }
                .foregroundStyle(Color.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
                .accessibilityElement(children: .combine)
            }

            if let error = fileOpenError ?? attachmentError {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(Color.orange)
                    Text(error)
                        .font(.system(size: 13))
                        .foregroundStyle(Color.primary)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    Button("Dismiss") {
                        fileOpenError = nil
                        attachmentError = nil
                    }
                    .font(.system(size: 13, weight: .semibold))
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
                .accessibilityElement(children: .combine)
            }

            if let error = dictation.error {
                Text(error)
                    .font(.system(size: 13))
                    .foregroundStyle(.orange)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 4)
            }

            if showCommandHUD {
                CommandSkillHUDView(
                    text: $draft,
                    isVisible: $showCommandHUD,
                    commands: current.isBot
                        ? CommandSkillHUDView.defaultCommands
                        : CommandSkillHUDView.defaultCommands.filter {
                            $0.id != "computer" && $0.id != "goal" && (current.supportsTasks || $0.id != "tasks")
                        },
                    accentColor: MausPalette.color(current.color)
                ) { command in
                    switch command.id {
                    case "skill", "goal":
                        draft = command.command
                        composerFocused = true
                    case "computer":
                        draft = ""
                        showingComputer = true
                    case "tasks":
                        draft = ""
                        showingTasks = true
                    default: submit(command.command)
                    }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            } else if draft.isEmpty && attachments.isEmpty && !current.busy
                        && !hasPendingApproval && !quickReplies.isEmpty && !storedChips.isEmpty && !composerFocused {
                PredictiveActionChipsView(chips: storedChips, accentColor: MausPalette.color(current.color)) { chip in
                    submit(chip.prompt)
                }
                .transition(.opacity)
            }

            if !attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(attachments) { attachment in
                            PendingAttachmentChip(attachment: attachment) {
                                guard !preparingAttachments, !sendingMessage else { return }
                                attachments.removeAll { $0.id == attachment.id }
                                attachmentError = nil
                            }
                        }
                    }
                    .padding(.horizontal, 2)
                }
                .scrollClipDisabled()
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            GlassGroup(spacing: 10) {
                HStack(alignment: .bottom, spacing: 10) {
                    Button {
                        dictation.stop()
                        composerFocused = false
                        withAnimation(.snappy(duration: 0.28)) { showingPlus.toggle() }
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 20, weight: .medium))
                            .foregroundStyle(showingPlus ? Color(uiColor: .systemBackground) : Color.primary)
                            .rotationEffect(.degrees(showingPlus ? 45 : 0))
                            .frame(width: 44, height: 44)
                            .background(Circle().fill(showingPlus ? Color.primary : Color.clear))
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .glassCapsule()
                    .disabled(preparingAttachments || sendingMessage)
                    .accessibilityLabel(showingPlus ? "Close" : "More")

                    VStack(spacing: 0) {
                    HStack(alignment: .bottom, spacing: 6) {
                        TextField(
                            sendingMessage ? "Sending…" : dictation.isListening ? "Listening…" : steersOnSend ? "Steer \(current.name)" : "Ask \(current.name)",
                            text: $draft,
                            axis: .vertical
                        )
                            // Fewer lines while the keyboard is up: the
                            // transcript keeps the room.
                            .lineLimit(composerFocused ? 1...4 : 1...5)
                            .font(.system(size: 17))
                            .padding(.leading, 14)
                            .padding(.top, 10)
                            .padding(.bottom, 4)
                            .focused($composerFocused)
                            .accessibilityIdentifier("message-input")
                            // Partial transcripts rebuild from a frozen base;
                            // prevent competing edits without dimming the text.
                            .allowsHitTesting(
                                !dictation.isListening && !dictation.isStarting
                                    && !preparingAttachments && !sendingMessage
                            )
                            .onChange(of: draft) { _, value in
                                // Only open an animation transaction when the HUD
                                // actually toggles, not on every keystroke.
                                if showCommandHUD != value.hasPrefix("/") {
                                    withAnimation(.easeInOut(duration: 0.15)) {
                                        showCommandHUD = value.hasPrefix("/")
                                    }
                                }
                                if value.isEmpty { onDeviceDraft = false }
                                // Watch-Along: typing pauses the video.
                                else if watchVideo != nil { watchPlayer.pause() }
                            }
                            // The software keyboard's Return inserts a newline,
                            // like Messages; only the arrow button sends. A
                            // hardware Return still sends, Shift-Return breaks
                            // the line. onKeyPress never sees the software
                            // keyboard, so this cannot turn its Return into a send.
                            .onKeyPress(.return, phases: .down) { press in
                                if press.modifiers.contains(.shift) { return .ignored }
                                submit()
                                return .handled
                            }

                        // While the bot works, sending steers: the computer
                        // folds the words into the running turn when the
                        // engine can take them, and holds them otherwise.
                        Button { submit() } label: {
                            Image(systemName: steersOnSend ? "arrow.turn.down.right" : "arrow.up")
                                .font(.system(size: 15, weight: .bold))
                                .foregroundStyle(canSend ? Color.white : Color.secondary)
                                .frame(width: 32, height: 32)
                                .background(
                                    Circle().fill(canSend ? BubbleColor.mine : Color.secondary.opacity(0.18))
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(!canSend)
                        .accessibilityLabel(steersOnSend ? "Steer" : "Send")
                        .accessibilityHint(steersOnSend ? "Sends into \(current.name)'s running turn" : "")
                        .accessibilityIdentifier("send-message")
                        .padding(.trailing, 6)
                        .padding(.top, 6)
                        .animation(.easeOut(duration: 0.15), value: canSend)
                    }

                    // One row of small controls inside the pill, the way
                    // other chat apps do it: slash commands, the model and
                    // mode chip, held messages, then voice. Chips scroll
                    // sideways instead of stacking rows above the composer.
                    HStack(spacing: 6) {
                        Button {
                            dictation.stop()
                            withAnimation(.spring(response: 0.3, dampingFraction: 0.75)) {
                                showCommandHUD.toggle()
                            }
                            Haptics.selection()
                        } label: {
                            Image(systemName: "command")
                                .font(.system(size: 13, weight: .bold))
                                .foregroundStyle(showCommandHUD ? Color.primary : Color.secondary)
                                .frame(width: 30, height: 32)
                        }
                        .buttonStyle(.plain)
                        .disabled(preparingAttachments || sendingMessage)
                        .accessibilityLabel("Slash commands")

                        // The held-messages chip never scrolls out of view;
                        // the model chip scrolls when the row is narrow.
                        if composerFocused && !heldSends.isEmpty && !queueExpanded {
                            QueuedChip(count: heldSends.count, steerable: canSteerHeld, steer: steerHeld) {
                                withAnimation(.snappy(duration: 0.2)) { queueExpanded = true }
                            }
                            .fixedSize()
                        }
                        ScrollView(.horizontal, showsIndicators: false) {
                            headerDetails
                        }
                        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)

                        Button {
                            composerFocused = false
                            dictation.toggle(capturing: draft)
                        } label: {
                            Image(systemName: dictation.isListening ? "mic.fill" : "mic")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(dictation.isListening ? Color.red : Color.primary)
                                .frame(width: 32, height: 32)
                                .background(
                                    Circle().fill(
                                        dictation.isListening
                                            ? Color.red.opacity(0.2)
                                            : Color.secondary.opacity(0.12)
                                    )
                                )
                                .symbolEffect(.pulse, isActive: dictation.isListening)
                        }
                        .buttonStyle(.plain)
                        // Command+D on a hardware keyboard, the desktop's
                        // dictation chord (QuickDictationRules).
                        .keyboardShortcut(KeyEquivalent(QuickDictationRules.shortcutKey), modifiers: .command)
                        .disabled(preparingAttachments || sendingMessage)
                        .accessibilityLabel(dictation.isListening ? "Stop dictation" : "Start dictation")

                        if current.isBot {
                            Button {
                                if session.voice.active {
                                    Task { await session.voice.interrupt() }
                                } else if case let .bot(bot) = current {
                                    dictation.stop()
                                    session.voice.start(session: session, bot: bot)
                                }
                            } label: {
                                Image(systemName: session.voice.active ? "waveform.circle.fill" : "waveform")
                                    .font(.system(size: 15, weight: .semibold))
                                    .foregroundStyle(session.voice.active ? Color.pink : Color.primary)
                                    .frame(width: 32, height: 32)
                                    .background(
                                        Circle().fill(
                                            session.voice.active
                                                ? Color.pink.opacity(0.2)
                                                : Color.secondary.opacity(0.12)
                                        )
                                    )
                                    .symbolEffect(.pulse, isActive: session.voice.phase == .listening)
                            }
                            .buttonStyle(.plain)
                            .disabled(preparingAttachments || sendingMessage)
                                .accessibilityLabel(session.voice.active ? "Interrupt voice turn" : "Talk with voice")
                            .accessibilityIdentifier("voice-mode")
                        }

                    }
                    .padding(.horizontal, 6)
                    .padding(.bottom, 6)
                    }
                    .chatComposerContainer()
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, composerFocused ? 4 : 6)
        // Sits right on the keyboard while typing.
        .padding(.bottom, composerFocused ? 4 : 8)
        .frame(maxWidth: CompanionLayout.chatWidth)
        .frame(maxWidth: .infinity)
        .onChange(of: composerFocused) { _, focused in
            if !focused { queueExpanded = false }
        }
        .onChange(of: heldSends.isEmpty) { _, empty in
            if empty { queueExpanded = false }
        }
    }

    private var canSteerHeld: Bool {
        QueuedSummary.canSteer(busy: current.busy, phoneWorkspace: session.isPhoneWorkspace,
                               approvalPending: hasPendingApproval, count: heldSends.count)
    }

    /// Sending while the bot works goes into its running turn.
    private var steersOnSend: Bool {
        current.busy && !session.isPhoneWorkspace
    }

    private func steerHeld() {
        let sends = heldSends, thread = threadId, chat = current
        Task { await session.steerQueued(sends, threadId: thread, in: chat) }
    }
}

/// The settled rows of a transcript. Equal when what it draws is equal, so
/// SwiftUI skips it while the composer changes; the closures are left out of
/// the comparison because they only reach state that outlives a render.
private struct TranscriptRowsView: View, Equatable {
    let transcript: [TranscriptRow]
    let versionGroups: [String: [Message]]
    let chat: Chat
    let openLink: (URL, Message) -> OpenURLAction.Result
    let openThread: (ThreadRef) -> Void

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.transcript == rhs.transcript && lhs.versionGroups == rhs.versionGroups && lhs.chat == rhs.chat
    }

    var body: some View {
        ForEach(Array(transcript.enumerated()), id: \.element.id) { index, row in
            VStack(alignment: .leading, spacing: 6) {
                // a gap in time is worth marking; a timestamp
                // on every message is just noise
                if startsANewStretch(at: index, in: transcript) {
                    Text(RelativeStamp.separator(row.head.date))
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Color.secondary.opacity(0.7))
                        .frame(maxWidth: .infinity)
                        .padding(.top, 10)
                        .padding(.bottom, 4)
                }
                switch row {
                case let .message(message) where message.kind == .sessionDivider:
                    SessionDividerRow()
                case let .message(message):
                    MessageRow(
                        chat: chat,
                        message: message,
                        versions: message.role == .user && message.kind == .text
                            ? versionGroups[message.parentId ?? ""] ?? [] : [],
                        endsRun: endsRun(at: index, in: transcript),
                        openLink: openLink,
                        openThread: openThread
                    )
                case let .activityRun(items):
                    ActivityRunChip(items: items, openThread: openThread)
                }
            }
            .id(row.id)
        }
    }

    /// True when this message opens a fresh stretch of conversation — the
    /// first one, or one that follows a gap of half an hour or more.
    private func startsANewStretch(at index: Int, in rows: [TranscriptRow]) -> Bool {
        guard index > 0 else { return true }
        return rows[index].at - rows[index - 1].endAt > 30 * 60 * 1000
    }

    /// True when the next message is from someone else (or there is none),
    /// which is where a run of bubbles gets its tail — one per run, like
    /// every messaging app, rather than one per bubble.
    private func endsRun(at index: Int, in rows: [TranscriptRow]) -> Bool {
        guard index + 1 < rows.count else { return true }
        let this = rows[index], next = rows[index + 1]
        if this.role != next.role { return true }
        if this.senderName != next.senderName { return true }
        // a card or a tool chip between two texts breaks the run visually
        return next.kind != .text
    }
}

struct MessageRow: View {
    let chat: Chat
    let message: Message
    /// Passed in rather than read from `session.state` here: reading it in
    /// body made every bubble re-render (and refilter the thread) on every
    /// state change, which defeated TranscriptRowsView's equality check.
    var versions: [Message] = []
    /// Last bubble of a run from the same side: the one that gets the tail.
    var endsRun = true
    let openLink: (URL, Message) -> OpenURLAction.Result
    /// Where an "Opened thread" chip goes; nil leaves the chip a receipt.
    var openThread: ((ThreadRef) -> Void)? = nil
    @Environment(Session.self) private var session
    @State private var editingText = ""
    @State private var showingEdit = false
    /// The text being selected, and the sheet's presentation in one value.
    @State private var selecting: SelectableText?

    @State private var showingReactions = false

    /// Transport tags contain paths on the paired computer. They belong in
    /// attachment cards, never on the clipboard or in the text-selection UI.
    private var attachedContent: AttachedMessageContent {
        AttachedMessageContent.parse(message.text ?? "")
    }

    var body: some View {
        VStack(alignment: message.role == .user ? .trailing : .leading, spacing: 6) {
            content

            if let comm = message.comm {
                // the chip already says what happened ("Posted in Standup");
                // a linked chip is not always a message sent to someone
                Label(message.tool?.name ?? "Messaged \(comm.withName)", systemImage: "arrow.up.right.bubble")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
            }

            if let reactions = message.reactions, !reactions.isEmpty {
                HStack(spacing: 6) {
                    ForEach(reactionGroups(reactions), id: \.emoji) { group in
                        Button("\(group.emoji) \(group.count)") {
                            Haptics.selection()
                            Task { await session.react(to: message, in: chat.threadId, emoji: group.emoji) }
                        }
                        .font(.system(size: 13))
                        .buttonStyle(.bordered)
                        .buttonBorderShape(.capsule)
                        .tint(group.mine ? Color.accentColor : Color.secondary)
                    }
                }
            }

            if versions.count > 1, let index = versions.firstIndex(where: { $0.id == message.id }),
               case let .bot(bot) = chat {
                HStack(spacing: 8) {
                    Button {
                        Task { await session.switchVersion(to: versions[index - 1], for: bot) }
                    } label: { Image(systemName: "chevron.left") }
                    .disabled(index == 0 || bot.busy == true)
                    Text("\(index + 1) of \(versions.count)")
                    Button {
                        Task { await session.switchVersion(to: versions[index + 1], for: bot) }
                    } label: { Image(systemName: "chevron.right") }
                    .disabled(index + 1 >= versions.count || bot.busy == true)
                }
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Color.secondary)
            }
        }
        // Touch and hold on any bubble opens this menu, the Grok Bot app's
        // shape: quick reactions on top, then Reply / Mark as Unread, then
        // Copy / Select Text / Copy Message ID. Partial selection (with the
        // system's Copy, Look Up, Translate) is one tap away in Select Text.
        .modifier(BubbleLongPressMenu(enabled: true) {
            if canReact {
                ControlGroup {
                    ForEach(EmojiCatalog.quick, id: \.self) { emoji in
                        Button { react(emoji) } label: { Text(emoji) }
                    }
                    Button { showingReactions = true } label: {
                        Label("More reactions", systemImage: "face.smiling")
                    }
                }
                .controlGroupStyle(.palette)
            }
            let visibleText = attachedContent.text
            if canReply || canMarkUnread {
                Section {
                    if canReply {
                        Button("Reply", systemImage: "arrowshape.turn.up.left") {
                            session.startReply(to: message, threadId: chat.threadId, preview: replyPreview(visibleText))
                        }
                    }
                    if canMarkUnread {
                        Button("Mark as Unread", systemImage: "envelope.badge") {
                            let target = chat
                            Task { await session.markUnread(target) }
                        }
                    }
                }
            }
            Section {
                if !visibleText.isEmpty {
                    Button("Copy", systemImage: "doc.on.doc") {
                        PlatformBridge.copyToPasteboard(visibleText)
                    }
                    Button("Select Text", systemImage: "selection.pin.in.out") {
                        selecting = SelectableText(text: visibleText)
                    }
                }
                let links = webLinks
                if links.count == 1, let link = links.first {
                    Button("Copy Link", systemImage: "link") {
                        PlatformBridge.copyToPasteboard(link.absoluteString)
                    }
                } else if links.count > 1 {
                    Menu("Copy Link", systemImage: "link") {
                        ForEach(links, id: \.absoluteString) { link in
                            Button(link.host() ?? link.absoluteString) {
                                PlatformBridge.copyToPasteboard(link.absoluteString)
                            }
                        }
                    }
                }
                Button("Copy Message ID", systemImage: "number") {
                    PlatformBridge.copyToPasteboard(message.id)
                }
            }
            // An attachment edit cannot faithfully reconstruct the upload.
            // Hiding this action is safer than silently dropping the file or
            // sending its computer-local transport path back as prose.
            if !session.isPhoneWorkspace, message.role == .user,
               message.kind == .text,
               attachedContent.attachments.isEmpty,
               case let .bot(bot) = chat {
                Section {
                    Button("Edit and retry", systemImage: "pencil") {
                        editingText = message.text ?? ""
                        showingEdit = true
                    }
                    .disabled(bot.busy == true)
                }
            }
        })
        .sheet(isPresented: $showingReactions) {
            NativeEmojiPicker { emoji in
                showingReactions = false
                react(emoji)
            }
        }
        .alert("Edit and retry", isPresented: $showingEdit) {
            TextField("Message", text: $editingText)
            Button("Cancel", role: .cancel) {}
            if case let .bot(bot) = chat {
                Button("Send") {
                    let text = editingText.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !text.isEmpty else { return }
                    Task { await session.edit(message, for: bot, text: text) }
                }
            }
        } message: {
            Text("This creates a new version and continues from there.")
        }
        .sheet(item: $selecting) { SelectableTextSheet(text: $0.text) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("message-\(message.id)")
    }

    /// Reactions live on the computer (`/api/threads/:id/messages/:id/reactions`);
    /// a phone-only chat and local placeholders have nowhere to keep them.
    private var canReact: Bool {
        message.kind == .text
    }

    /// Web links in the message, for Copy Link. A tap on a link still opens
    /// it; touch and hold now opens this menu instead of a link menu.
    private var webLinks: [URL] {
        let text = attachedContent.text
        guard !text.isEmpty, let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return [] }
        var seen = Set<String>()
        return detector.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match -> URL? in
            guard let url = match.url, ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
                  seen.insert(url.absoluteString).inserted else { return nil }
            return url
        }
        .prefix(5).map { $0 }
    }

    /// Reply sends `replyToId` with the next message, as the desktop does.
    private var canReply: Bool {
        !session.isPhoneWorkspace && message.kind == .text && message.checkIn == nil
    }

    private var canMarkUnread: Bool { !session.isPhoneWorkspace }

    private func react(_ emoji: String) {
        Haptics.selection()
        let target = chat
        Task { await session.react(to: message, in: target.threadId, emoji: emoji) }
    }

    private func replyPreview(_ text: String) -> String {
        let flat = text.split(whereSeparator: \.isNewline).joined(separator: " ")
        return flat.isEmpty ? "Message" : String(flat.prefix(120))
    }

    @ViewBuilder
    private var content: some View {
        switch message.kind {
        case .text:
            if let checkIn = message.checkIn {
                CheckInCardView(data: checkIn, openThread: openThread)
            } else {
                TextBubble(message: message, chat: chat, tailed: endsRun, openLink: openLink)
            }
        case .options:
            // A structured ask draws its own card: its answers are the
            // model's questions, not an allow/deny a tap could stand for.
            if message.card?.questions.isEmpty == false {
                QuestionCardView(chat: chat, message: message)
            } else {
                CardView(chat: chat, message: message)
            }
        case .secret:
            if let secret = message.secret {
                CredentialRequestCardView(chat: chat, message: message, secret: secret)
            } else if let text = message.text, !text.isEmpty {
                TextBubble(message: message, chat: chat, tailed: endsRun, openLink: openLink)
            }
        case .marketplace:
            if let card = message.marketplace {
                MarketplaceCardView(chat: chat, card: card)
            } else if let text = message.text, !text.isEmpty {
                TextBubble(message: message, chat: chat, tailed: endsRun, openLink: openLink)
            }
        case .activity:
            ActivityChip(tool: message.tool, threadRef: message.threadRef, openThread: openThread)
        case .screen:
            ScreenShot(threadId: chat.threadId, message: message)
        case .goalRun:
            if let run = message.goalRun { GoalReceiptRow(run: run) }
        case .digest, .sessionDivider:
            // Filtered out of the transcript rows or drawn as their own row.
            EmptyView()
        case .unknown:
            // A message kind from a newer computer. Almost everything the
            // harness sends carries `text`, so showing it is usually the
            // whole message and always better than a gap in the transcript.
            // When there is nothing to show, show nothing — a placeholder
            // saying "unsupported" is a worse gap than the gap.
            if let text = message.text, !text.isEmpty {
                TextBubble(message: message, chat: chat, tailed: endsRun, openLink: openLink)
            }
        }
    }

    private func reactionGroups(_ reactions: [Reaction]) -> [(emoji: String, count: Int, mine: Bool)] {
        Dictionary(grouping: reactions, by: \.emoji)
            .map { (emoji: $0.key, count: $0.value.count, mine: $0.value.contains { $0.by == "user" }) }
            .sorted { $0.emoji < $1.emoji }
    }
}

/// Where the engine started a fresh session inside this same conversation.
/// Earlier messages stay above; only the model's working context reset.
struct SessionDividerRow: View {
    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(Color.secondary.opacity(0.25)).frame(height: 0.5)
            Text("New session · earlier messages are kept above for you")
                .font(.system(size: 11))
                .foregroundStyle(Color.secondary)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Rectangle().fill(Color.secondary.opacity(0.25)).frame(height: 0.5)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 6)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("session-divider")
    }
}

private struct ShareFile: Identifiable {
    let url: URL
    var id: String { url.path }
}

/// A message's text on its way to the selection sheet.
/// `.contextMenu` that can be switched off without rebuilding the bubble.
private struct BubbleLongPressMenu<Items: View>: ViewModifier {
    let enabled: Bool
    @ViewBuilder let items: () -> Items

    func body(content: Content) -> some View {
        if enabled {
            content.contextMenu(menuItems: items)
        } else {
            content
        }
    }
}

struct SelectableText: Identifiable {
    let id = UUID()
    let text: String
}

private struct ActivityShareSheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct TextBubble: View {
    let message: Message
    var chat: Chat? = nil
    var tailed = true
    let openLink: (URL, Message) -> OpenURLAction.Result

    private var attachedContent: AttachedMessageContent {
        AttachedMessageContent.parse(chat == nil ? "" : (message.text ?? ""))
    }

    private var parsedDiff: (filename: String, diff: String)? {
        guard message.role != .user, let source = message.text else { return nil }
        let text = source.trimmingCharacters(in: .whitespacesAndNewlines)
        let diff: String
        if text.hasPrefix("```diff"), text.hasSuffix("```") {
            diff = String(text.dropFirst("```diff".count).dropLast(3))
                .trimmingCharacters(in: .whitespacesAndNewlines)
        } else if text.hasPrefix("diff --git ") {
            diff = text
        } else {
            return nil
        }
        let firstLine = diff.split(separator: "\n", maxSplits: 1).first.map(String.init) ?? ""
        let filename = firstLine.split(separator: " ").last.map(String.init)?
            .replacingOccurrences(of: "b/", with: "") ?? "Git patch"
        return (filename, diff)
    }

    var body: some View {
        let mine = message.role == .user
        let customCard = parsedDiff != nil
        // rooms attribute each line to the member who said it
        let speaker = message.from
        // No face beside the bubble: the bot's face is in the header, and in
        // a room the name line says who spoke. The bubble sits at the edge.
        HStack(alignment: .bottom, spacing: 0) {
            if mine { Spacer(minLength: 56) }

            VStack(alignment: .leading, spacing: 4) {
                if let speaker, !mine {
                    Text(speaker.name)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(MausPalette.color(speaker.color))
                }
                ForEach(message.generatedImages, id: \.path) { attachment in
                    TranscriptAttachmentView(
                        attachment: attachment, threadId: chat?.threadId ?? "",
                        messageId: message.id, foreground: mine ? BubbleColor.mineText : .primary
                    )
                }
                // Bots get markdown, you do not — the same split the desktop
                // makes. Markdown you did not intend is worse than markdown
                // you did: a message about `**` should show the asterisks.
                if let diff = parsedDiff {
                    GitPRDiffCardView(filename: diff.filename, diffText: diff.diff)
                } else if mine {
                    let shared = attachedContent
                    ForEach(Array(shared.attachments.enumerated()), id: \.offset) { _, attachment in
                        TranscriptAttachmentView(
                            attachment: attachment,
                            threadId: chat?.threadId ?? "",
                            messageId: message.id
                        )
                    }
                    let bodyText = chat == nil ? (message.text ?? "") : shared.text
                    if !bodyText.isEmpty {
                        // No `.textSelection`: touch and hold opens the
                        // message menu; Select Text there selects.
                        Text(bodyText)
                            .font(.body)
                            .foregroundStyle(BubbleColor.mineText)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else {
                    MarkdownText(
                        source: message.text ?? "",
                        scrollIdentifier: "message-\(message.id)-scroll",
                        openLink: { url in openLink(url, message) }
                    )
                        // Plain text views, not the selectable ones: those
                        // took touch and hold for word selection, so the
                        // message menu never opened. Select Text in the
                        // menu gives the system selection (Copy, Look Up,
                        // Translate) in a sheet.
                        .foregroundStyle(Color.primary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.horizontal, customCard ? 0 : 15)
            .padding(.vertical, customCard ? 0 : 11)
            .background(
                Group {
                    if !customCard {
                        SpeechBubble(tail: tailed ? (mine ? .trailing : .leading) : .none)
                            .fill(mine ? BubbleColor.mine : BubbleColor.theirs)
                    }
                }
            )
            // leave room for the tail below, so the next row does not sit on it
            .padding(.bottom, !customCard && tailed ? SpeechBubble.tailDrop() : 0)

            if !mine { Spacer(minLength: 44) }
        }
    }
}

/// A tool the bot ran. Deliberately quiet — these are the bulk of a busy
/// transcript and they are context, not content.
struct ActivityChip: View {
    let tool: ToolActivity?
    /// The thread this chip opened, when it opened one.
    var threadRef: ThreadRef? = nil
    var openThread: ((ThreadRef) -> Void)? = nil

    var body: some View {
        if let tool {
            let receipt = SkillExecutionReceiptView(
                skillName: tool.displayName,
                status: tool.ok.map { $0 ? "success" : "error" } ?? "running"
            )
            .padding(.leading, 2)

            if let threadRef, let openThread {
                // The receipt's own button has nothing to expand here, so the
                // whole chip is the link to the thread it names.
                Button {
                    Haptics.selection()
                    openThread(threadRef)
                } label: {
                    receipt.allowsHitTesting(false)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tool.displayName)
                .accessibilityHint("Opens the thread")
            } else {
                receipt
            }
        }
    }
}

/// A credential entered here is encrypted for the exact computer whose
/// public key was pinned by the pairing QR. Password AutoFill remains
/// provider-neutral: Apple Passwords works without another subscription,
/// while 1Password, Bitwarden and other enabled providers work as usual.
struct CredentialRequestCardView: View {
    let chat: Chat
    let message: Message
    let secret: SecretRequestCardData
    @Environment(Session.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @State private var value = ""
    @State private var fieldID = UUID()
    @State private var preparedSubmission: PreparedPhoneCredential?
    @State private var submissionTask: Task<Void, Never>?
    @State private var activeSubmissionID: UUID?
    @State private var submitting = false
    @State private var submitted = false
    @State private var submissionError: String?

    private struct RequestIdentity: Equatable {
        let connectionID: String?
        let botID: String?
        let threadID: String
        let messageID: String
        let target: String?
        let requestKey: String?
    }

    private var tint: Color { MausPalette.color(message.from?.color ?? chat.color) }
    private var requester: String { message.from?.name ?? chat.name }
    private var label: String { visible(secret.label) ?? "API credential" }
    private var accessibilityStatus: Text {
        if secret.provided == true {
            return secret.resumed == true
            ? Text("Saved securely. The task resumed.")
            : Text("Saved securely on your computer.")
        }
        if secret.dismissed == true { return Text("Not provided.") }
        if submitted { return Text("Encrypted and sent to your computer.") }
        if canEnterOnPhone { return Text("Enter it securely on this phone.") }
        if !hasSecurePairing { return Text("Pair again by QR code, or finish on your computer.") }
        return Text("Use secure phone access or Tailscale, or finish on your computer.")
    }

    private func visible(_ value: String?) -> String? {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }

    private var helpURL: URL? {
        guard let raw = secret.helpUrl,
              let url = URL(string: raw),
              url.scheme?.lowercased() == "https",
              url.host != nil,
              url.user == nil,
              url.password == nil
        else { return nil }
        return url
    }

    private var hasSecurePairing: Bool {
        guard secret.isPending,
              visible(secret.target) != nil,
              visible(secret.requestKey) != nil,
              let connection = session.connection
        else { return false }
        return connection.secretPublicKey != nil && connection.companionDeviceId != nil
    }

    private var hasProtectedTransport: Bool {
        session.phoneCredentialTransportIsProtected
    }

    private var canEnterOnPhone: Bool { hasSecurePairing && hasProtectedTransport }

    private var placeholder: String { visible(secret.placeholder) ?? label }

    private var canSubmit: Bool {
        guard canEnterOnPhone, !submitting, !submitted else { return false }
        return preparedSubmission != nil
            || !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var requestIdentity: RequestIdentity {
        let botID: String?
        switch chat {
        case let .bot(bot): botID = bot.id
        case .room: botID = message.from?.botId
        }
        return RequestIdentity(
            connectionID: session.connection?.id,
            botID: botID,
            threadID: chat.threadId,
            messageID: message.id,
            target: secret.target,
            requestKey: secret.requestKey
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 11) {
                Image(systemName: "key.fill")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(tint)
                    .frame(width: 38, height: 38)
                    .background(tint.opacity(0.13), in: RoundedRectangle(cornerRadius: 11, style: .continuous))

                VStack(alignment: .leading, spacing: 3) {
                    Text(label)
                        .font(.system(size: 16, weight: .semibold))
                    Text("Requested by \(requester)")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Color.secondary)
                }
                Spacer(minLength: 0)
            }

            if let description = visible(secret.description) {
                Text(description)
                    .font(.system(size: 14.5))
                    .foregroundStyle(Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if secret.provided == true {
                VStack(alignment: .leading, spacing: 8) {
                    Label(
                        secret.resumed == true ? "Saved securely. The task resumed." : "Saved securely on your computer.",
                        systemImage: "checkmark.shield.fill"
                    )
                    .foregroundStyle(.green)

                    if secret.resumed != true, let preparedSubmission {
                        Button(action: { send(preparedSubmission) }) {
                            HStack(spacing: 7) {
                                if submitting { ProgressView() }
                                Image(systemName: "arrow.clockwise")
                                Text(submitting ? "Resuming…" : "Try resuming the task")
                            }
                            .font(.system(size: 13, weight: .semibold))
                        }
                        .disabled(submitting || !hasProtectedTransport)
                    }
                }
            } else if secret.dismissed == true {
                Label("Not provided", systemImage: "xmark.circle")
                    .foregroundStyle(Color.secondary)
            } else if submitted {
                Label("Encrypted and saved on your computer", systemImage: "checkmark.shield.fill")
                    .foregroundStyle(.green)
            } else if canEnterOnPhone {
                VStack(alignment: .leading, spacing: 5) {
                    Label("Enter securely on this phone", systemImage: "lock.shield.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(tint)

                    if preparedSubmission == nil {
                        SecureField(placeholder, text: $value)
                            .id(fieldID)
                            .textContentType(.password)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .privacySensitive()
                            .disabled(submitting)
                            .submitLabel(.done)
                            .onSubmit { submit() }
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(
                                Color.secondary.opacity(0.1),
                                in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                            )
                            .accessibilityLabel(label)
                    } else {
                        Label(
                            submitting ? "Encrypted and saving…" : "Encrypted and ready to retry",
                            systemImage: "lock.fill"
                        )
                        .font(.system(size: 13))
                        .foregroundStyle(Color.secondary)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .padding(.horizontal, 12)
                        .background(
                            Color.secondary.opacity(0.1),
                            in: RoundedRectangle(cornerRadius: 11, style: .continuous)
                        )
                    }

                    Button(action: submit) {
                        HStack(spacing: 7) {
                            if submitting { ProgressView().tint(.white) }
                            Image(systemName: "lock.fill")
                            Text(
                                submitting
                                    ? "Saving securely…"
                                    : preparedSubmission == nil ? "Save securely" : "Try again securely"
                            )
                        }
                        .font(.system(size: 14, weight: .semibold))
                        .frame(maxWidth: .infinity, minHeight: 42)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(tint)
                    .disabled(!canSubmit)

                    if preparedSubmission != nil, !submitting, submissionError != nil {
                        Button("Enter a different value") {
                            discardPreparedSubmission()
                        }
                        .font(.system(size: 13, weight: .medium))
                    }

                    Text("Use Apple Passwords, 1Password, Bitwarden, or paste. The value is encrypted for your computer and never added to chat.")
                        .font(.system(size: 13))
                        .foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)

                    // Whose key (EngineKeyRules.scope), the desktop card's
                    // Company/Personal choice: the computer keeps the two apart.
                    if let scope = EngineKeyRules.scope(target: secret.target) {
                        Text(scope == "team"
                             ? "Saved as the team (Company) key on your computer, in Settings > AI & accounts > API keys."
                             : "Saved as your personal key on your computer, in Settings > AI & accounts > API keys.")
                            .font(.system(size: 12))
                            .foregroundStyle(Color.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    // Where to make one (EngineKeyRules.keyURL, the desktop
                    // card's "Get a key" link from shared/provider-accounts.ts).
                    if let url = EngineKeyRules.keyURL(target: secret.target) {
                        Link(destination: url) {
                            Label("Get a key", systemImage: "arrow.up.right.square")
                                .font(.system(size: 13, weight: .medium))
                        }
                    }
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            } else if !hasSecurePairing {
                VStack(alignment: .leading, spacing: 5) {
                    Label("Pair again to enter here", systemImage: "qrcode")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(tint)
                    Text("This pairing predates secure phone entry. Scan a fresh QR from Atomic, or finish this request on your computer.")
                        .font(.system(size: 13))
                        .foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            } else {
                VStack(alignment: .leading, spacing: 5) {
                    Label("Secure connection required", systemImage: "lock.shield.fill")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(tint)
                    Text("Switch to Secure phone access (HTTPS) or Tailscale, then try again. You can still finish this request on your computer.")
                        .font(.system(size: 13))
                        .foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(11)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            }

            if let submissionError = visible(submissionError) {
                Label(submissionError, systemImage: "exclamationmark.triangle.fill")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let error = visible(secret.error) {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let helpURL {
                Link(destination: helpURL) {
                    Label("Where to get this key", systemImage: "arrow.up.right")
                        .font(.system(size: 13, weight: .medium))
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(Color.secondary.opacity(0.09))
        )
        .overlay {
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(secret.isPending ? tint.opacity(0.65) : Color.clear, lineWidth: 1.25)
        }
        .accessibilityElement(children: canEnterOnPhone ? .contain : .combine)
        .accessibilityLabel("\(label). \(accessibilityStatus)")
        .onAppear {
            preparedSubmission = session.preparedCredential(
                chat: chat,
                message: message,
                secret: secret
            )
        }
        .onChange(of: requestIdentity) { _, _ in
            resetSensitiveState(clearPrepared: true)
            preparedSubmission = session.preparedCredential(
                chat: chat,
                message: message,
                secret: secret
            )
            submitted = false
        }
        .onChange(of: session.credentialEntryResetGeneration) { _, _ in
            suspendSensitiveEntry()
        }
        .onChange(of: session.status) { _, status in
            if status != .live { suspendSensitiveEntry() }
        }
        .onChange(of: scenePhase) { _, phase in
            // Password AutoFill and its Face ID sheet temporarily make the
            // scene inactive. Removing the SecureField at that point breaks
            // the very fill operation the user requested. A true background
            // transition (including locking the phone) still scrubs it.
            if phase == .background { suspendSensitiveEntry() }
        }
        .onDisappear {
            // The async request owns only ciphertext and is safe to finish.
            // Its envelope stays in Session so returning to this card can
            // retry the exact same operation after an ambiguous response.
            clearPlaintext()
            submissionError = nil
        }
    }

    private func submit() {
        guard canSubmit else { return }
        submissionError = nil
        if let preparedSubmission {
            send(preparedSubmission)
            return
        }

        // An API key gets the desktop's checks first (EngineKeyRules): a
        // pasted "Bearer " is dropped, a key with spaces or an impossible
        // length is refused here instead of being saved on the computer.
        var sealed = value
        if EngineKeyRules.appliesTo(target: secret.target) {
            switch EngineKeyRules.validate(value) {
            case .success(let key): sealed = key
            case .failure(let problem):
                submissionError = problem.message
                Haptics.notification(.error)
                return
            }
        }

        do {
            // Encryption happens synchronously. No task closure ever captures
            // the cleartext, and the native field is replaced immediately.
            let prepared = try session.prepareCredential(
                sealed,
                chat: chat,
                message: message,
                secret: secret
            )
            clearPlaintext()
            preparedSubmission = prepared
            send(prepared)
        } catch {
            clearPlaintext()
            submissionError = error.localizedDescription
            Haptics.notification(.error)
        }
    }

    private func send(_ prepared: PreparedPhoneCredential) {
        submissionTask?.cancel()
        let submissionID = UUID()
        activeSubmissionID = submissionID
        submissionError = nil
        submitting = true

        submissionTask = Task { @MainActor in
            do {
                try await session.provideCredential(prepared)
                guard !Task.isCancelled, activeSubmissionID == submissionID else { return }
                submitted = true
                Haptics.success()
            } catch {
                guard !Task.isCancelled, activeSubmissionID == submissionID else { return }
                // Keep only the exact ciphertext so Retry is the same
                // idempotent operation. The cleartext field is already gone.
                submissionError = error.localizedDescription
                Haptics.notification(.error)
            }

            guard activeSubmissionID == submissionID else { return }
            activeSubmissionID = nil
            submissionTask = nil
            submitting = false
        }
    }

    private func clearPlaintext() {
        value.removeAll(keepingCapacity: false)
        // Replacing the SecureField also clears UIKit's backing control,
        // including text inserted by Password AutoFill.
        fieldID = UUID()
    }

    private func suspendSensitiveEntry() {
        clearPlaintext()
        activeSubmissionID = nil
        submissionTask?.cancel()
        submissionTask = nil
        submitting = false
        submissionError = nil
        // Keep an already-encrypted envelope. If the request reached the
        // computer before iOS suspended it, foreground Retry must send the
        // exact same operation instead of generating fresh HPKE randomness.
    }

    private func resetSensitiveState(clearPrepared: Bool) {
        suspendSensitiveEntry()
        if clearPrepared, let preparedSubmission {
            session.discardPreparedCredential(preparedSubmission)
            self.preparedSubmission = nil
        }
    }

    private func discardPreparedSubmission() {
        resetSensitiveState(clearPrepared: true)
        submitted = false
    }

}

/// An option card. When it still has a request behind it, this is the
/// screen the companion exists for — a bot stopped, and only a person can
/// let it continue.
struct CardView: View {
    let chat: Chat
    let message: Message
    @Environment(Session.self) private var session
    @State private var answering = false

    /// The option this card offers that means "go ahead".
    ///
    /// Deliberately not the literal string "Allow". `options` is whatever the
    /// harness sent, and it only falls back to ["Allow", "Deny"] when the
    /// provider event named no choices of its own (`server/index.ts`) — a card
    /// is free to say "Yes", "Approve", "Allow once". Answering with a string
    /// the card never offered writes the grant and then hands the harness a
    /// choice it can reject, so the bot stays stopped with nothing on screen
    /// to explain it. The conventional label wins when it is present, which
    /// keeps the ordinary permission card behaving exactly as before.
    private var allowChoice: String? {
        guard let options = message.card?.options else { return nil }
        return options.first { $0.caseInsensitiveCompare("Allow") == .orderedSame }
            ?? options.first { !Self.isRefusal($0) }
    }

    /// One definition of "the refusal", shared by the button tint and the
    /// choice above so the two cannot drift apart.
    private static func isRefusal(_ option: String) -> Bool { OptionCard.isRefusal(option) }

    private var tint: Color { MausPalette.color(chat.color) }

    var body: some View {
        if let card = message.card {
            VStack(alignment: .leading, spacing: 10) {
                if card.isPending {
                    Label("\(chat.name) is waiting on you", systemImage: "hand.raised.fill")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(tint)
                }
                Text(card.title)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Color.primary)
                    .fixedSize(horizontal: false, vertical: true)
                if !card.subtitle.isEmpty {
                    Text(card.subtitle)
                        .font(.system(size: 15))
                        .foregroundStyle(Color.secondary)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }

                if let skill = card.skillRequest {
                    if let preview = skill.preview, let sha256 = skill.reviewedSha256 {
                        VStack(alignment: .leading, spacing: 7) {
                            HStack {
                                Text("Review the complete SKILL.md")
                                    .font(.system(size: 12, weight: .semibold))
                                Spacer()
                                Text("sha256 \(String(sha256.prefix(8)))")
                                    .font(.system(size: 10, design: .monospaced))
                                    .foregroundStyle(Color.secondary)
                            }
                            Text(skill.source.map { LocalizedStringKey("Source: \($0)") } ?? "Source: unknown")
                                .font(.system(size: 11))
                                .foregroundStyle(Color.secondary)
                                .textSelection(.enabled)
                            ScrollView(.vertical) {
                                Text(preview)
                                    .font(.system(size: 12, design: .monospaced))
                                    .foregroundStyle(Color.primary)
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .frame(maxHeight: 220)
                            .padding(10)
                            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                        }
                    } else {
                        Label(
                            "This proposal was created by an older build and cannot be safely applied. Deny it and ask the bot to create it again.",
                            systemImage: "exclamationmark.shield"
                        )
                        .font(.system(size: 12))
                        .foregroundStyle(.orange)
                    }
                }

                if let held = card.held {
                    Label(held, systemImage: "exclamationmark.shield")
                        .font(.system(size: 13))
                        .foregroundStyle(.orange)
                }

                if card.isPending {
                    HStack(spacing: 8) {
                        ForEach(card.options, id: \.self) { option in
                            Button {
                                Haptics.selection()
                                answering = true
                                Task {
                                    await session.answer(chat: chat, card: card, choice: option)
                                    answering = false
                                }
                            } label: {
                                Text(option)
                                    .font(.system(size: 15, weight: .semibold))
                                    .foregroundStyle(Self.isRefusal(option) ? Color.primary : .white)
                                    .frame(maxWidth: .infinity)
                                    .frame(height: 40)
                                    .background(
                                        Capsule().fill(Self.isRefusal(option) ? Color.secondary.opacity(0.18) : tint)
                                    )
                            }
                            .buttonStyle(.plain)
                            .disabled(
                                answering ||
                                    (card.skillRequest != nil && !Self.isRefusal(option) &&
                                        card.skillRequest?.reviewedSha256 == nil)
                            )
                        }
                    }
                    .padding(.top, 2)

                    // The grant key comes from the card. The phone never
                    // derives its own, so it cannot permit something subtly
                    // wider than the computer would have. The same goes for
                    // the answer: it is one of the options the card offered,
                    // never a string invented here.
                    if card.allowKey != nil, let allow = allowChoice, case .bot = chat {
                        Button("Always allow this tool") {
                            Haptics.selection()
                            answering = true
                            Task {
                                await session.answer(chat: chat, card: card, choice: allow, alwaysAllowPermission: true)
                                answering = false
                            }
                        }
                        .font(.system(size: 12))
                        .foregroundStyle(Color.secondary)
                        .frame(maxWidth: .infinity)
                        .disabled(answering)
                    }
                } else if let answered = card.answered {
                    Label(answered, systemImage: "checkmark.circle")
                        .font(.system(size: 14))
                        .foregroundStyle(Color.secondary)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(card.isPending ? tint.opacity(0.12) : Color.secondary.opacity(0.13))
            )
            .overlay {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .strokeBorder(card.isPending ? tint : .clear, lineWidth: 1.5)
            }
        }
    }
}

/// A marketplace connect tile: one service a bot suggested, Grok-style. A
/// featured server is added from the phone with one tap (the same registry
/// call the computer's Settings makes); an account built into Atomic (Apple
/// on the Mac), a Claude-account connector and a service nothing matched
/// point the person at the Mac, where that sign-in lives. Until the phone had this view, the card fell back to its text.
struct MarketplaceCardView: View {
    let chat: Chat
    let card: MarketplaceCardData
    @Environment(Session.self) private var session
    @State private var adding = false
    @State private var added: String?
    @State private var failed: String?

    private var tint: Color { MausPalette.color(chat.color) }

    // GrokBot tile shape: icon, name + one-line blurb, Authorize capsule on the right.
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                Text(String(card.name.prefix(1)).uppercased())
                    .font(.system(size: 17, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 40, height: 40)
                    .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(tint))
                VStack(alignment: .leading, spacing: 2) {
                    Text(card.name)
                        .font(.system(size: 16, weight: .semibold))
                    Text(subtitle)
                        .font(.system(size: 13))
                        .foregroundStyle(Color.secondary)
                        .lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if let added {
                    Label("Added", systemImage: "checkmark.circle.fill")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.green)
                        .labelStyle(.titleAndIcon)
                } else if card.featuredId != nil {
                    Button {
                        Haptics.selection()
                        adding = true
                        failed = nil
                        Task {
                            do { added = try await session.addFeaturedServer(card.featuredId!) }
                            catch { failed = error.localizedDescription }
                            adding = false
                        }
                    } label: {
                        Text(adding ? "…" : "Authorize")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 14)
                            .frame(height: 34)
                            .background(Capsule().fill(tint))
                    }
                    .buttonStyle(.plain)
                    .disabled(adding)
                }
            }
            if let added {
                Text("\(added) added. Finish sign-in in Settings > Marketplace on your Mac.")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
            }
            if let failed {
                Label(failed, systemImage: "exclamationmark.triangle")
                    .font(.system(size: 12))
                    .foregroundStyle(.orange)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(tint.opacity(0.12)))
        .overlay {
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(tint, lineWidth: 1.5)
        }
    }

    private var subtitle: String {
        switch card.source {
        case "account": return "Built into Atomic. Turn it on in Settings > Accounts on your Mac, then your bots can use it here too."
        case "featured": return "Connect \(card.name) to Atomic."
        case "claude": return "Connects through your Claude account: Settings > Marketplace on your Mac."
        default: return "\(card.name) isn't available in the Marketplace yet. You can send it to Chibitek as an idea from your Mac."
        }
    }
}

/// A frame of the bot's computer. In the paged shape the pixels are not in
/// the transcript — they are fetched here, once, when the row appears.
struct ScreenShot: View {
    let threadId: String
    let message: Message
    @Environment(Session.self) private var session
    @State private var image: UIImage?

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            } else {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(Color.secondary.opacity(0.13))
                    .frame(height: 160)
                    .overlay { ProgressView() }
            }
        }
        .task {
            guard image == nil else { return }
            let data: Data?
            if let inline = message.png, let decoded = Data(base64Encoded: inline) {
                data = decoded
            } else if message.hasImage == true {
                data = await session.image(threadId: threadId, messageId: message.id)
            } else {
                data = nil
            }
            image = data.flatMap(UIImage.init(data:))
        }
    }
}

/// The reply as it is being typed, styled to match the settled bubble it is
/// about to become — the handover should be invisible, and any difference in
/// padding or corner radius reads as the message jumping on arrival.
///
/// A caret rather than a spinner: a spinner says "something is happening
/// somewhere", which the reader already knows. A caret at the end of real
/// text says how far along it is.
///
/// The caret does not blink, deliberately. The obvious way to blink it —
/// `withAnimation(.repeatForever) { flag.toggle() }` in `onAppear` — animates
/// the change once and then sits still, and a caret that blinks twice and
/// stops looks more broken than one that never blinks. A correct version
/// animates opacity on a separate view, which needs a device to get right;
/// static is honest until then.
struct StreamingBubble: View {
    let text: String?
    let reasoning: String?
    var color: String = "blue"

    var body: some View {
        HStack(alignment: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                if let reasoning, !reasoning.isEmpty, text?.isEmpty != false {
                    AgentThoughtChamberView(
                        reasoning: String(reasoning.suffix(2_000)),
                        botName: "Bot",
                        mascotColor: MausPalette.color(color),
                        isStreaming: true
                    )
                }
                if let text, !text.isEmpty {
                    // Same renderer as the settled bubble, for the same
                    // reason as the padding: a live reply showing `**bold**`
                    // that snaps to bold on arrival is the message jumping,
                    // just in a different dimension. The parser tolerates the
                    // half-finished markdown this is always holding — an
                    // unclosed fence renders as code, an unclosed link as the
                    // characters typed so far.
                    MarkdownText(source: text, caret: true)
                        .foregroundStyle(Color.primary)
                }
            }
            .padding(.horizontal, 15)
            .padding(.vertical, 11)
            .background(SpeechBubble(tail: .leading).fill(BubbleColor.theirs))
            .padding(.bottom, SpeechBubble.tailDrop())
            Spacer(minLength: 44)
        }
        // No `.textSelection` on purpose: selecting text that is still growing
        // fights the reader, and the settled bubble a frame later is
        // selectable anyway.
    }
}

/// The held sends for one thread, as the desktop's composer shows them: one
/// line each, deletable, with a note when the harness held them for thread
/// capacity rather than because a turn is running.
private struct QueuedSendList: View {
    let sends: [QueuedSend]
    /// Steer needs a running turn to join; a held send with nothing running
    /// is about to start on its own.
    var steerable = false
    /// A direct bot's computer lifts the whole queue on Steer; a room steers
    /// only the first message, one at a time.
    var steersAll = false
    /// The running engine cannot take words mid-turn, so Steer stops the
    /// turn and the held words run next (the desktop's `steerInterrupts`).
    var steerInterrupts = false
    let cancel: (QueuedSend) -> Void
    var steer: () -> Void = {}
    /// Folds the list back into the composer's chip (shown while typing).
    var collapse: (() -> Void)? = nil
    @State private var steering = false
    @State private var showingAll = false

    /// Three rows, then "Show N more": the rest are a tap away.
    private static let visibleRows = 3

    private var showsCapacityNote: Bool {
        sends.contains { $0.reason == "capacity" }
    }

    private var visibleSends: [QueuedSend] {
        showingAll ? sends : Array(sends.prefix(Self.visibleRows))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Image(systemName: "arrow.turn.down.right")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Color.secondary)
                Text(QueuedSummary.label(count: sends.count))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Color.secondary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                if steerable {
                    Button {
                        steering = true
                        steer()
                    } label: {
                        Text(QueuedSummary.steerTitle(count: sends.count, steersAll: steersAll))
                            .font(.system(size: 14, weight: .semibold))
                            .padding(.horizontal, 4)
                            .frame(minHeight: 30)
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .controlSize(.small)
                    .disabled(steering)
                    .accessibilityLabel(sends.count > 1 && steersAll
                        ? "Steer all \(sends.count) queued messages into the running turn now"
                        : "Steer the queued message into the running turn now")
                    .accessibilityHint(steerInterrupts ? "Stops the current reply, then sends" : "")
                    .accessibilityIdentifier("steer-queued")
                }
                if let collapse {
                    Button(action: collapse) {
                        Image(systemName: "chevron.down")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Color.secondary)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Hide queued messages")
                }
            }
            if showsCapacityNote {
                Text("Starts when this bot has a free thread slot.")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
            } else if steerable && steerInterrupts {
                Text("Steer stops the current reply, then sends these.")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
            }
            ForEach(Array(visibleSends.enumerated()), id: \.element.queueId) { index, send in
                HStack(spacing: 8) {
                    Text(send.text)
                        .font(.system(size: 14))
                        .foregroundStyle(Color.primary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button {
                        cancel(send)
                    } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(Color.secondary)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Delete queued message \(index + 1) of \(sends.count)")
                }
                .padding(.leading, 10)
                .padding(.trailing, 2)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10))
                // Touch and hold a row for the same actions.
                .contextMenu {
                    if steerable {
                        Button(QueuedSummary.steerTitle(count: sends.count, steersAll: steersAll), systemImage: "arrow.turn.down.right") {
                            steering = true
                            steer()
                        }
                    }
                    Button("Delete", systemImage: "trash", role: .destructive) { cancel(send) }
                }
            }
            if sends.count > Self.visibleRows {
                Button(showingAll ? "Show less" : "Show \(QueuedSummary.countText(sends.count - Self.visibleRows)) more") {
                    withAnimation(.snappy(duration: 0.2)) { showingAll.toggle() }
                }
                .font(.system(size: 13, weight: .medium))
                .padding(.leading, 4)
            }
        }
        .padding(.horizontal, 4)
        .onChange(of: sends.map(\.queueId)) { _, _ in steering = false }
        // A refused steer that falls back to Stop may leave the rows in
        // place for a moment; never leave the button dead.
        .task(id: steering) {
            guard steering else { return }
            try? await Task.sleep(for: .seconds(20))
            steering = false
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(sends.count == 1 ? "1 queued message" : "\(QueuedSummary.countText(sends.count)) queued messages")
        .accessibilityIdentifier("queued-list")
    }
}

/// Held messages folded into one chip inside the composer while typing.
/// Tap opens the list; touch and hold steers without opening it.
private struct QueuedChip: View {
    let count: Int
    let steerable: Bool
    let steer: () -> Void
    let expand: () -> Void

    var body: some View {
        Button(action: expand) {
            HStack(spacing: 4) {
                Image(systemName: "arrow.turn.down.right")
                    .font(.system(size: 10, weight: .bold))
                Text(QueuedSummary.label(count: count))
                Image(systemName: "chevron.up")
                    .font(.system(size: 9, weight: .bold))
            }
            .font(.system(size: 12, weight: .semibold))
            .foregroundStyle(Color.accentColor)
            .padding(.horizontal, 10)
            .frame(height: 24)
            .background(Capsule().fill(Color.accentColor.opacity(0.14)))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .contextMenu {
            if steerable {
                Button("Steer now", systemImage: "arrow.turn.down.right", action: steer)
            }
            Button("Show queued", systemImage: "list.bullet", action: expand)
        }
        .accessibilityLabel("\(QueuedSummary.label(count: count)) messages")
        .accessibilityHint("Shows the queued messages and Steer")
        .accessibilityIdentifier("queued-chip")
    }
}

/// "Replying to …" above the composer after Reply in a message's menu.
private struct ReplyingToBar: View {
    let preview: String
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            RoundedRectangle(cornerRadius: 1.5)
                .fill(Color.accentColor)
                .frame(width: 3, height: 28)
            VStack(alignment: .leading, spacing: 1) {
                Text("Replying to")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Color.secondary)
                Text(preview)
                    .font(.system(size: 13))
                    .foregroundStyle(Color.primary)
                    .lineLimit(1)
            }
            Spacer(minLength: 4)
            Button(action: cancel) {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Color.secondary)
                    .frame(width: 30, height: 30)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Cancel reply")
        }
        .padding(.leading, 10)
        .padding(.trailing, 2)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("replying-to")
    }
}

private extension View {
    func headerDetailCapsule() -> some View {
        font(.system(size: 12, weight: .medium))
            .foregroundStyle(Color.secondary)
            .padding(.horizontal, 10)
            .frame(height: 24)
            .contentShape(Capsule())
            .glassCapsule()
    }
}

/// A turn moved to another engine: a short line above the composer naming
/// the new engine and when the old one resets, which fades after eight
/// seconds, as the desktop's does. Tap to close it sooner. Nothing goes in
/// the chat, and Settings on this iPhone turns it off.
private struct EngineSwitchNotice: View {
    let change: EngineSwitch
    @State private var visible = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Group {
            if visible {
                Text(verbatim: change.text())
                    .font(.system(size: 13))
                    .foregroundStyle(Color.secondary)
                    .multilineTextAlignment(.leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .frame(maxWidth: CompanionLayout.chatWidth, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 12).fill(.ultraThinMaterial))
                    .padding(.horizontal, 16)
                    .padding(.bottom, 6)
                    .transition(.opacity)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        withAnimation(reduceMotion ? nil : .easeIn(duration: 0.2)) { visible = false }
                    }
                    .accessibilityAddTraits(.updatesFrequently)
                    .accessibilityHint(Text("Tap to close"))
                    .accessibilityIdentifier("engine-switched")
            }
        }
        .task(id: change.sequence) {
            let remaining = change.remaining(now: .now)
            guard remaining > 0 else { return }
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { visible = true }
            try? await Task.sleep(for: .seconds(remaining))
            guard !Task.isCancelled else { return }
            withAnimation(reduceMotion ? nil : .easeIn(duration: 0.6)) { visible = false }
        }
    }
}

/// Marks text that Apple Intelligence wrote on this phone.
private struct OnThisIPhoneLabel: View {
    var body: some View {
        Label("On this iPhone", systemImage: "sparkles")
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(Color.secondary)
            .accessibilityLabel("Written by Apple Intelligence on this iPhone")
    }
}

/// Messages waiting on the phone while the computer is unreachable.
private struct OfflineOutboxView: View {
    let entries: [OutboxEntry]
    let unreachable: Bool
    let canAnswer: Bool
    let remove: (OutboxEntry) -> Void
    let answer: (OutboxEntry) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if unreachable {
                Label(
                    entries.isEmpty
                        ? "Your computer is unreachable. Messages you send wait here and go when it's back."
                        : "Waiting for your computer. These send in order when it's back.",
                    systemImage: "wifi.slash"
                )
                .font(.system(size: 12))
                .foregroundStyle(Color.secondary)
                .fixedSize(horizontal: false, vertical: true)
            } else if !entries.isEmpty {
                Label("Sending what waited…", systemImage: "arrow.up.circle")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
            }
            ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                HStack(spacing: 8) {
                    Image(systemName: "clock")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Color.secondary)
                    Text(entry.text)
                        .font(.system(size: 14))
                        .foregroundStyle(Color.primary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button {
                        remove(entry)
                    } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(Color.secondary)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Delete waiting message \(index + 1) of \(entries.count)")
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
            }
            if unreachable, canAnswer, let latest = entries.last {
                Button {
                    answer(latest)
                } label: {
                    Label("Answer on this iPhone", systemImage: "sparkles")
                        .font(.system(size: 13, weight: .semibold))
                }
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .accessibilityHint("Apple Intelligence answers here. Nothing is sent to your computer or its bots.")
                .accessibilityIdentifier("answer-on-iphone")
            }
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("offline-outbox")
    }
}

/// A reply written on this phone while the computer was unreachable. It is
/// not part of the thread: the computer and its bots never see it.
private struct LocalAnswerBubble: View {
    let answer: Session.LocalAnswer
    let computerName: String?
    let dismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                OnThisIPhoneLabel()
                Text("· not sent to \(computerName ?? "your computer")")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button(action: dismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Color.secondary)
                        .frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Dismiss local answer")
            }
            Text(answer.question)
                .font(.system(size: 13))
                .foregroundStyle(Color.secondary)
                .lineLimit(2)
            if let text = answer.answer {
                Text(text)
                    .font(.system(size: 16))
                    .textSelection(.enabled)
            } else if let error = answer.error {
                Label(error, systemImage: "exclamationmark.triangle")
                    .font(.system(size: 14))
                    .foregroundStyle(Color.orange)
            } else {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Working on this iPhone…")
                        .font(.system(size: 14))
                        .foregroundStyle(Color.secondary)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 16)
                .strokeBorder(Color.secondary.opacity(0.4), style: StrokeStyle(lineWidth: 1, dash: [4, 3]))
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("local-answer")
    }
}

struct CheckInCardView: View {
    @Environment(Session.self) private var session
    let data: CheckInData
    var openThread: ((ThreadRef) -> Void)?
    @State private var expanded = false
    private var items: [CheckInData.Item] {
        data.items.filter { item in
            if session.dismissedCheckIns.contains(item.id) { return false }
            if let resultId = item.resultId, let target = item.target,
               let task = session.state.bot(target.botId)?.tasks?.first(where: { $0.threadId == target.threadId }),
               let result = task.readyResult,
               result.id != resultId || task.reviewedResultId == resultId { return false }
            return true
        }
    }
    private func review(_ item: CheckInData.Item) {
        guard let target = item.target, let resultId = item.resultId,
              let task = session.state.bot(target.botId)?.tasks?.first(where: { $0.threadId == target.threadId }),
              task.readyResult?.id == resultId else { session.dismissCheckIn(item.id); return }
        // Hide it now; the computer's review mark follows.
        session.dismissCheckIn(item.id)
        Task { await session.reviewResult(botId: target.botId, task: task) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(items.isEmpty ? "All caught up" : "\(BadgeCount.text(items.count)) \(items.count == 1 ? "thing needs" : "things need") you")
                .font(.headline)
            ForEach(expanded ? items : Array(items.prefix(3))) { item in
                VStack(alignment: .leading, spacing: 6) {
                    Text(item.sentence).font(.body).fixedSize(horizontal: false, vertical: true)
                    HStack {
                        if let target = item.target {
                            Button {
                                Task {
                                    await session.openCheckIn(target, messageId: item.resultId)
                                    if item.resultId != nil { review(item) }
                                }
                            } label: {
                                Text("Open").frame(minWidth: 72, minHeight: 44)
                            }
                            .buttonStyle(.borderedProminent)
                            .accessibilityLabel("Open \(target.title)")
                        }
                        Button { review(item) } label: {
                            Text("Dismiss").frame(minWidth: 72, minHeight: 44)
                        }
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Dismiss \(item.sentence)")
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 12))
            }
            if !expanded && items.count > 3 {
                Button("Show more (\(BadgeCount.text(items.count - 3)))") { expanded = true }
                    .frame(minHeight: 44)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityIdentifier("check-in-card")
    }
}
