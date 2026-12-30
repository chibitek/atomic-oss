// Open-source edition: chieOS sign-in is removed; shows a single calm inline note.
import SwiftUI

struct StikiSignInView: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Sign in across devices and connect company apps with a chieOS subscription.")
                .font(.footnote)
                .foregroundStyle(.secondary)
            Link("Learn more at chieos", destination: URL(string: "https://chieos.com")!)
                .font(.footnote)
        }
        .padding()
        .navigationTitle("chieOS")
    }
}

struct StikiAccountSection: View {
    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 4) {
                Text("Sign in across devices and connect company apps with a chieOS subscription.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Link("Learn more", destination: URL(string: "https://chieos.com")!)
                    .font(.footnote)
            }
        }
    }
}
