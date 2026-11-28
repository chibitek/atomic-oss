// Where the Home Screen widgets' snapshot lives: the App Group's defaults,
// shared by the app (writer) and the widget extension (reader). Compiled
// into both targets. No network, no Keychain, no secrets — just the JSON
// the widgets draw.
import Foundation
import CompanionCore

enum HomeWidgetStore {
    static let appGroup = "group.com.chibitek.atomic.shared"

    private static var defaults: UserDefaults? { UserDefaults(suiteName: appGroup) }

    static func read() -> HomeWidgetSnapshot {
        HomeWidgetSnapshot.decode(defaults?.data(forKey: HomeWidgetSnapshot.defaultsKey))
    }

    /// Returns true when the stored content changed (ignoring the timestamp),
    /// so the caller reloads timelines only when there is something new.
    @discardableResult
    static func write(_ snapshot: HomeWidgetSnapshot) -> Bool {
        guard let defaults else { return false }
        var previous = read()
        previous.generatedAt = snapshot.generatedAt
        guard previous != snapshot, let data = try? snapshot.encoded() else { return false }
        defaults.set(data, forKey: HomeWidgetSnapshot.defaultsKey)
        return true
    }
}
