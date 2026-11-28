// Dictate from anywhere on iPhone and iPad (docs/chibitek/dictation.md,
// "iPhone and iPad"): the closest thing to the desktop's system-wide Command+D
// that iOS allows. iOS has no global hotkeys, one app cannot type into
// another, and a custom keyboard extension gets no microphone, so:
//
//   - "Dictate with Atomic" is an App Shortcut. Put it on the Action Button,
//     Back Tap, a Control Center shortcut, or say it to Siri; it opens Atomic
//     straight into this sheet, already listening.
//   - The words are recognized on the phone (SpeechDictation, on-device when
//     the language supports it) and copied to the clipboard when you stop,
//     ready to paste in the app you came from.
//   - In a chat, Command+D on a hardware keyboard toggles dictation in the
//     message box (ChatView), the desktop's chord.
//
// No model call: the transcript is copied as recognized.
import AppIntents
import CompanionCore
import SwiftUI
import UIKit

/// The open request, shared by the intent (which runs in the app process,
/// since it opens the app) and the root view that shows the sheet.
@MainActor
@Observable
final class QuickDictationRequests {
    static let shared = QuickDictationRequests()
    var isPresented = false
    func open() { isPresented = true }
}

struct DictateWithAtomicIntent: AppIntent {
    static let title: LocalizedStringResource = "Dictate with Atomic"
    static let description = IntentDescription("Opens Atomic listening. When you stop, your words are copied so you can paste them in any app.")
    static let openAppWhenRun = true

    @MainActor
    func perform() async throws -> some IntentResult {
        QuickDictationRequests.shared.open()
        return .result()
    }
}

struct AtomicAppShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: DictateWithAtomicIntent(),
            phrases: [
                "Dictate with \(.applicationName)",
                "Start \(.applicationName) dictation",
            ],
            shortTitle: "Dictate",
            systemImageName: "mic.fill"
        )
    }
}

struct QuickDictationView: View {
    @Environment(\.dismiss) private var dismiss
    @StateObject private var dictation = SpeechDictation()
    @State private var copied: String?

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Image(systemName: dictation.isListening ? "mic.fill" : "mic")
                    .font(.system(size: 44, weight: .semibold))
                    .foregroundStyle(dictation.isListening ? Color.red : Color.secondary)
                    .symbolEffect(.pulse, isActive: dictation.isListening)
                    .padding(.top, 24)
                    .accessibilityHidden(true)

                ScrollView {
                    Group {
                        if dictation.transcript.isEmpty {
                            Text(dictation.isListening ? "Listening…" : "Tap Start to dictate.")
                                .foregroundStyle(.secondary)
                        } else {
                            Text(dictation.transcript)
                                .foregroundStyle(.primary)
                        }
                    }
                    .font(.title3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
                }
                .frame(maxHeight: 260)

                if let error = dictation.error {
                    Text(error).font(.footnote).foregroundStyle(.red)
                } else if copied != nil {
                    Label("Copied. Paste it in any app.", systemImage: "doc.on.clipboard")
                        .font(.footnote).foregroundStyle(.secondary)
                }

                Button {
                    if dictation.isListening || dictation.isStarting {
                        finish()
                    } else {
                        copied = nil
                        dictation.toggle(capturing: "")
                    }
                } label: {
                    Text(dictation.isListening || dictation.isStarting ? "Stop and copy" : "Start")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .keyboardShortcut(KeyEquivalent(QuickDictationRules.shortcutKey), modifiers: .command)

                Text("iOS does not let one app type into another, so Atomic copies your words instead. Add \"Dictate with Atomic\" to the Action Button or Control Center from Settings or the Shortcuts app.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 20)
            .navigationTitle("Dictate")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") {
                        finish()
                        dismiss()
                    }
                }
            }
        }
        .onAppear { dictation.toggle(capturing: "") }
        // A swipe down keeps the words too.
        .onDisappear { if dictation.isListening || dictation.isStarting { finish() } }
    }

    private func finish() {
        let text = QuickDictationRules.clipboardText(transcript: dictation.transcript)
        dictation.stop()
        if let text {
            UIPasteboard.general.string = text
            copied = text
        }
    }
}
