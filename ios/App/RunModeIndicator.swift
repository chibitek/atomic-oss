import SwiftUI

struct RunModeIndicator: View {
    let mode: String
    var goal: String? = nil
    var status = "Active"
    /// Replaces the goal text in the popover, for states that have no goal
    /// (for example GOD mode being unavailable on this iPhone).
    var detailOverride: String? = nil
    @State private var showingGoal = false

    private var tint: Color {
        if status == "Active" { return .accentColor }
        return detailOverride == nil ? .orange : .secondary
    }

    private var detail: String {
        if let detailOverride { return detailOverride }
        guard let goal, !goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return "No goal has been set for this conversation."
        }
        return goal
    }

    var body: some View {
        Button { showingGoal = true } label: {
            VStack(alignment: .leading, spacing: 3) {
                Label("\(mode): \(status)", systemImage: mode == "GOD MODE" ? "bolt.fill" : "target")
                    .font(.footnote.weight(.semibold))
                if let goal { Text(goal).font(.caption).lineLimit(1) }
            }
            .padding(8)
            .foregroundStyle(tint)
            .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityHint(detailOverride == nil ? "Show the full goal" : "Show why")
        .help(detail)
        .onHover { showingGoal = $0 }
        .popover(isPresented: $showingGoal) {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    Text("\(mode): \(status)").font(.headline)
                    Text(detail).textSelection(.enabled)
                }.padding()
            }
            .frame(idealWidth: 320, idealHeight: 180)
            .presentationCompactAdaptation(.popover)
        }
    }
}
