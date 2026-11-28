// The one place OpenMausBot may still be named: this app began as a fork of
// that open-source project, and the Apache 2.0 license requires attribution.
import SwiftUI

struct AboutView: View {
    private var version: String {
        let short = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
        return "\(short) (\(build))"
    }

    var body: some View {
        List {
            Section {
                VStack(spacing: 12) {
                    Image(uiImage: UIImage(named: "AppIcon") ?? UIImage())
                        .resizable()
                        .frame(width: 72, height: 72)
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    Text("Atomic")
                        .font(.title2.weight(.semibold))
                    Text("Version \(version)")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
                .listRowBackground(Color.clear)
            }

            Section {
                Text("Atomic is Chibitek's companion app for the Atomic desktop assistant.")
            }

            Section("Open Source Attribution") {
                Text("Atomic is built on OpenMausBot, an open-source companion app, used and modified under the Apache License, Version 2.0.")
                Link("View the Apache License 2.0", destination: URL(string: "https://www.apache.org/licenses/LICENSE-2.0")!)
                Link("OpenMausBot on GitHub", destination: URL(string: "https://github.com/milind-soni/OpenMausBot")!)
            }
        }
        .navigationTitle("About")
        .navigationBarTitleDisplayMode(.inline)
    }
}
