import Foundation

/// The same Unicode 18.0 catalog as desktop. Artwork is supplied by the OS.
public enum EmojiCatalog {
    public struct Entry: Identifiable, Sendable {
        public let emoji: String
        public let name: String
        public let category: String
        public var id: String { emoji }
    }
    public static let quick = ["👍", "👎", "❤️", "😂", "🎉"]
    public static let entries: [Entry] = {
        guard let url = Bundle.module.url(forResource: "emoji-catalog", withExtension: "json"),
              let data = try? Data(contentsOf: url), let rows = try? JSONDecoder().decode([[String]].self, from: data) else { return [] }
        return rows.compactMap { $0.count == 3 ? Entry(emoji: $0[0], name: $0[1], category: $0[2]) : nil }
    }()
    private static let known = Set(entries.flatMap { [$0.emoji, $0.emoji.replacingOccurrences(of: "\u{FE0F}", with: "")] })
    public static func contains(_ emoji: String) -> Bool {
        known.contains(emoji)
    }
    public static func search(_ query: String, category: String = "") -> [Entry] {
        let words = query.lowercased().split(whereSeparator: { $0.isWhitespace })
        return entries.filter { entry in
            (category.isEmpty || category == entry.category) && words.allSatisfy { entry.name.lowercased().contains($0) || entry.emoji.contains($0) }
        }
    }
    private static func withoutTone(_ value: String) -> String {
        String(String.UnicodeScalarView(value.unicodeScalars.filter { !(0x1F3FB...0x1F3FF).contains($0.value) }))
    }
    private static let tones = Dictionary(grouping: entries, by: { withoutTone($0.emoji) })
    public static func skinTones(_ emoji: String) -> [Entry] {
        tones[withoutTone(emoji)] ?? []
    }
}
