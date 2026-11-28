// How a take reaches the app that has focus (system-dictation-plan.md 4.5).
// First the Accessibility API: set the focused element's selected text, which
// inserts at the caret or replaces the selection, and read the value back to
// prove it landed. Then a paste: the whole clipboard is saved, the text goes
// on it marked transient so clipboard managers skip it, Cmd+V is posted with
// CGEvent (no AppleScript, no Automation prompt), and the clipboard is put
// back unless something else changed it meanwhile. Secure fields are refused.
import Foundation

public struct FocusInfo: Equatable, Sendable {
    public var bundleId: String?
    public var role: String?
    public var subrole: String?
    /// IsSecureEventInputEnabled(): a password field somewhere has the keyboard.
    public var secureInput: Bool
    /// kAXSelectedTextAttribute can be set on the focused element.
    public var selectedTextSettable: Bool
    /// kAXValueAttribute can be read back, so an insert can be verified.
    public var valueReadable: Bool

    public init(bundleId: String? = nil, role: String? = nil, subrole: String? = nil, secureInput: Bool = false,
                selectedTextSettable: Bool = false, valueReadable: Bool = false) {
        self.bundleId = bundleId
        self.role = role
        self.subrole = subrole
        self.secureInput = secureInput
        self.selectedTextSettable = selectedTextSettable
        self.valueReadable = valueReadable
    }
}

public enum InsertionMethod: String, Codable, Sendable {
    case accessibility
    case paste
}

public enum InsertionRefusal: String, Codable, Sendable, Error {
    /// A password or other secure field has focus.
    case secureField
}

public enum InsertionPlanner {
    /// Apps whose text views report a settable selection but ignore or
    /// mangle it (Electron and web editors, terminals, canvas documents).
    /// They get the paste straight away.
    public static let pasteFirstApps: Set<String> = [
        "com.tinyspeck.slackmacgap", "com.microsoft.VSCode", "com.todesktop.230313mzl4w4u92", "com.hnc.Discord",
        "notion.id", "com.microsoft.teams2", "com.microsoft.Word", "com.microsoft.Outlook", "com.google.Chrome",
        "com.apple.Terminal", "com.googlecode.iterm2", "dev.warp.Warp-Stable", "com.mitchellh.ghostty",
        "com.chibitek.atomic", "com.openai.chat", "com.anthropic.claudefordesktop", "com.figma.Desktop",
        "com.linear", "md.obsidian", "company.thebrowser.Browser", "com.brave.Browser", "com.microsoft.edgemac",
        "org.mozilla.firefox",
    ]

    static let secureSubroles: Set<String> = ["AXSecureTextField"]

    /// The methods to try, in order, or why nothing may be inserted.
    public static func plan(_ focus: FocusInfo) -> Result<[InsertionMethod], InsertionRefusal> {
        if focus.secureInput || focus.subrole.map(secureSubroles.contains) == true {
            return .failure(.secureField)
        }
        if let bundle = focus.bundleId, pasteFirstApps.contains(bundle) { return .success([.paste]) }
        if focus.selectedTextSettable && focus.valueReadable { return .success([.accessibility, .paste]) }
        return .success([.paste])
    }

    /// Whether an Accessibility insert visibly landed: the value grew by the
    /// inserted text and now contains it. When this is false the paste runs
    /// instead, so text is never inserted twice.
    public static func accessibilityInsertLanded(before: String?, after: String?, inserted: String) -> Bool {
        guard let after, !inserted.isEmpty else { return false }
        let beforeCount = before?.count ?? 0
        return after.count >= beforeCount + inserted.count && after.contains(inserted)
    }

    /// The text to insert after what is already in the field: a space when
    /// the caret follows a word, nothing at the start of a line or after a space.
    public static func joiningPrefix(previousCharacter: Character?) -> String {
        guard let previousCharacter else { return "" }
        if previousCharacter.isWhitespace || "([{\"'“‘/".contains(previousCharacter) { return "" }
        return " "
    }
}

/// Paste restores the clipboard only when nothing else wrote to it after us.
public enum ClipboardRestore {
    public static func shouldRestore(changeCountAfterOurWrite ours: Int, current: Int) -> Bool {
        current == ours
    }
}
