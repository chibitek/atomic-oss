import SwiftUI
import CompanionCore

/// Lives above both the phone and connected-computer workspaces. No connection
/// or API is needed: these are the notes shipped with the installed binary.
struct WhatsNewPresentation: ViewModifier {
    @State private var release: InstalledRelease?
    @State private var checked = false

    func body(content: Content) -> some View {
        content
            .sheet(item: $release) { release in
                WhatsNewSheet(release: release)
                    .onAppear {
                        // Record only after presentation, not when requesting a sheet.
                        UserDefaults.standard.set(release.id, forKey: WhatsNewPolicy.seenKey)
                    }
            }
            .task {
                guard !checked else { return }
                checked = true
                let defaults = UserDefaults.standard
                guard let installed = InstalledRelease.load() else { return }
                if WhatsNewPolicy.shouldPresent(
                    current: installed.id,
                    lastSeen: defaults.string(forKey: WhatsNewPolicy.seenKey),
                    hasUsedApp: defaults.bool(forKey: "companion.onboarding.welcomeSeen")
                ) {
                    release = installed
                } else {
                    // First installs get setup, not an update announcement. Baseline
                    // this build so finishing setup does not trigger the sheet.
                    defaults.set(installed.id, forKey: WhatsNewPolicy.seenKey)
                }
            }
    }
}

private struct InstalledRelease: Identifiable {
    let id: String
    let notes: AppReleaseNotes

    static func load() -> Self? {
        let bundle = Bundle.main
        guard let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
              let build = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
              let url = bundle.url(forResource: "AtomicReleaseNotes", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let notes = try? JSONDecoder().decode(AppReleaseNotes.self, from: data),
              !notes.isEmpty else { return nil }
        return Self(id: WhatsNewPolicy.installedVersion(version: version, build: build), notes: notes)
    }
}

private struct WhatsNewSheet: View {
    @Environment(\.dismiss) private var dismiss
    let release: InstalledRelease

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text("Version \(release.id)")
                        .font(.headline)
                        .accessibilityIdentifier("whats-new-version")
                    Text("Included with Atomic \(release.notes.version)")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                notesSection("Added", items: release.notes.added)
                notesSection("Improved", items: release.notes.improved)
                notesSection("Changed", items: release.notes.changed)
                notesSection("Fixed", items: release.notes.fixed)
            }
            .navigationTitle("What's New")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityIdentifier("whats-new-done")
                }
            }
        }
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder
    private func notesSection(_ title: LocalizedStringKey, items: [String]?) -> some View {
        if let items, !items.isEmpty {
            Section(title) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    Text(item).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}
