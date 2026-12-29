// Walkie's voice: the ElevenLabs key it speaks with and which voice it uses,
// plus the optional on-device voice that reads when ElevenLabs can't.
//
// The key is pasted once and kept in this phone's Keychain — never in
// defaults, never sent to the computer. It is checked against ElevenLabs
// before it is saved, so a bad key fails at the paste rather than on the
// first reply.
import CompanionCore
import Security
import SwiftUI
import UIKit

enum WalkieVoicePrefs {
    static let voiceId = "walkie.voiceId"
    static let useAgentVoices = "walkie.useAgentVoices"
    static let duplexEnabled = "walkie.duplexEnabled"

    static var isDuplexEnabled: Bool {
        if UserDefaults.standard.object(forKey: duplexEnabled) == nil { return true }
        return UserDefaults.standard.bool(forKey: duplexEnabled)
    }
}

enum WalkieVoiceKey {
    private static let service = "com.openmausbot.walkie.elevenlabs"
    private static let account = "api-key"

    private static var identity: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    static func read() -> String? {
        var query = identity
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
              let data = item as? Data,
              let key = String(data: data, encoding: .utf8),
              !key.isEmpty else { return nil }
        return key
    }

    @discardableResult
    static func save(_ key: String) -> Bool {
        let data = Data(key.utf8)
        var status = SecItemUpdate(identity as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var add = identity
            add[kSecValueData as String] = data
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(add as CFDictionary, nil)
        }
        return status == errSecSuccess
    }

    static func remove() {
        SecItemDelete(identity as CFDictionary)
    }
}

struct WalkieVoiceSheet: View {
    /// Downloads and runs the on-device voice.
    let models: DownloadedModels
    /// Play a short sample with the current settings.
    let onSample: () -> Void

    @Environment(\.dismiss) private var dismiss
    @AppStorage(WalkieVoicePrefs.voiceId) private var voiceId = ""
    @AppStorage(WalkieVoicePrefs.useAgentVoices) private var useAgentVoices = true
    @AppStorage(WalkieVoicePrefs.duplexEnabled) private var duplexEnabled = true
    @AppStorage(LocalVoice.enabledKey) private var localVoiceOn = true
    @AppStorage(LocalVoice.speakerKey) private var localSpeaker = LocalVoice.Speaker.ukMale.rawValue
    @State private var keyDraft = ""
    @State private var hasKey = WalkieVoiceKey.read() != nil
    @State private var voices: [ElevenLabs.Voice] = []
    @State private var problem: String?
    @State private var checking = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VoiceStylePicker()
                } header: {
                    Text("Look")
                } footer: {
                    Text("How full-screen voice mode looks. Every style turns teal while listening, yellow while thinking and orange while talking.")
                }
                Section {
                    Toggle("Full-duplex voice (Gemini Live)", isOn: $duplexEnabled)
                } header: {
                    Text("Remote Atomic Live Voice")
                } footer: {
                    Text("Uses real-time two-way WebRTC audio with instant barge-in when talking to a remote Atomic configured with Gemini Live. Falls back to ElevenLabs / on-device speech when unavailable.")
                }

                Section {
                    if hasKey {
                        LabeledContent("ElevenLabs key", value: String(localized: "Saved on this phone"))
                        Button("Remove key", role: .destructive) {
                            WalkieVoiceKey.remove()
                            hasKey = false
                            voices = []
                        }
                    } else {
                        SecureField("ElevenLabs API key", text: $keyDraft)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Button("Paste from clipboard", systemImage: "doc.on.clipboard") {
                            keyDraft = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        }
                        Button {
                            Task { await saveKey() }
                        } label: {
                            HStack {
                                Text("Check and save")
                                if checking { Spacer(); ProgressView() }
                            }
                        }
                        .disabled(keyDraft.trimmingCharacters(in: .whitespaces).isEmpty || checking)
                    }
                } header: {
                    Text("ElevenLabs")
                } footer: {
                    Text("Replies are spoken by ElevenLabs straight from this phone. The key stays in this phone's Keychain. Get one at elevenlabs.io → Developers → API keys.")
                }

                if let problem {
                    Section {
                        Label(problem, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(Color.orange)
                    }
                }

                if let voice = models.voiceModel {
                    onDeviceSection(voice)
                }

                if hasKey {
                    Section {
                        Toggle("Each agent speaks in its own voice", isOn: $useAgentVoices)
                        NavigationLink {
                            WalkieVoiceList(voices: voices, selection: $voiceId)
                        } label: {
                            LabeledContent("Voice") { Text(verbatim: selectedVoiceName) }
                        }
                        .accessibilityIdentifier("walkie-voice-list")
                        Button("Play a sample", systemImage: "play.circle", action: onSample)
                    } header: {
                        Text("Who speaks")
                    } footer: {
                        Text("Agents with an ElevenLabs voice picked on your computer use it when this is on. Everyone else uses the voice above.")
                    }
                }
            }
            .navigationTitle("Voice")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
            .task {
                await models.refresh()
                await loadVoices()
            }
        }
    }

    private var selectedVoiceName: String {
        voiceId.isEmpty ? String(localized: "George (default)") : voices.first { $0.id == voiceId }?.name ?? ""
    }

    @ViewBuilder
    private func onDeviceSection(_ voice: DownloadableModel) -> some View {
        Section {
            if models.downloading == voice.id {
                ProgressView(value: Double(models.completedBytes), total: Double(max(1, models.totalBytes)))
                Text("\(ByteCountFormatter.string(fromByteCount: models.completedBytes, countStyle: .file)) of \(ByteCountFormatter.string(fromByteCount: models.totalBytes, countStyle: .file)) received")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Button("Cancel") { models.cancelDownload() }
            } else if models.voiceInstalled {
                Toggle("Use the on-device voice", isOn: $localVoiceOn)
                Picker("On-device voice", selection: $localSpeaker) {
                    Text("US female").tag(LocalVoice.Speaker.usFemale.rawValue)
                    Text("US male").tag(LocalVoice.Speaker.usMale.rawValue)
                    Text("UK female").tag(LocalVoice.Speaker.ukFemale.rawValue)
                    Text("UK male").tag(LocalVoice.Speaker.ukMale.rawValue)
                }
                .disabled(!localVoiceOn)
                if !hasKey {
                    Button("Play a sample", systemImage: "play.circle", action: onSample)
                }
                Button("Remove", role: .destructive) { Task { await models.remove(voice) } }
            } else {
                Button("Download \(ByteCountFormatter.string(fromByteCount: voice.downloadBytes, countStyle: .file))", systemImage: "arrow.down.circle") {
                    models.download(voice)
                }
                .disabled(models.downloading != nil || models.generating)
            }
            if let error = models.error {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(Color.orange)
            }
        } header: {
            Text("On-device voice")
        } footer: {
            Text("Liquid AI's LFM 2.5 Audio reads replies on this phone, with no account and no internet, when ElevenLabs isn't set up or doesn't answer. English only; other languages use the phone's voice.")
        }
    }

    private func saveKey() async {
        let key = keyDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        checking = true
        defer { checking = false }
        do {
            let list = try await ElevenLabs.voices(key: key)
            guard WalkieVoiceKey.save(key) else {
                problem = String(localized: "Couldn't save the key to this phone's Keychain.")
                return
            }
            voices = list
            keyDraft = ""
            problem = nil
            hasKey = true
        } catch {
            problem = error.localizedDescription
        }
    }

    private func loadVoices() async {
        guard let key = WalkieVoiceKey.read() else { return }
        do {
            voices = try await ElevenLabs.voices(key: key)
        } catch {
            problem = error.localizedDescription
        }
    }
}

/// Its own screen: a menu this long jumped back to the start whenever the form behind it refreshed.
private struct WalkieVoiceList: View {
    let voices: [ElevenLabs.Voice]
    @Binding var selection: String
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""

    private var matches: [ElevenLabs.Voice] {
        search.isEmpty ? voices : voices.filter { "\($0.name) \($0.detail ?? "")".localizedStandardContains(search) }
    }

    var body: some View {
        List {
            if search.isEmpty { row(String(localized: "George (default)"), detail: nil, id: "") }
            ForEach(matches) { row($0.name, detail: $0.detail, id: $0.id) }
        }
        .searchable(text: $search, prompt: "Search voices")
        .overlay { if !search.isEmpty && matches.isEmpty { ContentUnavailableView.search(text: search) } }
        .navigationTitle("Voice")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ name: String, detail: String?, id: String) -> some View {
        Button {
            selection = id
            dismiss()
        } label: {
            HStack {
                VStack(alignment: .leading) {
                    Text(verbatim: name)
                    if let detail { Text(verbatim: detail).font(.footnote).foregroundStyle(.secondary) }
                }
                Spacer()
                if selection == id { Image(systemName: "checkmark").foregroundStyle(.tint) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selection == id ? .isSelected : [])
    }
}
