// A standalone conversation with Apple Intelligence on this phone. Reachable
// before any computer is paired; never sent to a computer or any network
// service. Like other app data, it can still go into an iCloud/iTunes device
// backup unless the user excludes the app from backups themselves.
import SwiftUI
import CompanionCore
import Foundation

struct LocalChatView: View {
    var isRoot = false
    @Environment(Session.self) private var session
    @State private var draft = ""
    @State private var composerResetID = 0

    var body: some View {
        VStack(spacing: 0) {
            PhoneChatHeader(subtitle: "On this iPhone", showsProviderSelection: isRoot) {
                modelPicker
                Button("New conversation") { composerResetID += 1; session.clearLocalChat(); draft = "" }
                    .disabled(session.localChatLog.messages.isEmpty && draft.isEmpty)
            }
            if let unavailableMessage {
                Text(unavailableMessage)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color(uiColor: .secondarySystemBackground))
            }
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 14) {
                        if session.localChatLog.messages.isEmpty {
                            Text("Ask a question. It's answered on this iPhone, without the computer.")
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .center)
                                .padding(.top, 60)
                        }
                        ForEach(session.localChatLog.messages) { message in
                            LocalChatBubble(message: message).id(message.id)
                        }
                        if session.localChatGenerating {
                            HStack(spacing: 8) {
                                ProgressView()
                                Text("Thinking…").foregroundStyle(.secondary)
                            }
                            .id("generating")
                        }
                        if let error = session.localChatError {
                            Text(error)
                                .font(.footnote)
                                .foregroundStyle(.red)
                                .id("error")
                                .accessibilityIdentifier("local-chat-error")
                        }
                    }
                    .padding(.horizontal, 16).padding(.vertical, 12)
                    .frame(maxWidth: CompanionLayout.chatWidth, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .onChange(of: session.localChatLog.messages.count) { _, _ in scrollToEnd(proxy) }
                .onChange(of: session.localChatGenerating) { _, _ in scrollToEnd(proxy) }
            }
            composer
#if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-local-chat-preview") {
                // Invisible, test-only controls: XCUITest drives the app as
                // a separate process and cannot call Session's methods
                // directly, so a UI regression test that needs an in-process
                // seam (holding a reply open past cancellation, or sending
                // while on-device intelligence is forced off) taps these
                // instead. Gated on the preview fixture argument, so they
                // never appear in a shipped build or a normal debug run.
                HStack(spacing: 0) {
                    Button("Release Held") { session.debugReleaseHeldLocalChatRequests() }
                        .accessibilityIdentifier("local-chat-debug-release-held")
                    Button("Send While Disabled") { session.debugSendLocalChatWhileForcedDisabled("forced while disabled") }
                        .accessibilityIdentifier("local-chat-debug-send-while-disabled")
                }
                .opacity(0.02)
            }
#endif
        }
        .toolbar(isRoot ? .hidden : .visible, for: .navigationBar)
        .onAppear { Task { await session.refreshOnDeviceAvailability(); await session.downloadedModels.refresh() } }
    }

    private var unavailableMessage: String? {
        if session.localModelID != "apple" {
            return session.downloadedModels.installed.contains(session.localModelID) ? nil : "Download this model in Models before chatting."
        }
        if !session.onDeviceEnabled { return OnDeviceUnavailableReason.turnedOff.message }
        if case let .unavailable(reason) = session.onDeviceAvailability { return reason.message }
        return nil
    }

    private var composerDisabled: Bool { unavailableMessage != nil || session.downloadedModels.downloading != nil || session.downloadedModels.generating && !session.localChatGenerating }

    private var modelPicker: some View {
        Group {
            Picker("Model", selection: Binding(get: { session.localModelID }, set: { session.localModelID = $0 })) {
                Text("Apple Intelligence").tag("apple")
                ForEach(DownloadableModel.catalog) { model in Text(model.label).tag(model.id) }
            }
            .disabled(session.localChatGenerating || session.downloadedModels.generating)
            .accessibilityIdentifier("local-model-picker")
            NavigationLink("Models") { DownloadedModelsView(session: session) }
        }
    }

    private var composer: some View {
        PhoneChatComposer(draft: $draft, disabled: composerDisabled,
            running: session.localChatGenerating, resetID: composerResetID, inputID: "local-chat-input",
            send: {
                let text = draft
                draft = ""
                session.sendLocalChat(text)
            }, stop: { session.stopLocalChat() }) {
                Button("New conversation") { composerResetID += 1; session.clearLocalChat(); draft = "" }
                    .disabled(session.localChatLog.messages.isEmpty && draft.isEmpty)
                NavigationLink("Models") { DownloadedModelsView(session: session) }
        }
    }

    private func scrollToEnd(_ proxy: ScrollViewProxy) {
        withAnimation {
            if session.localChatGenerating {
                proxy.scrollTo("generating", anchor: .bottom)
            } else {
                proxy.scrollTo(session.localChatLog.messages.last?.id, anchor: .bottom)
            }
        }
    }
}

private struct LocalChatBubble: View {
    let message: LocalChatMessage

    var body: some View {
        PhoneChatBubble(message: message)
        .accessibilityIdentifier(message.role == .user ? "local-chat-message-user" : "local-chat-message-assistant")
    }
}
