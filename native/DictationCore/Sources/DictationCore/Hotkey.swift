// The system-wide shortcut. Two kinds (decision 3 in the plan):
// - a chord registered with Carbon's RegisterEventHotKey, default
//   Command+D (Erick, 2026-10-07; the same chord as dictating in Atomic's own
//   message box), which needs no permission. Press to start, press again to
//   stop. A registered chord wins over every app's menu shortcut, so Cmd+D
//   no longer bookmarks in a browser or duplicates in Finder while it is
//   held; HotkeyPassThrough lets it through in apps the person turned
//   dictation off for, and Settings lists the known clashes.
// - holding Right Option, read with a listen-only event tap, which needs
//   Input Monitoring. Optional, off by default.
import Foundation

public enum HotkeyModifier: String, Codable, Sendable, CaseIterable {
    case command, control, option, shift

    /// Carbon's modifier bits (Events.h: cmdKey, shiftKey, optionKey, controlKey).
    public var carbonFlag: UInt32 {
        switch self {
        case .command: return 0x0100
        case .shift: return 0x0200
        case .option: return 0x0800
        case .control: return 0x1000
        }
    }
}

public struct HotkeySpec: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable {
        case chord
        case rightOption
    }

    public var kind: Kind
    /// A macOS virtual key code (kVK_*), for a chord.
    public var keyCode: UInt32?
    public var modifiers: [HotkeyModifier]

    public init(kind: Kind, keyCode: UInt32? = nil, modifiers: [HotkeyModifier] = []) {
        self.kind = kind
        self.keyCode = keyCode
        self.modifiers = modifiers
    }

    /// Command+D: kVK_ANSI_D = 2.
    public static let defaultChord = HotkeySpec(kind: .chord, keyCode: 2, modifiers: [.command])
    /// The default before 2026-10-07, Control+Option+Space (kVK_Space = 49).
    public static let previousDefaultChord = HotkeySpec(kind: .chord, keyCode: 49, modifiers: [.control, .option])
    public static let rightOption = HotkeySpec(kind: .rightOption)
    /// kVK_RightOption.
    public static let rightOptionKeyCode: UInt16 = 61
    /// kVK_Escape: registered only while a take is recording, to cancel it.
    public static let escapeKeyCode: UInt32 = 53

    public var triggerMode: TriggerMode { kind == .chord ? .toggle : .hold }
    public var needsInputMonitoring: Bool { kind == .rightOption }
    public var carbonModifiers: UInt32 { modifiers.reduce(0) { $0 | $1.carbonFlag } }

    /// A chord must hold Command, Control or Option: Shift alone types text.
    public var isValid: Bool {
        switch kind {
        case .rightOption:
            return true
        case .chord:
            guard let keyCode, keyCode <= 127 else { return false }
            return modifiers.contains(where: { $0 != .shift })
        }
    }

    /// The configured spec, or the default when the config sent a bad one.
    public static func resolved(_ spec: HotkeySpec?) -> HotkeySpec {
        guard let spec, spec.isValid else { return .defaultChord }
        return spec
    }
}

/// Whether the chord should be registered right now. While an app the person
/// turned dictation off for is in front, the chord is let go, so its own
/// shortcut (Bookmark, Duplicate) works there again. A take that is already
/// running keeps the chord, so the person can always stop it.
public enum HotkeyPassThrough {
    public static func shouldHold(_ config: HelperConfig, frontmost bundleId: String?, takeRunning: Bool) -> Bool {
        guard config.enabled else { return false }
        if takeRunning || config.hotkey.kind != .chord { return true }
        return config.allows(bundleId: bundleId)
    }
}
