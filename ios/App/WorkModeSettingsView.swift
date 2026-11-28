import SwiftUI
import CompanionCore

struct WorkModeSettingsView: View {
    @Environment(Session.self) private var session
    @State private var settings: WorkModeSettings?
    @State private var busy = false
    @State private var error: String?
    var body: some View {
        Form {
            Section {
                ForEach(BotWorkModeOption.all) { option in
                    Toggle(option.label, isOn: Binding(get: { settings?.allowed.contains(option.id) == true }, set: { enabled in
                        Task {
                            busy = true
                            defer { busy = false }
                            var allowed = settings?.allowed ?? ["ask"]
                            if enabled { allowed.append(option.id) } else { allowed.removeAll { $0 == option.id } }
                            do { settings = try await session.workModeSettings(allowed: allowed); error = nil }
                            catch { self.error = error.localizedDescription }
                        }
                    })).disabled(option.id == "ask" || settings == nil || busy)
                }
            } footer: {
                Text("These modes are available to paired devices on this computer. Each bot's model picker selects its active mode. Disabling a mode stops affected bots and returns them to Ask. Existing plans stay restricted until approved, even if Plan is disabled here. Plan requires a supported engine.")
            }
            if let error { Text(error).foregroundStyle(.secondary) }
        }
        .navigationTitle("Available modes")
        .task {
            do { settings = try await session.workModeSettings() }
            catch { self.error = "Connect to an updated desktop as an Administrator to manage modes." }
        }
    }
}
