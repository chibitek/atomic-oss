// Open-source edition: Shared Team Rooms and Channels are removed.
import SwiftUI

struct TeamRoomsView: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Shared Team Rooms and Channels are part of chieOS.")
                .font(.footnote)
                .foregroundStyle(.secondary)
            Link("Learn more", destination: URL(string: "https://chieos.com")!)
                .font(.footnote)
        }
        .padding()
        .navigationTitle("Team Rooms")
    }
}
