import CompanionCore
import SwiftUI

/// Uses the computer's goal receipt, never its approval permission level.
struct GoalControl: View {
    let run: GoalRun?
    let start: () -> Void
    let send: (String) -> Void

    @State private var showingDetails = false
    @State private var confirmingStop = false

    private var working: Bool { run?.status == .working }
    private var tint: Color { run == nil ? .secondary : working ? .accentColor : .orange }
    private var shortLabel: String {
        switch run?.status {
        case .working: "Goal"
        case .paused: "Paused"
        case .needsInput: "Needs input"
        case .blocked: "Blocked"
        case .limitReached: "Limit"
        default: "Goal"
        }
    }

    var body: some View {
        Button {
            if run == nil { start() } else { showingDetails = true }
        } label: {
            if run != nil {
                HStack(spacing: 5) {
                    Image(systemName: "target")
                        .font(.system(size: 13, weight: .semibold))
                    Text(shortLabel)
                        .font(.system(size: 12, weight: .semibold))
                        .lineLimit(1)
                }
                .foregroundStyle(tint)
                .padding(.horizontal, 10)
                .frame(height: 28)
                .background(Capsule().fill(tint.opacity(0.14)))
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
            } else {
                Image(systemName: "target")
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(Color.secondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Goal mode")
        .accessibilityValue(run?.status.label ?? "Off")
        .accessibilityHint(run == nil ? "Set a goal for this conversation" : "Show goal details and controls")
        .accessibilityIdentifier("composer-goal-mode")
        .popover(isPresented: $showingDetails) {
            if let run {
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack(spacing: 8) {
                            Label("Goal mode", systemImage: "target")
                                .font(.headline)
                            Spacer(minLength: 8)
                            Text(run.status.label)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(tint)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Capsule().fill(tint.opacity(0.14)))
                        }
                        Text(run.goal)
                            .font(.body)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(10)
                            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        if let detail = run.detail, !detail.isEmpty {
                            Text(detail)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        Text("Turn \(min(run.turnCount + (working ? 1 : 0), run.maxTurns)) of \(run.maxTurns)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        VStack(spacing: 8) {
                            Button {
                                showingDetails = false
                                send(working ? "/goal pause" : "/goal resume")
                            } label: {
                                Label(working ? "Pause goal" : "Resume goal", systemImage: working ? "pause.fill" : "play.fill")
                                    .frame(maxWidth: .infinity, minHeight: 36)
                            }
                            .buttonStyle(.borderedProminent)
                            Button(role: .destructive) { confirmingStop = true } label: {
                                Label("Stop goal", systemImage: "stop.fill")
                                    .frame(maxWidth: .infinity, minHeight: 36)
                            }
                            .buttonStyle(.bordered)
                            .confirmationDialog("Stop this goal?", isPresented: $confirmingStop, titleVisibility: .visible) {
                                Button("Stop goal", role: .destructive) {
                                    showingDetails = false
                                    send("/goal stop")
                                }
                            } message: { Text("You can start a new one with /goal.") }
                        }
                    }
                    .padding()
                }
                .frame(idealWidth: 300, idealHeight: 320)
                .presentationCompactAdaptation(.popover)
            }
        }
        .onChange(of: run?.runId) { _, _ in showingDetails = false }
    }
}

/// Compact indicator shown only when Full access is active for the session.
struct SessionFullAccessBadge: View {
    let workspaceOverride: Bool
    @State private var showingInfo = false

    var body: some View {
        Button {
            showingInfo = true
        } label: {
            Image(systemName: "bolt.fill")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(Color.orange)
                .frame(width: 26, height: 26)
                .background(Circle().fill(Color.orange.opacity(0.14)))
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Full access enabled for this session")
        .accessibilityHint("Show why this session has full access")
        .accessibilityIdentifier("session-full-access-badge")
        .popover(isPresented: $showingInfo) {
            VStack(alignment: .leading, spacing: 8) {
                Label("Full access", systemImage: "bolt.fill")
                    .font(.headline)
                    .foregroundStyle(Color.orange)
                Text("Actions in this session run without individual approval.")
                    .font(.subheadline)
                Text(workspaceOverride
                     ? "Enabled at the workspace level on your computer."
                     : "Change this bot's mode from the model and mode picker above.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding()
            .frame(idealWidth: 270)
            .fixedSize(horizontal: false, vertical: true)
            .presentationCompactAdaptation(.popover)
        }
    }
}

/// The goal receipt in the transcript: one quiet line, since the composer
/// carries the live goal state and controls.
struct GoalReceiptRow: View {
    let run: GoalRun

    var body: some View {
        Label {
            Text("\(run.status.label): \(run.goal)").lineLimit(2)
        } icon: {
            Image(systemName: "target")
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
