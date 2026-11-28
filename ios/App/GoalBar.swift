import CompanionCore
import SwiftUI

/// Pinned above the composer while the thread has an open /goal run. Its
/// buttons send the same /goal commands a person could type.
struct GoalBar: View {
    let run: GoalRun
    let send: (String) -> Void

    @State private var expanded = false
    @State private var confirmingStop = false

    private var working: Bool { run.status == .working }
    private var tint: Color { working ? .accentColor : .orange }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "target")
                    .foregroundStyle(tint)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 6) {
                        Text(run.status.label).font(.footnote.weight(.semibold))
                        TimelineView(.periodic(from: .now, by: 1)) { context in
                            Text(GoalRun.elapsed(context.date.timeIntervalSince1970 - run.startedAt / 1000))
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                    }
                    Text(run.goal)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Button { confirmingStop = true } label: {
                    Image(systemName: "trash")
                }
                .accessibilityLabel("Stop goal")
                Button { send(working ? "/goal pause" : "/goal resume") } label: {
                    Image(systemName: working ? "pause.fill" : "play.fill")
                }
                .accessibilityLabel(working ? "Pause goal" : "Resume goal")
                Button { withAnimation(.snappy) { expanded.toggle() } } label: {
                    Image(systemName: expanded ? "chevron.down" : "chevron.up")
                }
                .accessibilityLabel(expanded ? "Hide goal details" : "Show goal details")
            }
            .buttonStyle(.borderless)
            .imageScale(.medium)

            if expanded {
                Divider()
                Text(run.goal).font(.footnote)
                if let detail = run.detail, !detail.isEmpty {
                    Text(detail).font(.caption).foregroundStyle(.secondary)
                }
                Text("Turn \(min(run.turnCount + (working ? 1 : 0), run.maxTurns)) of \(run.maxTurns)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(tint.opacity(0.35)))
        .padding(.horizontal, 10)
        .padding(.bottom, 6)
        .frame(maxWidth: CompanionLayout.chatWidth)
        .confirmationDialog("Stop this goal?", isPresented: $confirmingStop, titleVisibility: .visible) {
            Button("Stop goal", role: .destructive) { send("/goal stop") }
        } message: {
            Text("You can start a new one with /goal.")
        }
    }
}

/// The goal receipt in the transcript: one quiet line, since the bar above
/// the composer carries the live state and the controls.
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
