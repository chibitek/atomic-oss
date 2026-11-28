// Settings > Send Feedback: a bug or an idea for the Chibitek team, posted to
// the same feedback intake the desktop app uses (CompanionCore/Feedback.swift).
import SwiftUI
import UIKit
import CompanionCore

enum FeedbackEnvironment {
    /// The facts a fixer needs. No pairing secret, address or account.
    static func appInfo() -> FeedbackAppInfo {
        let info = Bundle.main.infoDictionary
        return FeedbackAppInfo(
            version: info?["CFBundleShortVersionString"] as? String ?? "unknown",
            build: info?["CFBundleVersion"] as? String ?? "unknown",
            osVersion: UIDevice.current.systemVersion,
            deviceModel: deviceModel(),
            releaseRing: releaseRing(),
            locale: Locale.preferredLanguages.first ?? Locale.current.identifier
        )
    }

    /// TestFlight builds carry a sandbox receipt; the simulator and Xcode
    /// installs are development.
    static func releaseRing() -> String {
        #if targetEnvironment(simulator)
        return "development"
        #else
        if Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt" { return "testflight" }
        return "app-store"
        #endif
    }

    static func deviceModel() -> String {
        var system = utsname()
        uname(&system)
        let model = withUnsafeBytes(of: &system.machine) { raw in
            String(decoding: raw.prefix { $0 != 0 }, as: UTF8.self)
        }
        return model.isEmpty ? UIDevice.current.model : model
    }

    /// A picture of what the person was looking at, taken before the sheet
    /// opens. PNG, or nil when there is no window to draw.
    @MainActor
    static func captureScreen() -> Data? {
        let window = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows)
            .first { $0.isKeyWindow }
        guard let window else { return nil }
        let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
        let image = renderer.image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        return image.pngData()
    }

    /// The diagnostics summary: app facts and connection state only.
    static func diagnostics(info: FeedbackAppInfo, connectionStatus: String) -> String {
        """
        Atomic for iPhone diagnostics
        version=\(info.version)
        build=\(info.build)
        ios=\(info.osVersion)
        device=\(info.deviceModel)
        ring=\(info.releaseRing)
        locale=\(info.locale)
        computerConnection=\(connectionStatus)
        """
    }
}

struct FeedbackView: View {
    @Environment(\.dismiss) private var dismiss
    let screenshot: Data?
    let connectionStatus: String

    @State private var kind: FeedbackKind = .bug
    @State private var text = ""
    @State private var email = ""
    @State private var attachScreenshot = true
    @State private var attachDiagnostics = true
    @State private var sending = false
    @State private var sent = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form {
                if sent {
                    Section {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Thank you, it's sent").font(.headline)
                            Text("Your report reached the Chibitek team. A person reviews every bug before it is fixed.")
                                .foregroundStyle(.secondary)
                        }
                    }
                } else {
                    Section {
                        Picker("What are you sending?", selection: $kind) {
                            Text("Bug").tag(FeedbackKind.bug)
                            Text("Idea").tag(FeedbackKind.idea)
                        }
                        .pickerStyle(.segmented)
                    } footer: {
                        Text("Your report goes straight to the team that builds Atomic.")
                    }

                    Section(kind == .bug ? "What went wrong?" : "What would you like Atomic to do?") {
                        TextField(
                            kind == .bug ? "What did you do, what did you expect, and what happened instead?" : "Describe the idea and how it would help you.",
                            text: $text,
                            axis: .vertical
                        )
                        .lineLimit(5...12)
                        .focused($focused)
                    }

                    Section {
                        TextField("Your email (optional)", text: $email)
                            .keyboardType(.emailAddress)
                            .textContentType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } footer: {
                        Text("So we can follow up with you. Atomic does not send your name or account with the report.")
                    }

                    Section {
                        if let screenshot, let image = UIImage(data: screenshot) {
                            Toggle("Attach a screenshot of this screen", isOn: $attachScreenshot)
                            if attachScreenshot {
                                Image(uiImage: image)
                                    .resizable()
                                    .scaledToFit()
                                    .frame(maxHeight: 160)
                                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                                    .accessibilityLabel(Text("Screenshot that will be attached"))
                            }
                        }
                        Toggle("Attach diagnostics", isOn: $attachDiagnostics)
                    } footer: {
                        Text("Diagnostics are the app version, iOS version, iPhone model and whether your computer is connected. Nothing else from this iPhone is sent.")
                    }

                    if let error {
                        Section {
                            Text(verbatim: error).foregroundStyle(.red)
                        }
                    }
                }
            }
            .navigationTitle("Send Feedback")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if sent {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { dismiss() }
                    }
                } else {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { dismiss() }.disabled(sending)
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(sending ? "Sending…" : "Send") { Task { await send() } }
                            .disabled(sending || text.trimmingCharacters(in: .whitespacesAndNewlines).count < 3)
                    }
                }
            }
            .onAppear { focused = true }
        }
    }

    private func send() async {
        sending = true
        error = nil
        defer { sending = false }
        let info = FeedbackEnvironment.appInfo()
        let report = FeedbackReport(
            kind: kind,
            description: text,
            email: email,
            screenshotPNG: attachScreenshot ? screenshot : nil,
            diagnostics: attachDiagnostics ? FeedbackEnvironment.diagnostics(info: info, connectionStatus: connectionStatus) : nil
        )
        do {
            _ = try await Feedback.submit(report, info: info)
            sent = true
        } catch {
            let message = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
            self.error = String(localized: "Could not send: \(message)")
        }
    }
}
