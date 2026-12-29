// The timers and alarms set on this phone, and what a spoken request does to
// them. The app rings them; every decision and every sentence is here.
import Foundation

public struct PhoneTimer: Codable, Equatable, Identifiable, Sendable {
    public enum Kind: String, Codable, Sendable { case timer, alarm }
    /// How it rings: iOS's own alarm, or a notification when alarms are not available.
    public enum Ring: String, Codable, Sendable { case alarm, notification }

    public var id: UUID
    public var kind: Kind
    public var label: String
    public var endsAt: Date
    /// The length asked for. Nil for an alarm.
    public var duration: TimeInterval?
    public var ring: Ring

    public init(id: UUID = UUID(), kind: Kind, label: String, endsAt: Date, duration: TimeInterval? = nil, ring: Ring = .alarm) {
        self.id = id; self.kind = kind; self.label = label; self.endsAt = endsAt; self.duration = duration; self.ring = ring
    }
}

public struct PhoneTimerBook: Equatable, Sendable {
    /// A notification cannot say it was dismissed, so it counts as ringing for this long.
    public static let notificationRings: TimeInterval = 60

    public private(set) var timers: [PhoneTimer]
    public init(_ timers: [PhoneTimer] = []) { self.timers = timers.sorted { $0.endsAt < $1.endsAt } }

    public mutating func add(_ timer: PhoneTimer) { self = Self(timers.filter { $0.id != timer.id } + [timer]) }
    public mutating func remove(_ ids: [UUID]) { timers.removeAll { ids.contains($0.id) } }
    public func running(_ now: Date) -> [PhoneTimer] { timers.filter { $0.endsAt > now } }
    public func ringing(_ now: Date) -> [PhoneTimer] { timers.filter { $0.endsAt <= now } }

    /// Forgets what is over: an alarm iOS no longer has, or a notification that has rung.
    public mutating func reconcile(alarms: Set<UUID>, now: Date) {
        timers.removeAll { timer in
            switch timer.ring {
            case .alarm: !alarms.contains(timer.id)
            case .notification: timer.endsAt.addingTimeInterval(Self.notificationRings) < now
            }
        }
    }
}

public enum PhoneTimerAction: Equatable, Sendable {
    case start(kind: PhoneTimer.Kind, endsAt: Date, duration: TimeInterval?, label: String)
    case remind(title: String, at: Date?)
    case stop([UUID], reply: String)
    case snooze([UUID], duration: TimeInterval, label: String)
    case say(String)

    /// What the command does here, or nil when it is not about this phone and
    /// should be sent on. `alone` is true when there is nowhere to send it.
    public static func decide(_ command: TimerCommand, book: PhoneTimerBook, now: Date, alone: Bool, calendar: Calendar = .current) -> PhoneTimerAction? {
        let ringing = book.ringing(now)
        switch command {
        case let .timer(duration, label):
            return .start(kind: .timer, endsAt: now.addingTimeInterval(duration), duration: duration, label: label)
        case let .alarm(at, label):
            return .start(kind: .alarm, endsAt: at, duration: nil, label: label)
        case let .reminder(title, at):
            return .remind(title: title, at: at)
        case .silence:
            return ringing.isEmpty ? nil : .stop(ringing.map(\.id), reply: PhoneTimerReply.stopped)
        case let .snooze(duration):
            guard let first = ringing.first else { return nil }
            return .snooze(ringing.map(\.id), duration: duration, label: first.label)
        case let .query(target, named):
            let found = book.running(now).filter { matches($0, target) }
            if found.isEmpty { return named && alone ? .say(PhoneTimerReply.none(target)) : nil }
            return .say(PhoneTimerReply.left(found, now: now, calendar: calendar))
        case let .cancel(target, all, label, duration):
            let kind = book.timers.filter { matches($0, target) }
            guard !kind.isEmpty else { return alone ? .say(PhoneTimerReply.none(target)) : nil }
            let specific = !label.isEmpty || duration != nil
            let found = kind.filter { timer in
                (label.isEmpty || timer.label.localizedCaseInsensitiveCompare(label) == .orderedSame)
                    && (duration == nil || timer.duration == duration)
            }
            if found.isEmpty { return alone ? .say("There is no timer or alarm like that.") : nil }
            if all || found.count == 1 { return .stop(found.map(\.id), reply: PhoneTimerReply.cancelled(found)) }
            let rung = found.filter { $0.endsAt <= now }
            if !rung.isEmpty { return .stop(rung.map(\.id), reply: PhoneTimerReply.stopped) }
            return .say(PhoneTimerReply.which(found, now: now, sameName: specific, calendar: calendar))
        }
    }

    private static func matches(_ timer: PhoneTimer, _ target: TimerTarget) -> Bool {
        target == .any || target.rawValue == timer.kind.rawValue
    }
}

public enum PhoneTimerReply {
    public static let stopped = "Stopped."

    public static func started(_ timer: PhoneTimer, now: Date, calendar: Calendar = .current) -> String {
        let time = TimerCommand.spoken(time: timer.endsAt, now: now, calendar: calendar)
        let name = timer.label.isEmpty ? "" : capital(timer.label) + " "
        let how = timer.ring == .notification ? " as a notification" : ""
        if let duration = timer.duration {
            return "\(name.isEmpty ? "Timer" : name + "timer") set for \(TimerCommand.spoken(duration: duration)). It rings at \(time)\(how)."
        }
        return "\(name.isEmpty ? "Alarm" : name + "alarm") set for \(time)." + (how.isEmpty ? "" : " It arrives\(how).")
    }

    public static func snoozed(_ timer: PhoneTimer, now: Date, calendar: Calendar = .current) -> String {
        "Snoozed for \(TimerCommand.spoken(duration: timer.duration ?? 0)). It rings at \(TimerCommand.spoken(time: timer.endsAt, now: now, calendar: calendar))."
    }

    public static func reminded(_ title: String, at: Date?, now: Date, calendar: Calendar = .current) -> String {
        guard let at else { return "Added to Reminders: \(title)." }
        return "Added to Reminders: \(title), \(TimerCommand.spoken(time: at, now: now, calendar: calendar))."
    }

    static func left(_ timers: [PhoneTimer], now: Date, calendar: Calendar) -> String {
        if timers.count == 1 {
            let timer = timers[0]
            return timer.kind == .alarm
                ? "Your alarm is set for \(TimerCommand.spoken(time: timer.endsAt, now: now, calendar: calendar))."
                : "\(TimerCommand.spoken(duration: timer.endsAt.timeIntervalSince(now))) left."
        }
        return timers.map { "\(describe($0)): \(status($0, now: now, calendar: calendar))." }.joined(separator: " ")
    }

    static func cancelled(_ timers: [PhoneTimer]) -> String {
        let alarms = timers.allSatisfy { $0.kind == .alarm }
        if timers.count == 1 { return alarms ? "Alarm cancelled." : "Timer cancelled." }
        let mixed = !alarms && timers.contains { $0.kind == .alarm }
        return "\(timers.count) \(mixed ? "timers and alarms" : alarms ? "alarms" : "timers") cancelled."
    }

    static func none(_ target: TimerTarget) -> String { target == .alarm ? "No alarms are set." : "No timers are running." }

    static func which(_ timers: [PhoneTimer], now: Date, sameName: Bool, calendar: Calendar) -> String {
        let list = timers.map { "\(describe($0)): \(status($0, now: now, calendar: calendar))." }.joined(separator: " ")
        return "Which one? \(list) \(sameName ? "Tap Cancel next to it, or say cancel all." : "Say its name or length, or say cancel all.")"
    }

    static func describe(_ timer: PhoneTimer) -> String {
        if !timer.label.isEmpty { return capital(timer.label) }
        return timer.duration.map { TimerCommand.spoken(duration: $0).replacingOccurrences(of: "s\\b", with: "", options: .regularExpression) + " timer" } ?? "Alarm"
    }

    private static func status(_ timer: PhoneTimer, now: Date, calendar: Calendar) -> String {
        timer.kind == .alarm
            ? TimerCommand.spoken(time: timer.endsAt, now: now, calendar: calendar)
            : "\(TimerCommand.spoken(duration: timer.endsAt.timeIntervalSince(now))) left"
    }

    private static func capital(_ text: String) -> String { text.prefix(1).uppercased() + text.dropFirst() }
}

public extension PhoneTimer {
    /// How Pocket Chibi names it.
    var key: String { String(id.uuidString.prefix(8)) }
    func isDone(_ now: Date = .now) -> Bool { endsAt <= now }
}

/// The timers Chibi can set from words the rules above do not know, and what Pocket Chibi shows.
public enum PhoneTimers {
    public static let setID = "timer_set"
    public static let stopID = "timer_stop"
    /// Pocket Chibi keeps as many.
    public static let most = 8
    static let longest = 24 * 3600

    public struct Invalid: Error {
        public let message: String
        public init(message: String) { self.message = message }
    }

    /// The running timers are in the description, so a question about them needs no call.
    public static func tools(_ running: [PhoneTimer], now: Date = .now) -> [PhoneAgentTool] {
        let number: (String) -> PhoneToolJSON = { .object(["type": .string("integer"), "description": .string($0)]) }
        let text: (String) -> PhoneToolJSON = { .object(["type": .string("string"), "description": .string($0)]) }
        let set = PhoneAgentTool(id: setID, description: """
        Start a timer. It starts right away and rings on the person's iPhone, and on Pocket Chibi when that is connected. \
        Use it only when the person asks for a timer, and call it once per timer. At most 24 hours. \
        This is a timer, not an alarm for a time of day or a reminder. For those, ask the person to say it as \
        "set an alarm for 7 AM" or "remind me at 5 PM to call Sam", which Atomic does by itself. \
        \(running.isEmpty ? "No timers are running." : "Timers now: \(list(running, now: now)).")
        """, schema: .object(["type": .string("object"), "properties": .object([
            "hours": number("whole hours"), "minutes": number("whole minutes"), "seconds": number("whole seconds"),
            "name": text("only if they said what it is for, such as pasta"),
        ])]))
        guard !running.isEmpty else { return [set] }
        let stop = PhoneAgentTool(id: stopID, description: """
        Cancel a running timer, or silence one that is ringing, when the person asks. Timers now: \(list(running, now: now)). \
        If they don't say which and several are running, ask.
        """, schema: .object(["type": .string("object"), "properties": .object([
            "timer": text("the timer's id from the list, or all"),
        ]), "required": .array([.string("timer")])]))
        return [set, stop]
    }

    public static func new(_ arguments: [String: PhoneToolJSON], now: Date = .now) throws -> PhoneTimer {
        var seconds = 0.0
        for (key, size) in [("hours", 3600.0), ("minutes", 60), ("seconds", 1)] {
            guard let value = arguments[key], value != .null else { continue }
            guard let count = number(value), count >= 0, count <= Double(longest) else { throw Invalid(message: "Write \(key) as a number.") }
            seconds += count * size
        }
        guard seconds >= 1 else { throw Invalid(message: "Not set. Ask how long the timer should be.") }
        guard seconds <= Double(longest) else { throw Invalid(message: "Not set. A timer can be at most 24 hours.") }
        let name = (arguments["name"]?.stringValue ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let duration = seconds.rounded()
        return PhoneTimer(kind: .timer, label: String(name.prefix(40)), endsAt: now.addingTimeInterval(duration), duration: duration)
    }

    /// The timers to stop. Empty when none match.
    public static func matching(_ arguments: [String: PhoneToolJSON], in running: [PhoneTimer]) -> [PhoneTimer] {
        let wanted = (arguments["timer"]?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if wanted.lowercased() == "all" { return running }
        if let exact = running.first(where: { $0.key.caseInsensitiveCompare(wanted) == .orderedSame }) { return [exact] }
        let named = running.filter { !$0.label.isEmpty && $0.label.localizedCaseInsensitiveCompare(wanted) == .orderedSame }
        return named.count == 1 ? named : []
    }

    public static func list(_ timers: [PhoneTimer], now: Date = .now) -> String {
        timers.map { timer in
            let state = timer.isDone(now) ? "finished" : "\(length(Int(timer.endsAt.timeIntervalSince(now).rounded(.up)))) left"
            return "id \(timer.key), \(timer.label.isEmpty ? "no name" : "\"\(timer.label)\""), \(length(Int(timer.duration ?? 0))), \(state)"
        }.joined(separator: "; ")
    }

    /// Such as "1 hour 5 minutes", for the model.
    public static func length(_ seconds: Int) -> String {
        let parts = [(seconds / 3600, "hour"), (seconds / 60 % 60, "minute"), (seconds % 60, "second")]
            .filter { $0.0 > 0 }.map { "\($0.0) \($0.1)\($0.0 == 1 ? "" : "s")" }
        return parts.isEmpty ? "0 seconds" : parts.joined(separator: " ")
    }

    private static func number(_ value: PhoneToolJSON) -> Double? {
        switch value {
        case .number(let number): number.isFinite ? number : nil
        case .string(let text): text.isEmpty ? 0 : Double(text).flatMap { $0.isFinite ? $0 : nil }
        default: nil
        }
    }
}
