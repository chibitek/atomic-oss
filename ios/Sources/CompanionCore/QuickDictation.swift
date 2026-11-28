import Foundation

/// Dictation outside the chat on iPhone and iPad (docs/chibitek/dictation.md,
/// "iPhone and iPad"). iOS has no system-wide hotkey and does not let one app
/// type into another, and a custom keyboard has no microphone, so the closest
/// equivalent Apple allows is: start Atomic's own on-device dictation from
/// anywhere (Action Button, Shortcuts, Siri, Spotlight, Back Tap, or a
/// Control Center shortcut), then the words land on the clipboard to paste
/// back where you were. Inside Atomic, Command+D on a hardware keyboard
/// toggles dictation in the message box, the desktop's chord.
public enum QuickDictationRules {
    /// The desktop's dictation chord token (src/lib/dictation-shortcut.ts,
    /// electron/dictation-settings.mjs DEFAULT_SYSTEM_SHORTCUT): Command+D on
    /// macOS and iPad keyboards, Ctrl+D on Windows.
    public static let desktopShortcutToken = "Mod+D"
    /// The hardware-keyboard key and modifier the app binds (SwiftUI
    /// `.keyboardShortcut("d", modifiers: .command)`).
    public static let shortcutKey: Character = "d"
    public static let shortcutModifier = "command"

    /// Chords iPadOS keeps for itself with a hardware keyboard (Home,
    /// Spotlight, app switcher, screenshots, dictation key, emoji). A binding
    /// here would never reach the app.
    public static let systemReserved: Set<String> = [
        "command+h", "command+space", "command+tab", "command+shift+3", "command+shift+4",
        "command+option+d", "globe+a", "globe+c", "globe+h", "globe+n", "globe+e",
    ]

    /// Chords the app itself already uses, so Command+D never shadows one.
    public static let appShortcuts: Set<String> = ["return", "shift+return"]

    public static var shortcutChord: String { "\(shortcutModifier)+\(shortcutKey)" }

    /// Can `chord` ("command+d") be the in-app dictation chord?
    public static func isUsable(_ chord: String) -> Bool {
        let normalized = chord.lowercased().replacingOccurrences(of: " ", with: "")
        return !systemReserved.contains(normalized) && !appShortcuts.contains(normalized)
    }

    /// What goes on the clipboard when a quick take ends: the transcript,
    /// whitespace folded, or nothing for an empty take (the clipboard is then
    /// left alone, never cleared).
    public static func clipboardText(transcript: String) -> String? {
        let folded = transcript
            .split(whereSeparator: { $0.isWhitespace })
            .joined(separator: " ")
        return folded.isEmpty ? nil : folded
    }
}
