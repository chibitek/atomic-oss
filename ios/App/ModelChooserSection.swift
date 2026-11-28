import CompanionCore
import SwiftUI

/// Any provider and model the computer's accounts and API keys offer, pinned
/// to this thread. Bot settings and the chat header's "Choose a model" sheet
/// both show it; the class menu only reaches the four graded picks.
struct ModelChooserSection: View {
    let bot: Bot

    @Environment(Session.self) private var session
    @State private var instances: [Instance] = []
    @State private var modelsLoaded = false
    @State private var selectedInstanceID: String
    @State private var selectedModelID: String
    @State private var selectedEffort: String?
    @State private var savedModel: ModelSelection
    @State private var busy = false

    init(bot: Bot) {
        self.bot = bot
        _selectedInstanceID = State(initialValue: bot.currentTaskModelSelection.instanceId)
        _selectedModelID = State(initialValue: bot.currentTaskModelSelection.model)
        _selectedEffort = State(initialValue: bot.currentTaskModelSelection.effort)
        _savedModel = State(initialValue: bot.currentTaskModelSelection)
    }

    private var current: Bot { session.state.bot(bot.id)?.projected(forThread: bot.threadId) ?? bot }
    private var selectedInstance: Instance? {
        instances.first { $0.instanceId == selectedInstanceID }
    }
    private var availableInstances: [Instance] { instances.filter(\.snapshot.isAvailable) }
    private var instanceChoices: [Instance] {
        guard let currentInstance = instances.first(where: { $0.instanceId == savedModel.instanceId }),
              !currentInstance.snapshot.isAvailable
        else { return availableInstances }
        return [currentInstance] + availableInstances
    }
    private var selectedModelChoices: [ModelChoice] {
        guard let instance = selectedInstance else {
            return selectedModelID.isEmpty ? [] : [ModelChoice(id: selectedModelID, label: selectedModelID)]
        }
        var seen = Set<String>()
        var choices: [ModelChoice] = []
        let defaultOption = instance.models.options.first { $0.id == instance.models.default }
        if !instance.models.default.isEmpty {
            seen.insert(instance.models.default)
            choices.append(ModelChoice(
                id: instance.models.default,
                label: defaultOption?.label ?? instance.models.default
            ))
        }
        for option in instance.models.options where seen.insert(option.id).inserted {
            choices.append(ModelChoice(id: option.id, label: option.label))
        }
        if !selectedModelID.isEmpty, seen.insert(selectedModelID).inserted {
            choices.append(ModelChoice(id: selectedModelID, label: selectedModelID))
        }
        return choices
    }
    private var effortLevels: [String] {
        var seen = Set<String>()
        return (selectedInstance?.capabilities?.effortLevels ?? []).filter {
            !$0.isEmpty && seen.insert($0).inserted
        }
    }
    private var modelDraft: ModelSelection {
        ModelSelection(instanceId: selectedInstanceID, model: selectedModelID, effort: selectedEffort)
    }
    private var canApplyModel: Bool {
        guard modelsLoaded, current.busy != true,
              let selectedInstance, selectedInstance.snapshot.isAvailable
        else { return false }
        let modelIsOffered = selectedModelID == selectedInstance.models.default
            || selectedInstance.models.options.contains { $0.id == selectedModelID }
        let effortIsOffered = selectedEffort.map(effortLevels.contains) ?? true
        return modelIsOffered && effortIsOffered && modelDraft != savedModel
    }

    var body: some View {
        Section {
            if !modelsLoaded {
                HStack {
                    Text("Loading models")
                    Spacer()
                    ProgressView()
                }
            } else if instanceChoices.isEmpty {
                Label("No model providers are available", systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.secondary)
            } else {
                Picker("Provider", selection: $selectedInstanceID) {
                    if !instances.contains(where: { $0.instanceId == selectedInstanceID }) {
                        Text("Current provider (unavailable)")
                            .tag(selectedInstanceID)
                            .disabled(true)
                    }
                    ForEach(instanceChoices) { instance in
                        Text(instanceLabel(instance))
                            .tag(instance.instanceId)
                            .disabled(!instance.snapshot.isAvailable)
                    }
                }
                .onChange(of: selectedInstanceID) { _, instanceID in
                    selectDefaults(for: instanceID)
                }

                Picker("Model", selection: $selectedModelID) {
                    ForEach(selectedModelChoices) { option in
                        Text(option.label).tag(option.id)
                    }
                }
                .disabled(selectedInstance?.snapshot.isAvailable != true)

                if !effortLevels.isEmpty {
                    Picker("Reasoning effort", selection: $selectedEffort) {
                        Text("Default").tag(String?.none)
                        ForEach(effortLevels, id: \.self) { level in
                            Text(effortLabel(level)).tag(Optional(level))
                        }
                    }
                }

                if current.busy == true {
                    Label("Stop this bot before changing its model.", systemImage: "hourglass")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                } else if selectedInstance?.snapshot.isAvailable != true {
                    Label("Choose an available provider to change this bot's model.", systemImage: "info.circle")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }

                Button("Apply model", systemImage: "checkmark") {
                    Task { await saveModel() }
                }
                .disabled(busy || !canApplyModel)
                .accessibilityIdentifier("apply-model")
            }
        } header: {
            Text("Model")
        } footer: {
            Text("Provider accounts and API keys stay on your computer. Default sends no reasoning level and lets the provider decide.")
        }
        // The provider list is admin-only on a server: asking without the
        // scope would only put a 403 on screen for a picker that is not shown.
        .task {
            instances = session.canAdminister ? await session.modelInstances() : []
            modelsLoaded = true
        }
    }

    private func saveModel() async {
        guard canApplyModel else { return }
        busy = true
        defer { busy = false }
        if let updated = await session.updateModel(modelDraft, for: current) {
            let model = updated.projected(forThread: bot.threadId)?.currentTaskModelSelection ?? modelDraft
            selectedInstanceID = model.instanceId
            selectedModelID = model.model
            selectedEffort = model.effort
            savedModel = model
        }
    }

    private func selectDefaults(for instanceID: String) {
        guard let instance = instances.first(where: { $0.instanceId == instanceID }) else { return }
        if instanceID == savedModel.instanceId {
            selectedModelID = savedModel.model
            let supported = instance.capabilities?.effortLevels ?? []
            selectedEffort = savedModel.effort.flatMap { supported.contains($0) ? $0 : nil }
        } else {
            selectedModelID = instance.models.default
            selectedEffort = nil
        }
    }

    private func instanceLabel(_ instance: Instance) -> String {
        let name = instance.listLabel
        return instance.snapshot.isAvailable ? name : "\(name) (Unavailable)"
    }

    private func effortLabel(_ effort: String) -> String {
        switch effort.lowercased() {
        case "xhigh": "X-High"
        default: effort.capitalized
        }
    }
}

private struct ModelChoice: Identifiable {
    let id: String
    let label: String
}
