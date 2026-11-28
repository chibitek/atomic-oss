// The engine-switch banner, the phone's half (`src/lib/engine-switch.ts` is
// the desktop's): when a turn moves to another engine, a short line in that
// thread names the new engine and when the one it left resets, then fades.
// Nothing goes in the chat. Settings on this iPhone can turn it off.
import Foundation

/// `turn.engine_failover`: a turn moved to another engine.
public struct EngineSwitch: Hashable, Sendable {
    public struct Engine: Codable, Hashable, Sendable {
        public var instanceId: String
        public var model: String
        public var label: String

        public init(instanceId: String, model: String, label: String) {
            self.instanceId = instanceId
            self.model = model
            self.label = label
        }
    }

    public var threadId: String
    public var from: Engine
    public var to: Engine
    public var toClass: ModelClass?
    public var reason: String
    /// Epoch milliseconds: when the engine it left is back.
    public var restingUntil: Double
    /// When the switch happened, so a chat opened later does not replay it.
    public var at: Date?
    /// Distinguishes two switches in a row so each one gets its own banner.
    public var sequence: Int

    public init(threadId: String, from: Engine, to: Engine, toClass: ModelClass? = nil, reason: String,
                restingUntil: Double, at: Date? = nil, sequence: Int = 0) {
        self.threadId = threadId
        self.from = from
        self.to = to
        self.toClass = toClass
        self.reason = reason
        self.restingUntil = restingUntil
        self.at = at
        self.sequence = sequence
    }

    /// `ENGINE_SWITCH_VISIBLE_MS` on the desktop.
    public static let visibleFor: TimeInterval = 8

    /// How much longer the banner stays up, zero once it has faded.
    public func remaining(now: Date) -> TimeInterval {
        guard let at else { return Self.visibleFor }
        return max(0, Self.visibleFor - now.timeIntervalSince(at))
    }

    static func parseDate(_ value: String) -> Date? {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }

    /// "Switched from Claude to Codex · GPT-6 (Plata). Claude resets at 4:30 PM."
    /// Labels are `engineLabel` on the server: "Claude · Sonnet 5".
    public func text(now: Date = .now, timeZone: TimeZone = .current, locale: Locale = .current) -> String {
        let fromName = from.label.components(separatedBy: " · ").first.flatMap { $0.isEmpty ? nil : $0 } ?? from.label
        let toName = toClass.map { "\(to.label) (\($0.rawValue))" } ?? to.label
        let switched = "Switched from \(fromName) to \(toName)."
        if reason == "auth_failed" { return "\(switched) \(fromName) needs sign-in." }
        let until = Date(timeIntervalSince1970: restingUntil / 1000)
        guard until > now else { return switched }
        let when = Self.when(until, now: now, timeZone: timeZone, locale: locale)
        let why = reason == "usage_limited" || reason == "rate_limited" ? "\(fromName) resets \(when)." : "\(fromName) is back \(when)."
        return "\(switched) \(why)"
    }

    /// The desktop's `formatWhen`: "at 4:30 PM" today, "tomorrow at 9:00 AM",
    /// a weekday within the week, else "Oct 12 at 9:00 AM". Calendar days.
    static func when(_ at: Date, now: Date, timeZone: TimeZone, locale: Locale) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let time = DateFormatter()
        time.locale = locale
        time.timeZone = timeZone
        time.timeStyle = .short
        time.dateStyle = .none
        let clock = time.string(from: at)
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: at)).day ?? 0
        if days <= 0 { return "at \(clock)" }
        if days == 1 { return "tomorrow at \(clock)" }
        let day = DateFormatter()
        day.locale = locale
        day.timeZone = timeZone
        if days < 7 {
            day.setLocalizedDateFormatFromTemplate("EEEE")
            return "\(day.string(from: at)) at \(clock)"
        }
        day.setLocalizedDateFormatFromTemplate("MMMd")
        return "\(day.string(from: at)) at \(clock)"
    }
}
