import SwiftUI

struct ComposerAction: Identifiable {
    let id: String
    let systemImage: String
    let title: LocalizedStringKey
    let subtitle: LocalizedStringKey
    var destructive = false
    var disabled = false
    let run: () -> Void
}

/// Native detents let an upward scroll expand before scrolling the actions.
struct ComposerActionsSheet: View {
    let actions: [ComposerAction]
    let select: (ComposerAction) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var height: PresentationDetent = .fraction(0.5)

    private var groups: [[ComposerAction]] {
        [actions.filter { $0.id == "stop" },
         actions.filter { $0.id == "files" || $0.id == "youtube-captions" },
         actions.filter { $0.id.hasPrefix("ai-") },
         actions.filter { ["repos", "task", "tasks", "settings", "computer"].contains($0.id) },
         actions.filter { $0.id.hasPrefix("share") }].filter { !$0.isEmpty }
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button { dismiss() } label: {
                    Image(systemName: "xmark")
                        .font(.body.weight(.medium))
                        .frame(width: 44, height: 44)
                        .background(.thinMaterial, in: Circle())
                }
                .accessibilityLabel("Close actions")
                Spacer()
                Text("Add to conversation").font(.headline)
                Spacer()
                if let photos = actions.first(where: { $0.id == "photos" }) {
                    Button("Photos") { select(photos) }
                        .disabled(photos.disabled)
                        .frame(minHeight: 44)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 24)
            .padding(.bottom, 12)

            ScrollView {
                VStack(spacing: 20) {
                    if let photos = actions.first(where: { $0.id == "photos" }) {
                        actionRow(photos)
                            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 24))
                    }
                    ForEach(groups.indices, id: \.self) { index in
                        VStack(spacing: 0) {
                            ForEach(groups[index]) { action in
                                if action.id != groups[index].first?.id {
                                    Divider().padding(.leading, 56)
                                }
                                actionRow(action)
                            }
                        }
                        .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 24))
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 24)
            }
            .accessibilityIdentifier("composer-actions-scroll")
        }
        .foregroundStyle(.primary)
        .background(Color(uiColor: .systemGroupedBackground))
        .presentationDetents([.fraction(0.5), .large], selection: $height)
        .presentationCompactAdaptation(.sheet)
        .presentationDragIndicator(.visible)
        .presentationContentInteraction(.resizes)
        .presentationCornerRadius(32)
    }

    private func actionRow(_ action: ComposerAction) -> some View {
        Button { select(action) } label: {
            HStack(spacing: 16) {
                Image(systemName: action.systemImage)
                    .font(.title3)
                    .frame(width: 24)
                VStack(alignment: .leading, spacing: 4) {
                    Text(action.title).font(.body)
                    Text(action.subtitle).font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .foregroundStyle(action.destructive ? Color.red : Color.primary)
            .padding(16)
            .frame(minHeight: 64)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(action.disabled)
        .opacity(action.disabled ? 0.45 : 1)
        .accessibilityIdentifier("composer-action-\(action.id)")
    }
}
