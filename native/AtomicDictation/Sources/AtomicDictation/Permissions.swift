// The three grants dictation can need, checked with the real APIs every time
// (plan 4.9), so a missing grant is reported as itself and never as an
// engine or model failure (Mabel PR #29 and #32).
//   Microphone        always; asked on the first take or from Settings.
//   Accessibility     to type into other apps (AX insert and posting Cmd+V).
//   Input Monitoring  only when the shortcut is "hold Right Option".
// They attach to this helper's own bundle id, com.chibitek.atomic.dictation,
// not to Atomic, so Atomic's Settings explains each one in plain words.
import AppKit
import ApplicationServices
import AVFoundation

enum PermissionState: String {
    case granted
    case denied
    case notDetermined = "not-determined"
}

enum Permissions {
    static func microphone() -> PermissionState {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return .granted
        case .notDetermined: return .notDetermined
        default: return .denied
        }
    }

    static func accessibility() -> PermissionState {
        AXIsProcessTrusted() ? .granted : .denied
    }

    static func inputMonitoring() -> PermissionState {
        CGPreflightListenEventAccess() ? .granted : .denied
    }

    static func snapshot() -> [String: String] {
        ["microphone": microphone().rawValue, "accessibility": accessibility().rawValue, "inputMonitoring": inputMonitoring().rawValue]
    }

    static func requestMicrophone(_ done: @escaping (Bool) -> Void) {
        AVCaptureDevice.requestAccess(for: .audio) { granted in
            DispatchQueue.main.async { done(granted) }
        }
    }

    /// Shows macOS's own Accessibility prompt (once), which opens Settings.
    static func requestAccessibility() {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
    }

    static func requestInputMonitoring() {
        _ = CGRequestListenEventAccess()
    }
}
