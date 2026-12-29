// Where the chat's preferences are stored.
//
// `@AppStorage` rather than an observable object on purpose: the settings
// screen writes these and the chat reads them, and AppStorage already keeps
// both in step through UserDefaults. One place for the key strings is the
// only thing a shared type is needed for.
import Foundation
import SwiftUI
import CompanionCore

enum PrefKey {
    static let appearance = "companion.prefs.appearance"
    static let islandIntro = "companion.prefs.islandIntro"
    static let islandSeen = "companion.prefs.islandSeen"
    static let activityDetail = "companion.prefs.activityDetail"
    static let quickReplies = "companion.prefs.quickReplies"
    static let language = "companion.prefs.language"
    static let onDeviceIntelligence = "companion.prefs.onDeviceIntelligence"
    /// Pay-per-use episodes already announced on this phone (`PayPerUseShown`).
    static let payPerUseShown = "companion.prefs.payPerUseShown"
    /// Show the engine-switch banner in a chat (EngineSwitch). Off by default: falling back is silent (Erick, 2026-12-16).
    static let engineSwitchBanner = "companion.prefs.engineSwitchBanner"
    /// Custom instructions for This iPhone chats: what the model should know
    /// about the person, and how it should answer.
    static let phoneAboutMe = "companion.prefs.phoneAboutMe"
    static let phoneResponseStyle = "companion.prefs.phoneResponseStyle"
}

/// The set of chats whose island intro has already played.
///
/// Stored as JSON in the same defaults as everything else rather than in its
/// own store: it is a handful of ids, and a chat that loses its entry simply
/// plays its intro once more.
enum IslandSeen {
    static func contains(_ id: String, in json: String) -> Bool {
        decode(json).contains(id)
    }

    static func adding(_ id: String, to json: String) -> String {
        var seen = decode(json)
        guard seen.insert(id).inserted else { return json }
        guard let data = try? JSONEncoder().encode(seen.sorted()) else { return json }
        return String(decoding: data, as: UTF8.self)
    }

    private static func decode(_ json: String) -> Set<String> {
        guard let data = json.data(using: .utf8),
              let list = try? JSONDecoder().decode([String].self, from: data) else { return [] }
        return Set(list)
    }
}


extension AppAppearance {
    var colorScheme: ColorScheme? {
        switch self {
        case .light: .light
        case .dark: .dark
        case .system: nil
        }
    }

    var label: String {
        switch self {
        case .light: "Light"
        case .dark: "Dark"
        case .system: "System"
        }
    }
}
