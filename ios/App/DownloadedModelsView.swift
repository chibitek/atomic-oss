import SwiftUI
import CompanionCore

/// The phone's local-model picker, in the style of the reference selector:
/// one checkmark list with Apple Intelligence first, then the downloadable
/// models grouped by size, A to Z, with their maker, source, fit and
/// download state inline.
/// Tapping a row selects it for on-device chat; the trailing control
/// downloads, cancels or removes the weights.
struct DownloadedModelsView: View {
    @Bindable var session: Session
    private var models: DownloadedModels { session.downloadedModels }

    var body: some View {
        List {
            Section {
                Text("Download over the internet once, then chat on this device offline. These models support text chat here; tools and connectors are not enabled. No automatic cloud fallback.")
                Text(memoryNote)
                    .font(.footnote).foregroundStyle(.secondary)
                    .accessibilityIdentifier("local-model-memory-budget")
            }
            Section("Select model") {
                appleRow
            }
            ForEach(DownloadableModel.grouped(), id: \.size) { group in
                Section(group.size.title) {
                    ForEach(group.models) { model in
                        modelRow(model)
                    }
                }
            }
            performanceSection
            if let error = models.error { Text(error).foregroundStyle(.red) }
        }
        .navigationTitle("Local models")
        .task {
            await session.refreshOnDeviceAvailability()
            await models.refresh()
        }
    }

    private var appleRow: some View {
        Button {
            session.localModelID = "apple"
        } label: {
            HStack(spacing: 12) {
                if session.localModelID == "apple" {
                    Image(systemName: "checkmark")
                        .foregroundStyle(Color.accentColor)
                        .font(.body.weight(.semibold))
                        .frame(minWidth: 22)
                } else {
                    Color.clear.frame(width: 22)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text("Apple Intelligence")
                    Text(appleSubtitle)
                        .font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("select-apple-intelligence")
    }

    private var appleSubtitle: String {
        switch session.onDeviceAvailability {
        case .available: "On-device · No download needed"
        case let .unavailable(reason): reason.message
        }
    }

    private func modelRow(_ model: DownloadableModel) -> some View {
        let selected = session.localModelID == model.id
        let installed = models.installed.contains(model.id)
        let downloading = models.downloading == model.id
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 0) {
                Button {
                    session.localModelID = model.id
                } label: {
                    HStack(spacing: 12) {
                        if selected {
                            Image(systemName: "checkmark")
                                .foregroundStyle(Color.accentColor)
                                .font(.body.weight(.semibold))
                                .frame(minWidth: 22)
                        } else {
                            Color.clear.frame(width: 22)
                        }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(model.label)
                            Text(model.description)
                                .font(.subheadline)
                            Text("Made by \(model.maker) · From Hugging Face (\(model.publisher))")
                                .font(.footnote).foregroundStyle(.secondary)
                            Text(subtitle(model))
                                .font(.subheadline).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 8)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("select-model-" + model.id)
                actionControl(model, installed: installed, downloading: downloading)
            }
            if downloading {
                ProgressView(value: Double(models.completedBytes), total: Double(max(1, models.totalBytes)))
                    .accessibilityIdentifier("model-download-progress")
                Text("\(ByteCountFormatter.string(fromByteCount: models.completedBytes, countStyle: .file)) of \(ByteCountFormatter.string(fromByteCount: models.totalBytes, countStyle: .file)) received")
                    .font(.footnote).foregroundStyle(.secondary)
                Text("Keep Atomic open until the download finishes. Files are checked before the model is ready.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .contextMenu {
            Link("Model details and license", destination: URL(string: "https://huggingface.co/\(model.id)/tree/\(model.revision)")!)
        }
    }

    private func subtitle(_ model: DownloadableModel) -> String {
        var parts = [ByteCountFormatter.string(fromByteCount: model.downloadBytes, countStyle: .file)]
        switch fit(model) {
        case .fits: parts.append("Fits this iPhone")
        case .tight: parts.append("Might feel tight")
        case .tooBig: parts.append("Download allowed · might not run here")
        case .unknown: parts.append("Memory could not be checked")
        }
        if DownloadableModel.recommended(budget: models.memoryBudget)?.id == model.id {
            parts.append("Recommended for this iPhone")
        } else if models.installed.contains(model.id) {
            parts.append("Downloaded")
        }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private func actionControl(_ model: DownloadableModel, installed: Bool, downloading: Bool) -> some View {
        if downloading {
            Button("Cancel") { models.cancelDownload() }
                .accessibilityIdentifier("cancel-model-download")
        } else if installed {
            Button("Remove", role: .destructive) { Task { await models.remove(model) } }
                .disabled(models.generating || models.downloading != nil)
        } else {
            // Storage is plentiful, so even a model too big to run here may
            // download; the runner still checks available memory before
            // loading and says so when it cannot.
            Button("Download") { models.download(model) }
                .accessibilityIdentifier("download-model-" + model.id)
                .disabled(models.generating || models.downloading != nil || fit(model) == .unknown)
        }
    }

    private func fit(_ model: DownloadableModel) -> LocalModelMemoryFit {
        .estimate(model: model, budget: models.memoryBudget)
    }

    private var memoryNote: String {
        let budget = models.memoryBudget
        guard budget.processLimitBytes > 0 else {
            return "Atomic could not measure usable memory here, so fit uses this device's total memory. It still checks available memory before each reply."
        }
        let usable = ByteCountFormatter.string(fromByteCount: budget.processLimitBytes, countStyle: .memory)
        let total = ByteCountFormatter.string(fromByteCount: budget.physicalBytes, countStyle: .memory)
        return "Atomic can use about \(usable) of this device's \(total), measured when it opened. Fit and the suggestion use that number. Atomic also checks available memory before each reply."
    }

    private var performanceSection: some View {
        Section {
            Toggle("Keep model ready between messages", isOn: Binding(get: { models.warmBrain }, set: { models.warmBrain = $0 }))
                .accessibilityIdentifier("local-model-warm-brain")
            Picker("Run on", selection: Binding(get: { models.computePreference }, set: { models.computePreference = $0 })) {
                ForEach(LocalComputePreference.allCases, id: \.self) { preference in
                    Text(preference.label).tag(preference)
                }
            }
            .accessibilityIdentifier("local-model-compute")
        } header: {
            Text("Performance")
        } footer: {
            Text(performanceFooter)
        }
    }

    private var performanceFooter: String {
        var lines = ["Keeping the model ready makes follow-up replies faster and reuses the conversation in compressed memory. Atomic lets it go when the app leaves the screen or memory runs low."]
        lines.append("Automatic is meant to use the GPU for short replies and the Neural Engine for long ones.")
        if LocalComputePlanner.neuralEngineAvailable {
            lines.append("Chat replies currently run on the \(models.computeDecision.unit == .gpu ? "GPU" : "Neural Engine").")
        } else {
            lines.append("This build has no Neural Engine path for downloaded models yet, so every reply runs on the GPU.")
        }
        return lines.joined(separator: " ")
    }
}
