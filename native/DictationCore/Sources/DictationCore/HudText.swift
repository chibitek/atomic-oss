// Every line the helper shows. Atomic sends the person's language pack with
// the config (src/locales, keys "dictation.hud.<id>"); English is the
// fallback when Atomic has not connected yet. Every failure has its own
// plain sentence: a missing permission is never reported as an engine error.
import Foundation

public enum HudText: String, CaseIterable, Sendable {
    case listening
    case listeningHipaa
    case transcribing
    case correcting
    case cancelled
    case tooShort
    case nothingHeard
    case busy
    case micDenied
    case accessibilityDenied
    case inputMonitoringDenied
    case secureField
    case appDisabled
    case engineDownload
    case engineDownloading
    case engineUnsupported
    case engineFailed
    case pasteFailed
    case correctSkipped
    case pausedOtherApp
    case pausedHeldText
    case undone

    public var english: String {
        switch self {
        case .listening: return "Listening…"
        case .listeningHipaa: return "Listening. HIPAA mode: nothing leaves this Mac."
        case .transcribing: return "Typing…"
        case .correcting: return "Auto-correcting…"
        case .cancelled: return "Cancelled. Nothing was typed."
        case .tooShort: return "Too short to hear anything."
        case .nothingHeard: return "Nothing was heard. Check that the right microphone is selected."
        case .busy: return "Still typing the last one."
        case .micDenied: return "Atomic Dictation can't use the microphone. Allow it in Atomic: Settings > General > Dictation."
        case .accessibilityDenied: return "To type into other apps, allow Accessibility in Atomic: Settings > General > Dictation. Your text is on the clipboard."
        case .inputMonitoringDenied: return "Holding Right Option needs Input Monitoring. Allow it in Atomic: Settings > General > Dictation, or use a key chord such as Command+D."
        case .secureField: return "Dictation never types into password fields."
        case .appDisabled: return "Dictation is off for {app}. Turn it on in Atomic: Settings > General > Dictation."
        case .engineDownload: return "The speech model is not on this Mac yet. Download it in Atomic: Settings > General > Dictation."
        case .engineDownloading: return "The speech model is still downloading ({percent}%)."
        case .engineUnsupported: return "Speech recognition is not available on this Mac."
        case .engineFailed: return "Speech recognition stopped: {reason}"
        case .pasteFailed: return "Couldn't type into {app}. Your text is on the clipboard: press Command+V."
        case .correctSkipped: return "Typed without auto-correct."
        case .pausedOtherApp: return "Paused: you switched apps. Go back to {app} to keep dictating."
        case .pausedHeldText: return "You left {app} while dictating, so the last words were not typed. They are on the clipboard."
        case .undone: return "Removed the last sentence."
        }
    }

    /// The translated line, with {placeholders} filled in.
    public func text(_ strings: [String: String], _ values: [String: String] = [:]) -> String {
        var line = strings[rawValue].flatMap { $0.isEmpty ? nil : $0 } ?? english
        for (key, value) in values { line = line.replacingOccurrences(of: "{\(key)}", with: value) }
        return line
    }
}
