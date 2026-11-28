import Foundation

/// The shortcut bar under This Mac's picture: modifier keys that latch, and
/// one-tap actions mapped to the host's own keys. A key goes to the host as
/// `remote-input` `{ type: "key", key, modifiers }` (server/remote-desktop.ts),
/// where `key` is `[a-z0-9]{1,12}` and modifiers are cmd, ctrl, option, shift.

/// The computer on the other end. The host names it with Node's
/// `process.platform`; a host that does not say is a Mac, the only host the
/// remote screen runs on today.
public enum RemoteHostOS: String, Sendable {
    case macOS, windows, linux

    public init(platform: String?) {
        switch platform?.lowercased() {
        case "win32", "windows": self = .windows
        case "linux": self = .linux
        default: self = .macOS
        }
    }

    /// Copy, paste and the rest: Cmd on a Mac, Ctrl elsewhere.
    public var primaryModifier: RemoteModifier { self == .macOS ? .cmd : .ctrl }
}

/// Wire names the host accepts. `option` is Alt and `cmd` is the Windows key
/// off a Mac; the labels follow the host.
public enum RemoteModifier: String, CaseIterable, Sendable {
    case cmd, ctrl, option, shift

    public func title(on os: RemoteHostOS) -> String {
        switch (self, os) {
        case (.cmd, .macOS): "Cmd"
        case (.cmd, .windows): "Win"
        case (.cmd, .linux): "Super"
        case (.ctrl, _): "Ctrl"
        case (.option, .macOS): "Option"
        case (.option, _): "Alt"
        case (.shift, _): "Shift"
        }
    }
}

/// One key press as the host receives it.
public struct RemoteKeystroke: Equatable, Sendable {
    public var key: String
    /// In the bar's order (cmd, ctrl, option, shift), never repeated.
    public var modifiers: [RemoteModifier]

    public init(key: String, modifiers: [RemoteModifier] = []) {
        self.key = key
        self.modifiers = RemoteModifier.allCases.filter(Set(modifiers).contains)
    }

    public var input: [String: Any] {
        var body: [String: Any] = ["type": "key", "key": key]
        if !modifiers.isEmpty { body["modifiers"] = modifiers.map(\.rawValue) }
        return body
    }
}

/// The one-tap actions in the bar.
public enum RemoteShortcut: String, CaseIterable, Sendable {
    case copy, paste, undo, selectAll, appSwitch, escape, tab, `return`, delete, up, down, left, right

    public var title: String {
        switch self {
        case .copy: "Copy"
        case .paste: "Paste"
        case .undo: "Undo"
        case .selectAll: "Select all"
        case .appSwitch: "Switch app"
        case .escape: "Esc"
        case .tab: "Tab"
        case .return: "Return"
        case .delete: "Delete"
        case .up: "Up"
        case .down: "Down"
        case .left: "Left"
        case .right: "Right"
        }
    }

    public var systemImage: String? {
        switch self {
        case .up: "arrow.up"
        case .down: "arrow.down"
        case .left: "arrow.left"
        case .right: "arrow.right"
        default: nil
        }
    }

    public func keystroke(on os: RemoteHostOS) -> RemoteKeystroke {
        let primary = os.primaryModifier
        switch self {
        case .copy: return RemoteKeystroke(key: "c", modifiers: [primary])
        case .paste: return RemoteKeystroke(key: "v", modifiers: [primary])
        case .undo: return RemoteKeystroke(key: "z", modifiers: [primary])
        case .selectAll: return RemoteKeystroke(key: "a", modifiers: [primary])
        // Cmd+Tab on a Mac, Alt+Tab on Windows and Linux.
        case .appSwitch: return RemoteKeystroke(key: "tab", modifiers: [os == .macOS ? .cmd : .option])
        case .escape: return RemoteKeystroke(key: "escape")
        case .tab: return RemoteKeystroke(key: "tab")
        case .return: return RemoteKeystroke(key: "return")
        case .delete: return RemoteKeystroke(key: "delete")
        case .up, .down, .left, .right: return RemoteKeystroke(key: rawValue)
        }
    }
}

/// Latched modifiers, like a phone keyboard's Shift: one tap holds a modifier
/// for the next key, a second tap locks it until a third tap lets go. Every
/// key sent while modifiers are held carries them, so Shift then Tab is
/// Shift+Tab and Cmd then a typed "s" is Cmd+S.
public struct RemoteModifierLatch: Equatable, Sendable {
    public enum State: Sendable { case off, once, locked }

    private var states: [RemoteModifier: State] = [:]

    public init() {}

    public func state(of modifier: RemoteModifier) -> State { states[modifier] ?? .off }

    public var held: [RemoteModifier] { RemoteModifier.allCases.filter { state(of: $0) != .off } }

    /// off -> once -> locked -> off.
    public mutating func toggle(_ modifier: RemoteModifier) {
        switch state(of: modifier) {
        case .off: states[modifier] = .once
        case .once: states[modifier] = .locked
        case .locked: states[modifier] = nil
        }
    }

    /// `stroke` with the held modifiers added; one-shot ones are let go.
    public mutating func apply(to stroke: RemoteKeystroke) -> RemoteKeystroke {
        let combined = RemoteKeystroke(key: stroke.key, modifiers: stroke.modifiers + held)
        states = states.filter { $0.value == .locked }
        return combined
    }

    /// Typed text while a modifier is held: a single letter or digit is a
    /// combo (Cmd then "s" is Cmd+S), anything else is typed as text and
    /// leaves the latch alone. Nil means type it.
    public mutating func keystroke(forTyped text: String) -> RemoteKeystroke? {
        guard !held.isEmpty, text.count == 1, let c = text.lowercased().first,
              c.isASCII, c.isLetter || c.isNumber else { return nil }
        return apply(to: RemoteKeystroke(key: String(c)))
    }
}
