import SwiftUI
import CompanionCore

struct YouTubeTranscriptView: View {
    @Environment(\.dismiss) private var dismiss
    let addToDraft: (String) -> Void
    @State private var link = ""
    @State private var result: YouTubeTranscript.Result?
    @State private var error: String?
    @State private var loading = false
    @State private var request: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("YouTube video or Shorts link", text: $link)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                        .disabled(loading || result != nil)
                    Button(loading ? "Reading captions…" : "Read public captions") { read() }
                        .disabled(loading || link.isEmpty || result != nil)
                } footer: {
                    Text("Reads public captions directly from YouTube without signing in. Audio and video frames are not included.")
                }
                if let error { Section { Text(error).foregroundStyle(.secondary) } }
                if let result {
                    Section("Captions") {
                        Text(result.text).textSelection(.enabled)
                        Button("Add to chat draft") { addToDraft(result.draft); dismiss() }
                    }
                    Section {
                        Text("Review the draft before sending. Your chosen chat model receives the captions only when you send the message.")
                    }
                }
            }
            .navigationTitle("YouTube captions")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { request?.cancel(); dismiss() } } }
            .onDisappear { request?.cancel() }
        }
    }
    private func read() {
        loading = true
        error = nil
        request = Task {
            defer { loading = false }
            do {
                let loaded = try await YouTubeTranscript().fetch(link)
                try Task.checkCancellation()
                result = loaded
            } catch {
                guard !Task.isCancelled else { return }
                self.error = (error as? YouTubeTranscript.Failure)?.errorDescription
                    ?? "Couldn't read captions. Check your connection and try again."
            }
        }
    }
}
