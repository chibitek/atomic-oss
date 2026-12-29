import Foundation

/// Owner-qualified names distinguish the Chibi brought by each person.
public enum TeamRoomMentions {
    public static func query(in draft: String) -> String? {
        guard let at = draft.lastIndex(of: "@"),
              at == draft.startIndex || draft[draft.index(before: at)].isWhitespace else { return nil }
        let query = String(draft[draft.index(after: at)...])
        return query.contains(where: { $0.isNewline }) ? nil : query
    }

    public static func choices(in draft: String, names: [String]) -> [String] {
        guard let query = query(in: draft) else { return [] }
        let normalized = query.trimmingCharacters(in: .whitespaces).lowercased()
        if query.hasSuffix(" ") && names.contains(where: { $0.lowercased() == normalized }) { return [] }
        return names.filter { normalized.isEmpty || $0.lowercased().contains(normalized) }
    }

    public static func inserting(_ name: String, into draft: String) -> String {
        if !choices(in: draft, names: [name]).isEmpty, let at = draft.lastIndex(of: "@") {
            return String(draft[..<at]) + "@\(name) "
        }
        return draft + (draft.isEmpty || draft.hasSuffix(" ") ? "" : " ") + "@\(name) "
    }
}
