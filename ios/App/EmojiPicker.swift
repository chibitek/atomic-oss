import SwiftUI
import CompanionCore

struct NativeEmojiButton: View {
    let emoji: String
    let label: String
    let select: (String) -> Void
    @State private var showingTones = false
    private var variants: [EmojiCatalog.Entry] { EmojiCatalog.skinTones(emoji) }
    var body: some View {
        Button { select(emoji) } label: {
            Text(emoji).font(.system(size: 27)).frame(minWidth: 44, minHeight: 44)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityHint(variants.count > 1 ? "Touch and hold for skin tones" : "")
        .highPriorityGesture(LongPressGesture(minimumDuration: 0.45).onEnded { _ in
            if variants.count > 1 { showingTones = true }
        })
        .accessibilityAction(named: "Choose skin tone") {
            if variants.count > 1 { showingTones = true }
        }
        .popover(isPresented: $showingTones) {
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(44), spacing: 0), count: 6), spacing: 4) {
                ForEach(variants) { item in
                    Button {
                        showingTones = false
                        select(item.emoji)
                    } label: {
                        Text(item.emoji).font(.system(size: 27)).frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(item.name)
                }
            }
            .padding(8)
            .presentationCompactAdaptation(.popover)
        }
    }
}

struct NativeEmojiPicker: View {
    let select: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var search = ""
    @State private var category = ""
    private var categories: [String] { Array(Set(EmojiCatalog.entries.map(\.category))).sorted() }
    var body: some View {
        NavigationStack {
            VStack {
                Picker("Category", selection: $category) {
                    Text("All emojis").tag("")
                    ForEach(categories, id: \.self) { Text($0).tag($0) }
                }.pickerStyle(.menu)
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 44))], spacing: 8) {
                        ForEach(EmojiCatalog.search(search, category: category)) { item in
                            NativeEmojiButton(emoji: item.emoji, label: item.name) { value in select(value); dismiss() }
                        }
                    }.padding()
                }
                Text("Touch and hold an emoji for skin tones.").font(.footnote).foregroundStyle(.secondary)
            }
            // Search always showing: hidden behind a pull it was easy to miss.
            .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search emojis")
            .navigationTitle("Choose an emoji")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
    }
}

struct NativeMessageReactions: View {
    let select: (String) -> Void
    @State private var showingPicker = false
    var body: some View {
        HStack(spacing: 0) {
            ForEach(EmojiCatalog.quick, id: \.self) { emoji in
                NativeEmojiButton(emoji: emoji, label: EmojiCatalog.entries.first { $0.emoji == emoji }?.name ?? emoji, select: select)
            }
            Button { showingPicker = true } label: {
                Image(systemName: "face.smiling").frame(minWidth: 44, minHeight: 44)
            }.accessibilityLabel("All emojis")
        }
        .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 14))
        .sheet(isPresented: $showingPicker) { NativeEmojiPicker(select: select) }
    }
}
