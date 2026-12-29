// Settings > Pocket Chibi: pair, status, battery, Wi-Fi networks, forget.
import CompanionCore
import SwiftUI

struct PocketChibiSettingsView: View {
    @Bindable var bridge: PocketChibiBridge
    private let devices = PocketChibiDevices.shared
    @State private var name = ""
    @State private var renaming = false
    @State private var hasVoiceKey = WalkieVoiceKey.read() != nil
    @State private var confirmForget = false
    @State private var addingNetwork = false
    @State private var ssid = ""
    @State private var password = ""
    /// Where a slider is while it moves; the device's own value the rest of the time.
    @State private var movingVolume: Double?
    @State private var movingBrightness: Double?
    @State private var movingSpeed: Double?

    var body: some View {
        Form {
            statusSection
            if let problem = bridge.problem {
                Section { Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(Color.orange) }
            }
            updateSection
            if !hasVoiceKey || !StikiAccount.shared.isSignedIn { setupSection }
            if let settings = bridge.settings, bridge.canChangeSettings { deviceSection(settings) }
            if bridge.isPaired {
                if let camera = bridge.camera { Section { NavigationLink("Camera test") { GlassesCameraView(bridge: bridge, camera: camera) } } }
                if !bridge.isGlasses { networkSection }
                Section { Button("Rename") { name = title; renaming = true }.accessibilityIdentifier("pocket-chibi-rename") }
                Section {
                    Button("Forget this device", role: .destructive) { confirmForget = true }
                        .accessibilityIdentifier("pocket-chibi-forget")
                } footer: {
                    if bridge.isGlasses { Text("If the glasses are not connected now, swipe forward on them and tap before you pair them again.") }
                    else { Text("Then remove Pocket Chibi in iOS Settings, Bluetooth too. iOS doesn't let apps do that part. Forgetting it while it isn't connected leaves its side paired: hold its button for 8 seconds, then pair it again within two minutes.") }
                }
            }
            Section {} footer: {
                if bridge.isGlasses { Text("Tap the glasses to start a live conversation, and tap again to end it. The microphone is on only while the lens shows it. Your voice goes from the glasses to this iPhone, then to ElevenLabs to become text, and the answer comes back the same way. Atomic does not save the recordings. The conversation is kept on this iPhone, together with Pocket Chibi's. Questions and changes follow the same rules as on Pocket Chibi.") }
                else { Text("Press the lower button to turn talking on or off. Tap the screen to ask one question, or press the lower button twice for a live conversation that you can interrupt. The microphone is on only while the screen says it is listening. Your voice goes from Pocket Chibi to this iPhone, then to ElevenLabs to become text, and the answer comes back the same way. Atomic does not save the recordings. The conversation is kept on this iPhone: open Pocket Chibi in your chats list. Questions can look things up in Nexus and Mochii without asking you. When you ask, Chibi also closes, creates and edits Mochii tasks, adds comments to them, and passes your instructions to Chibi on your paired computers, and that computer's own approvals still apply. Anything else that changes or sends something needs Atomic open.") }
            }
        }
        .navigationTitle(bridge.isPaired ? Text(verbatim: title) : Text("Add a device"))
        .alert("Rename", isPresented: $renaming) {
            TextField("Name", text: $name)
            Button("Save") { devices.rename(bridge, to: name) }
            Button("Cancel", role: .cancel) {}
        }
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { hasVoiceKey = WalkieVoiceKey.read() != nil }
        .onDisappear { bridge.cancelPairing() }
        .confirmationDialog("Forget this device?", isPresented: $confirmForget, titleVisibility: .visible) {
            Button("Forget this device", role: .destructive) { bridge.forget() }
        } message: {
            if !bridge.isGlasses { Text("This also erases the Wi-Fi networks saved on it, if it is connected now.") }
        }
        .sheet(isPresented: $addingNetwork, onDismiss: { password = "" }) { networkSheet }
    }

    private var statusText: LocalizedStringKey { bridge.connection.label }
    private var title: String { devices.title(bridge) }

    private var statusSection: some View {
        Section {
            LabeledContent("Status") { Text(statusText) }
            if let battery = bridge.battery, bridge.connection == .bluetooth || bridge.connection == .wifi {
                if !bridge.firmware.isEmpty { LabeledContent("Version") { Text(verbatim: bridge.firmware) } }
                LabeledContent("Battery") {
                    Label("\(battery)%", systemImage: bridge.charging ? "battery.100percent.bolt" : "battery.100percent")
                }
            }
            if bridge.answeredOnDevice {
                Label("Chibitek chat isn't available, so this iPhone gave the last answer itself.", systemImage: "iphone")
            }
            if bridge.updateNeeded {
                Label("Pocket Chibi and Atomic need matching versions. Update both, then try again.", systemImage: "arrow.down.circle")
            }
            switch bridge.connection {
            case .notPaired: Button(bridge.isGlasses ? "Pair glasses" : "Pair Pocket Chibi") { bridge.pair() }.accessibilityIdentifier("pocket-chibi-pair")
            case let .compareCode(code):
                Text(verbatim: code).font(.system(.largeTitle, design: .monospaced).bold()).frame(maxWidth: .infinity)
                    .accessibilityLabel(Text(verbatim: code.map(String.init).joined(separator: " ")))
                Button("Match") { bridge.codesMatch() }.accessibilityIdentifier("glasses-match")
                Button("Different", role: .destructive) { bridge.codesDiffer() }
            case .searching, .enterCode, .confirming: Button("Cancel", role: .cancel) { bridge.cancelPairing() }
            case .waiting: Button("Try to connect") { bridge.reconnect() }
            case .bluetooth, .wifi: EmptyView()
            }
        } footer: {
            if !bridge.isPaired {
                if bridge.isGlasses { Text("Open Chibi on the glasses until they say Ready to pair, and close Hi Rokid. The same six digits must show on the lens and here. Tap Match, then tap the glasses.") }
                else { Text("Keep Pocket Chibi close. Continue only when iPhone asks for the six digits on its screen.") }
            }
        }
    }

    @ViewBuilder private var updateSection: some View {
        if bridge.updateStep != nil || bridge.availableUpdate != nil {
            Section { PocketChibiUpdateRows(bridge: bridge) } header: {
                Text("Software update")
            } footer: {
                Text("Keep Pocket Chibi near this iPhone. You can't talk to it during the update. If the new version doesn't work, it goes back to this one by itself.")
            }
        }
    }

    private var setupSection: some View {
        Section("Before it can answer") {
            if !StikiAccount.shared.isSignedIn { Label("Sign in with Chibitek at the top of Settings.", systemImage: "person.crop.circle") }
            if !hasVoiceKey { Label("Add an ElevenLabs key in Settings, Voice mode.", systemImage: "key") }
        }
    }

    @ViewBuilder private func deviceSection(_ settings: PocketChibiSettings) -> some View {
        Section {
            Picker("Chibi's voice", selection: Binding(get: { settings.voiceID }, set: { id in
                change { $0.voiceID = id; $0.voiceName = bridge.voices.first { $0.id == id }?.name ?? "" }
            })) {
                Text("Same as Atomic").tag("")
                ForEach(bridge.voices, id: \.id) { Text(verbatim: $0.name).tag($0.id) }
                if !settings.voiceID.isEmpty, !bridge.voices.contains(where: { $0.id == settings.voiceID }) {
                    Text(verbatim: settings.voiceName).tag(settings.voiceID)
                }
            }
            slider("Speaking speed", value: settings.speed, in: PocketChibiSettings.speedRange, step: 5, moving: $movingSpeed) { speed in change { $0.speed = speed } }
            Picker("Answer length", selection: binding(settings.length, \.length)) {
                Text("Short").tag(PocketChibiAnswerLength.short)
                Text("Medium").tag(PocketChibiAnswerLength.medium)
                Text("Long").tag(PocketChibiAnswerLength.long)
            }
            Picker("Language", selection: binding(settings.language, \.language)) {
                Text("Same as iPhone").tag("")
                ForEach(PocketChibiSettingsTool.languages, id: \.self) { code in
                    Text(verbatim: Locale(identifier: code).localizedString(forLanguageCode: code)?.localizedCapitalized ?? code).tag(code)
                }
            }
            Picker("Answers", selection: binding(settings.voice, \.voice)) {
                Text("Voice and text").tag(true)
                Text("Text only").tag(false)
            }
        } header: {
            Text("Chibi")
        } footer: {
            if bridge.isGlasses { Text("You can also ask Chibi, for example \u{201C}turn it down\u{201D}.") }
            else { Text("You can also ask Chibi, for example \u{201C}turn it down\u{201D}, or swipe down from the top of Pocket Chibi\u{2019}s screen.") }
        }
        Section {
            Picker("Microphone sensitivity", selection: binding(settings.microphone, \.microphone)) {
                Text("Low").tag(PocketChibiSensitivity.low)
                Text("Medium").tag(PocketChibiSensitivity.medium)
                Text("High").tag(PocketChibiSensitivity.high)
            }
            Picker("Wait when you pause", selection: binding(settings.pauseMilliseconds, \.pauseMilliseconds)) {
                ForEach(Set([800, 1200, 2000, 3000, settings.pauseMilliseconds]).sorted(), id: \.self) { pause in
                    Text(Duration.milliseconds(pause), format: .units(allowed: [.seconds], width: .abbreviated, fractionalPart: .show(length: pause % 1000 == 0 ? 0 : 1))).tag(pause)
                }
            }
        } header: {
            Text("Listening")
        } footer: {
            Text("Choose Low where it is noisy, so noise is less likely to interrupt Chibi. Choose a longer wait if Chibi answers before you finish.")
        }
        if let wake = settings.wake {
            Section {
                Toggle("Only answer \u{201C}Hey Chibi\u{201D}", isOn: binding(wake, \.wake))
                if wake { Toggle("Any talk interrupts an answer", isOn: $bridge.anyTalkInterrupts) }
                if wake, let ignored = bridge.ignored { LabeledContent("Last ignored", value: ignored) }
            } header: {
                Text("Live conversation")
            } footer: {
                Text("Chibi ignores other talk, but for 12 seconds after an answer you can go on without saying \u{201C}Hey Chibi\u{201D}. Say \u{201C}Stop\u{201D} or \u{201C}Hey Chibi\u{201D} to interrupt an answer. After \u{201C}Stop\u{201D} or \u{201C}Be quiet\u{201D}, Chibi stays quiet until you say \u{201C}Hey Chibi\u{201D}. If any talk can interrupt, other people nearby can too. What Pocket Chibi hears in a live conversation still goes to ElevenLabs to be turned into text.")
            }
        }
        Section("Sound and screen") {
            slider("Volume", value: settings.volume, in: PocketChibiSettings.volumeRange, moving: $movingVolume) { volume in change { $0.volume = volume; $0.muted = false } }
            Toggle("Mute", isOn: binding(settings.muted, \.muted))
            Toggle("Listening sounds", isOn: binding(settings.sounds, \.sounds))
            slider("Brightness", value: settings.brightness, in: PocketChibiSettings.brightnessRange, moving: $movingBrightness) { level in change { $0.brightness = level } }
            Picker("Screen turns off after", selection: binding(settings.sleepSeconds, \.sleepSeconds)) {
                ForEach(Set([30, 60, 120, 300, 600, settings.sleepSeconds]).sorted(), id: \.self) { seconds in
                    Text(Duration.seconds(seconds), format: .units(allowed: [.minutes, .seconds], width: .abbreviated)).tag(seconds)
                }
            }
            Picker("Text size", selection: binding(settings.textSize, \.textSize)) {
                Text("Small").tag(PocketChibiTextSize.small)
                Text("Medium").tag(PocketChibiTextSize.medium)
                Text("Large").tag(PocketChibiTextSize.large)
            }
        }
        Section {
            Toggle("Quiet hours", isOn: binding(settings.quiet, \.quiet))
            if settings.quiet {
                DatePicker("From", selection: time(settings.quietFrom, \.quietFrom), displayedComponents: .hourAndMinute)
                DatePicker("To", selection: time(settings.quietTo, \.quietTo), displayedComponents: .hourAndMinute)
            }
        } footer: {
            Text("No sound and a dim screen. Answers still show as text.")
        }
    }

    private func change(_ edit: (inout PocketChibiSettingsChange) -> Void) {
        var change = PocketChibiSettingsChange()
        edit(&change)
        bridge.change(change)
    }

    /// Shows what the device reported and sends what the person picks.
    private func binding<Value>(_ value: Value, _ field: WritableKeyPath<PocketChibiSettingsChange, Value?>) -> Binding<Value> {
        Binding(get: { value }, set: { new in change { $0[keyPath: field] = new } })
    }

    private func time(_ minute: Int, _ field: WritableKeyPath<PocketChibiSettingsChange, Int?>) -> Binding<Date> {
        Binding(get: { Calendar.current.date(bySettingHour: minute / 60, minute: minute % 60, second: 0, of: .now) ?? .now },
                set: { date in change { $0[keyPath: field] = PocketChibiTime.minute(of: date) } })
    }

    private func slider(_ title: LocalizedStringKey, value: Int, in range: ClosedRange<Double>, step: Double = 1, moving: Binding<Double?>, save: @escaping (Int) -> Void) -> some View {
        let shown = moving.wrappedValue ?? Double(value)
        return VStack(alignment: .leading) {
            LabeledContent(title) { Text(shown / 100, format: .percent.precision(.fractionLength(0))) }
            Slider(value: Binding(get: { shown }, set: { moving.wrappedValue = $0 }), in: range, step: step) { Text(title) } onEditingChanged: { editing in
                guard !editing, let final = moving.wrappedValue else { return }
                save(Int(final))
                moving.wrappedValue = nil
            }
        }
    }

    private var networkSection: some View {
        Section {
            if bridge.canManageNetworks {
                ForEach(bridge.savedNetworks ?? [], id: \.self) { name in
                    Text(verbatim: name).swipeActions { Button("Remove", role: .destructive) { bridge.removeNetwork(name) } }
                }
                if let error = bridge.networkError {
                    Label { Text(verbatim: error) } icon: { Image(systemName: "exclamationmark.triangle.fill") }.foregroundStyle(Color.orange)
                }
                Button("Add a network", systemImage: "wifi") {
                    ssid = ""; password = ""
                    addingNetwork = true
                    bridge.scanNetworks()
                }
            } else {
                Text("Connect by Bluetooth to change networks.").foregroundStyle(.secondary)
            }
        } header: {
            Text("Wi-Fi")
        } footer: {
            Text("Used only when Bluetooth is out of reach, with this iPhone on the same network. It works only while Atomic is open on screen. With the iPhone locked, Pocket Chibi needs Bluetooth.")
        }
    }

    /// Limits of Wi-Fi itself: a 32-byte name and a password of up to 63 characters.
    private var networkIsValid: Bool {
        !ssid.isEmpty && ssid.utf8.count <= 32 && (password.isEmpty || (8...63).contains(password.utf8.count))
    }

    private var networkSheet: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Network name", text: $ssid).textInputAutocapitalization(.never).autocorrectionDisabled()
                    SecureField("Password", text: $password).textInputAutocapitalization(.never).autocorrectionDisabled()
                } footer: {
                    Text("Leave the password empty for an open network. It is sent to Pocket Chibi once and not kept on this iPhone. Someone holding Pocket Chibi could read it over USB.")
                }
                Section {
                    ForEach(bridge.networks) { network in
                        Button { ssid = network.ssid } label: {
                            LabeledContent {
                                if network.secure { Image(systemName: "lock.fill").accessibilityLabel("Needs a password") }
                            } label: { Text(verbatim: network.ssid) }
                        }
                    }
                    if bridge.isScanning { ProgressView() } else { Button("Search again") { bridge.scanNetworks() } }
                } header: { Text("Nearby") }
            }
            .navigationTitle("Add a network")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { addingNetwork = false } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        bridge.addNetwork(ssid, password: password)
                        password = ""
                        addingNetwork = false
                    }
                    .disabled(!networkIsValid || !bridge.canManageNetworks)
                }
            }
        }
    }
}

extension PocketChibiBridge.Connection {
    var label: LocalizedStringKey {
        switch self {
        case .notPaired: "Not paired"
        case .searching: "Looking for your device"
        case .enterCode: "Type the code it shows"
        case .compareCode: "Compare the digits"
        case .confirming: "Now tap the glasses"
        case .waiting: "Not connected"
        case .bluetooth: "Connected by Bluetooth"
        case .wifi: "Connected by Wi-Fi"
        }
    }
}

/// The offered update and how it goes, for a section of its own.
struct PocketChibiUpdateRows: View {
    let bridge: PocketChibiBridge

    var body: some View {
        switch bridge.updateStep {
        case let .sending(progress):
            ProgressView(value: progress) { Text("Sending the update") } currentValueLabel: { Text(progress, format: .percent.precision(.fractionLength(0))) }
            Button("Cancel", role: .cancel) { bridge.cancelUpdate() }
        case .restarting: LabeledContent("Pocket Chibi is restarting") { ProgressView() }
        case .installed: Label("Pocket Chibi is up to date", systemImage: "checkmark.circle.fill").foregroundStyle(Color.green)
        case let .failed(reason): Label { Text(verbatim: reason) } icon: { Image(systemName: "exclamationmark.triangle.fill") }.foregroundStyle(Color.orange)
        case nil: EmptyView()
        }
        if let version = bridge.availableUpdate {
            Button("Install version \(version)", systemImage: "arrow.down.circle") { bridge.installUpdate() }
                .accessibilityIdentifier("pocket-chibi-update")
        }
    }
}

/// The Chibi devices' own place near the top of Settings.
struct PocketChibiSection: View {
    private let devices = PocketChibiDevices.shared

    var body: some View {
        Section {
            ForEach(devices.paired) { bridge in
                NavigationLink { PocketChibiSettingsView(bridge: bridge) } label: {
                    LabeledContent {
                        if let battery = bridge.battery, bridge.connection == .bluetooth || bridge.connection == .wifi {
                            Label("\(battery)%", systemImage: bridge.charging ? "battery.100percent.bolt" : "battery.100percent")
                        }
                    } label: {
                        Text(verbatim: devices.title(bridge))
                        Text(bridge.connection.label)
                    }
                }
                .accessibilityIdentifier("pocket-chibi-link")
                PocketChibiUpdateRows(bridge: bridge)
            }
            NavigationLink("Add a device") {
                List {
                    NavigationLink("Pocket Chibi") { PocketChibiAddView(glasses: false) }.accessibilityIdentifier("pocket-chibi-add-device")
                    NavigationLink("Glasses") { PocketChibiAddView(glasses: true) }.accessibilityIdentifier("pocket-chibi-add-glasses")
                }
                .navigationTitle("Add a device")
            }
            .accessibilityIdentifier("pocket-chibi-add")
        } header: { Text("Pocket Chibi") }
    }
}

/// Keeps one bridge while the page is open, so it can go on to show the device it paired.
private struct PocketChibiAddView: View {
    let glasses: Bool
    @State private var bridge: PocketChibiBridge?

    var body: some View {
        Group { if let bridge { PocketChibiSettingsView(bridge: bridge) } else { Color.clear } }
            .onAppear { if bridge == nil { bridge = PocketChibiDevices.shared.forPairing(glasses: glasses) } }
    }
}
