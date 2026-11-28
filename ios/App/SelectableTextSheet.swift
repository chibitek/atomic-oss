// A message, plain, with the system's own selection on it.
//
// The bubble itself cannot offer drag-to-select: long-press there already
// opens the reactions menu, and SwiftUI gives that gesture to whichever of
// the two asks last. So selecting part of a reply happens here instead —
// the same move Telegram and WhatsApp make, and for the same reason.
import SwiftUI
import UIKit

struct SelectableTextSheet: View {
    let text: String
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            // A read-only UITextView, not SwiftUI `Text`: only the text view
            // gives drag-to-select with the system's Copy, Look Up, Translate
            // and Share menu. `.textSelection` on `Text` copies it whole.
            // The raw text, not the rendered markdown: what gets copied
            // should be what the bot actually wrote, backticks and all.
            SystemSelectableTextView(text: text)
                .accessibilityIdentifier("select-text-view")
                .accessibilityHint("Touch and hold to select part of this message")
            .navigationTitle("Select Text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        UIPasteboard.general.string = text
                        Haptics.selection()
                        withAnimation(.snappy) { copied = true }
                    } label: {
                        Label(copied ? "Copied" : "Copy All",
                              systemImage: copied ? "checkmark" : "doc.on.doc")
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                Text("Touch and hold the text to select part of it.")
                    .font(.footnote)
                    .foregroundStyle(Color.secondary)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 10)
                    .background(.bar)
            }
        }
    }
}

/// Read-only, selectable, scrolling text with the system edit menu.
private struct SystemSelectableTextView: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = true
        view.backgroundColor = .clear
        view.adjustsFontForContentSizeCategory = true
        view.font = .preferredFont(forTextStyle: .body)
        view.textColor = .label
        view.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 16, right: 12)
        view.dataDetectorTypes = []
        view.text = text
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        if view.text != text { view.text = text }
    }
}
