import SwiftUI
import CompanionCore
import AVFoundation

extension View {
    func chatHeaderContainer() -> some View {
        padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 8)
            .frame(maxWidth: CompanionLayout.headerWidth).frame(maxWidth: .infinity)
            .background(
                Rectangle().fill(.ultraThinMaterial)
                    .mask(VStack(spacing: 0) {
                        Color.black
                        LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 20)
                    })
                    .padding(.bottom, -20).ignoresSafeArea(edges: .top).allowsHitTesting(false)
            )
    }

    /// Shared with the connected-session composer, including multiline corners.
    func chatComposerContainer() -> some View {
        frame(minHeight: 44).glassSheet(cornerRadius: 22)
    }
}

struct ChatIdentityLabel: View {
    let title: String
    var subtitle: String? = nil
    var symbol: String? = nil
    var body: some View {
        HStack(spacing: 6) {
            Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(Color.primary).lineLimit(1)
            if let subtitle { Text(subtitle).font(.system(size: 13)).foregroundStyle(Color.secondary).lineLimit(1) }
            if let symbol { Image(systemName: symbol).font(.system(size: 11, weight: .bold)).foregroundStyle(Color.secondary) }
        }
        .padding(.leading, 12).padding(.trailing, 10).frame(height: 32).contentShape(Capsule())
    }
}

struct PhoneChatHeader<Actions: View>: View {
    let subtitle: String
    var showsProviderSelection = true
    @ViewBuilder let actions: () -> Actions
    @AppStorage("atomic.phoneChat.provider") private var provider = "ollama"

    var body: some View {
        HStack(alignment: .top) {
            NavigationLink { SettingsView() } label: {
                Image(systemName: "gearshape").font(.system(size: 20))
                    .frame(width: 44, height: 44)
            }.glassCapsule().accessibilityLabel("Settings")
            Spacer(minLength: 8)
            VStack(spacing: 6) {
                AnimatedChibiMark(size: 60)
                ChatIdentityLabel(title: "Chibi").glassCapsule()
                Text(subtitle).font(.system(size: 12)).foregroundStyle(.secondary)
                    .lineLimit(1)
            }.accessibilityIdentifier("phone-chat-header")
            Spacer(minLength: 8)
            Menu {
                if showsProviderSelection {
                    Section("Chat on this iPhone") {
                        Button("Ollama") { provider = "ollama" }
                        Button("On-device") { provider = "local" }
                    }
                }
                actions()
            } label: {
                Image(systemName: "ellipsis").font(.system(size: 20, weight: .semibold))
                    .frame(width: 44, height: 44)
            }.glassCapsule().accessibilityLabel("Chat options")
        }
        .chatHeaderContainer()
    }
}

struct PhoneChatBubble: View {
    let message: LocalChatMessage
    @Environment(\.openURL) private var openURL
    var body: some View {
        TextBubble(message: message.transcriptMessage) { url, _ in
            openURL(url)
            return .handled
        }
    }
}

/// Uses the same native dictation engine and glass composer as remote sessions.
struct PhoneChatComposer<Actions: View>: View {
    @Binding var draft: String
    let disabled: Bool
    let running: Bool
    var suspended = false
    var resetID = 0
    let inputID: String
    let send: () -> Void
    let stop: () -> Void
    @ViewBuilder let actions: () -> Actions
    @StateObject private var dictation = SpeechDictation()
    @Environment(\.scenePhase) private var scenePhase
    @FocusState private var focused: Bool

    private var canSend: Bool { !disabled && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error = dictation.error { Text(error).font(.caption).foregroundStyle(.orange) }
            GlassGroup(spacing: 10) {
                HStack(alignment: .bottom, spacing: 10) {
                    Menu { actions() } label: {
                        Image(systemName: "plus").font(.system(size: 20, weight: .medium))
                            .frame(width: 44, height: 44)
                    }.glassCapsule().accessibilityLabel("More")
                        .simultaneousGesture(TapGesture().onEnded { dictation.stop() })
                    HStack(alignment: .bottom, spacing: 6) {
                        TextField(dictation.isListening ? "Listening…" : "Ask Chibi", text: $draft, axis: .vertical)
                            .font(.system(size: 17)).lineLimit(1...5)
                            .padding(.vertical, 11).padding(.leading, 15)
                            .focused($focused).disabled(disabled || running)
                            .allowsHitTesting(!dictation.isListening && !dictation.isStarting)
                            .accessibilityIdentifier(inputID)
                        Button {
                            focused = false
                            dictation.toggle(capturing: draft)
                        } label: {
                            Image(systemName: dictation.isListening ? "mic.fill" : "mic")
                                .font(.system(size: 15, weight: .semibold))
                                .foregroundStyle(dictation.isListening ? Color.red : Color.primary)
                                .frame(width: 32, height: 32)
                                .background(Color.secondary.opacity(0.12), in: Circle())
                        }.buttonStyle(.plain).padding(.bottom, 6)
                            .disabled(disabled || running)
                            .accessibilityLabel(dictation.isListening ? "Stop dictation" : "Start dictation")
                        Button {
                            dictation.stop()
                            if running { stop() } else { send() }
                        } label: {
                            Image(systemName: running ? "stop.fill" : "arrow.up")
                                .font(.system(size: 15, weight: .bold))
                                .foregroundStyle(canSend || running ? Color.white : Color.secondary)
                                .frame(width: 32, height: 32)
                                .background(canSend || running ? BubbleColor.mine : Color.secondary.opacity(0.18), in: Circle())
                        }.buttonStyle(.plain).padding(.trailing, 6).padding(.bottom, 6)
                            .disabled(!running && !canSend).accessibilityLabel(running ? "Stop" : "Send")
                    }.chatComposerContainer()
                }
            }
        }
        .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 8)
        .frame(maxWidth: CompanionLayout.chatWidth).frame(maxWidth: .infinity)
        .onChange(of: dictation.transcript) { _, spoken in
            draft = Dictation.draft(base: dictation.base, transcript: spoken)
        }
        .onChange(of: scenePhase) { _, phase in if phase != .active { dictation.stop() } }
        .onChange(of: suspended) { _, paused in if paused { dictation.stop() } }
        .onChange(of: resetID) { _, _ in dictation.stop() }
        .onChange(of: running) { _, active in if active { dictation.stop() } }
        .onDisappear { dictation.stop() }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { _ in dictation.stop() }
    }
}
