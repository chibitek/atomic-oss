import CompanionCore
import SwiftUI

struct CollaborationSettingsView: View {
    @Environment(Session.self) private var session
    @State private var config: ConfigStatus?
    @State private var loaded = false

    var body: some View {
        Form {
            Section {
                if let config {
                    Label(config.features?.allBotCollaboration == true ? "All bots may collaborate" : "Only through Chibi", systemImage: "person.3")
                } else {
                    Text(loaded ? "Connect to your computer to see its collaboration setting." : "Loading…")
                }
            } footer: {
                Text("Chibi is always your primary bot and orchestrator. Change Allow all bots to collaborate in Settings on your computer. Existing team and privacy boundaries still apply.")
            }
        }
        .navigationTitle("Bot collaboration")
        .task { config = await session.configStatus(); loaded = true }
    }
}
