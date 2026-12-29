// Timers, alarms and reminders asked for in plain words, read by rules and
// never a model, so they work offline. The same grammar as
// shared/timer-commands.ts: both run shared/timer-commands.vectors.json, so
// change them together. Anything these rules do not fully read is nil and goes
// to the bot.
import Foundation

public enum TimerTarget: String, Equatable, Sendable { case timer, alarm, any }

public enum TimerCommand: Equatable, Sendable {
    case timer(duration: TimeInterval, label: String)
    case alarm(at: Date, label: String)
    case reminder(title: String, at: Date?)
    /// `named` is false for "how long is left?", which may not be about a timer.
    case query(target: TimerTarget, named: Bool)
    case cancel(target: TimerTarget, all: Bool, label: String, duration: TimeInterval?)
    /// Only about something ringing now.
    case silence
    case snooze(duration: TimeInterval)

    public static let longestTimer: TimeInterval = 24 * 3_600
    public static let snoozeLength: TimeInterval = 9 * 60

    public static func parse(_ raw: String, now: Date, calendar: Calendar = .current) -> TimerCommand? {
        TimerGrammar(now: now, calendar: calendar).parse(raw)
    }

    /// "11 minutes", "1 hour 30 minutes", "45 seconds".
    public static func spoken(duration: TimeInterval) -> String {
        var left = max(1, Int(duration.rounded()))
        var parts: [String] = []
        for (size, name) in [(3_600, "hour"), (60, "minute"), (1, "second")] {
            let n = left / size
            left -= n * size
            if n > 0 { parts.append("\(n) \(name)\(n == 1 ? "" : "s")") }
        }
        return parts.joined(separator: " ")
    }

    /// "7:00 AM", "tomorrow at 7:00 AM", "Friday at 7:00 AM".
    public static func spoken(time at: Date, now: Date, calendar: Calendar = .current) -> String {
        func format(_ pattern: String) -> String {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.calendar = calendar
            formatter.timeZone = calendar.timeZone
            formatter.dateFormat = pattern
            return formatter.string(from: at)
        }
        let time = format("h:mm a")
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: at)).day ?? 0
        if days == 0 { return time }
        if days == 1 { return "tomorrow at \(time)" }
        return "\(format(days < 7 ? "EEEE" : "MMMM d")) at \(time)"
    }
}

/// A pattern that is compiled once. Groups come back empty when they did not match.
private struct Pattern {
    let regex: NSRegularExpression
    init(_ pattern: String) { regex = try! NSRegularExpression(pattern: pattern, options: .caseInsensitive) }

    func groups(_ text: String) -> [String]? {
        guard let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
        return (0..<match.numberOfRanges).map { index in
            Range(match.range(at: index), in: text).map { String(text[$0]) } ?? ""
        }
    }
    func matches(_ text: String) -> Bool { groups(text) != nil }
    func replacingFirst(_ text: String, with new: String = "") -> String {
        guard let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(match.range, in: text) else { return text }
        return text.replacingCharacters(in: range, with: new)
    }
    func replacingAll(_ text: String, with template: String) -> String {
        regex.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: template)
    }
}

private struct TimerGrammar {
    let now: Date
    let calendar: Calendar

    private static let ones = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
    private static let tens = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
    private static let weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"]

    // MARK: Numbers and durations

    private static let digits = Pattern(#"^\d{1,5}(?:\.\d{1,2})?$"#)

    /// "11", "2.5", "eleven", "twenty five", "a": a count, or nil.
    private static func count(_ text: String) -> Double? {
        if digits.matches(text) { return Double(text) }
        if text == "a" || text == "an" { return 1 }
        let words = split(text)
        guard (1...2).contains(words.count) else { return nil }
        if let ten = tens.firstIndex(of: words[0]) {
            guard words.count == 2 else { return Double((ten + 2) * 10) }
            guard let one = ones.firstIndex(of: words[1]), (1...9).contains(one) else { return nil }
            return Double((ten + 2) * 10 + one)
        }
        guard words.count == 1, let one = ones.firstIndex(of: words[0]) else { return nil }
        return Double(one)
    }

    private static func unit(_ text: String) -> Double? {
        switch text {
        case "hour", "hours", "hr", "hrs", "h": 3_600
        case "minute", "minutes", "min", "mins", "m": 60
        case "second", "seconds", "sec", "secs", "s": 1
        default: nil
        }
    }

    private static func split(_ text: String) -> [String] { text.components(separatedBy: " ") }
    private static let spaces = Pattern(#"\s+"#)
    private static func squeeze(_ text: String) -> String {
        spaces.replacingAll(text, with: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static let digitLetter = Pattern(#"(\d)([a-z])"#)
    private static let letterDigit = Pattern(#"([a-z])(\d)"#)
    private static let half = Pattern(#"^(?:a |one )?half (?:an? )?(hour|minute)$"#)
    private static let quarter = Pattern(#"^(?:a |one )?quarter (?:of an )?hour$"#)
    private static let andHalfUnit = Pattern(#"^(.+?) and a half ([a-z]+)$"#)
    private static let unitAndHalf = Pattern(#"^(.+?) ([a-z]+) and a half$"#)

    /// "11 minutes", "1h30m", "an hour and a half", "half an hour" in seconds, or nil.
    static func duration(_ raw: String) -> TimeInterval? {
        var text = digitLetter.replacingAll(raw.lowercased(), with: "$1 $2")
        text = letterDigit.replacingAll(text, with: "$1 $2")
        text = squeeze(text.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: ",", with: " "))
        var seconds = 0.0
        if let m = half.groups(text) {
            seconds = unit(m[1])! / 2
        } else if quarter.matches(text) {
            seconds = 900
        } else if let m = andHalfUnit.groups(text) ?? unitAndHalf.groups(text) {
            guard let n = count(m[1]), let size = unit(m[2]) else { return nil }
            seconds = (n + 0.5) * size
        } else {
            var last = Double.infinity
            var number: [String] = []
            for word in split(text) {
                if word == "and", number.isEmpty, seconds > 0 { continue }
                guard let size = unit(word) else { number.append(word); continue }
                guard let n = count(number.joined(separator: " ")), size < last else { return nil }
                seconds += n * size
                last = size
                number = []
            }
            guard number.isEmpty else { return nil }
        }
        seconds = (seconds * 1_000).rounded() / 1_000
        return seconds >= 1 && seconds <= TimerCommand.longestTimer ? seconds : nil
    }

    // MARK: Clock times

    private struct Clock {
        var hour: Int
        var minute: Int
        /// True when am or pm was not said.
        var either: Bool
        /// Only a number, with no "at".
        var bare: Bool
    }

    private static let said = Pattern(#"^(?:at|by|for) "#)
    private static let ampm = Pattern(#"\b([ap])\.? ?m\b\.?"#)
    private static let dayHalf = Pattern(#"^(.+?)(?: ?(am|pm)| in the (morning|afternoon|evening)| (at night))$"#)
    private static let pastTo = Pattern(#"^(half|quarter) (past|to) (.+)$"#)
    private static let digital = Pattern(#"^(\d{1,2}):(\d{2})$"#)
    private static let oclock = Pattern(#"^(.+?) o'?clock$"#)
    private static let clockish = Pattern(#"[:']|clock|past|to "#)

    private static func clock(_ raw: String) -> Clock? {
        let wasSaid = said.matches(raw)
        var text = ampm.replacingAll(said.replacingFirst(raw), with: "$1m")
        if text == "noon" || text == "midday" { return Clock(hour: 12, minute: 0, either: false, bare: false) }
        if text == "midnight" { return Clock(hour: 0, minute: 0, either: false, bare: false) }
        var morning: Bool?
        if let part = dayHalf.groups(text) {
            morning = part[2] == "am" || part[3] == "morning"
            text = part[1]
        }
        var hour: Double?
        var minute = 0.0
        if let m = pastTo.groups(text) {
            if m[1] == "half", m[2] == "to" { return nil }
            hour = count(m[3])
            minute = m[1] == "half" ? 30 : 15
            if let h = hour, m[2] == "to" { hour = h == 1 ? 12 : h - 1; minute = 45 }
        } else if let m = digital.groups(text) {
            hour = Double(m[1])
            minute = Double(m[2])!
        } else if let m = oclock.groups(text) {
            hour = count(m[1])
        } else {
            let article = { (word: String) in word == "a" || word == "an" }
            hour = article(text) ? nil : count(text)
            if hour == nil || hour! > 23 {
                let words = split(text)
                guard words.count > 1, !article(words[0]), let h = count(words[0]),
                      let minutes = count(words.dropFirst().joined(separator: " ")), minutes >= 10 else { return nil }
                hour = h
                minute = minutes
            }
        }
        guard let hour, hour == hour.rounded(), minute == minute.rounded(), (0...23).contains(hour), (0...59).contains(minute) else { return nil }
        let bare = !wasSaid && morning == nil && !clockish.matches(text)
        if let morning {
            guard (1...12).contains(hour) else { return nil }
            return Clock(hour: Int(hour) % 12 + (morning ? 0 : 12), minute: Int(minute), either: false, bare: bare)
        }
        return Clock(hour: Int(hour), minute: Int(minute), either: (1...12).contains(hour), bare: bare)
    }

    private static let partHour = ["morning": 9, "afternoon": 15, "evening": 19, "night": 20]
    private static let inThen = Pattern(#"^in (.+)$"#)
    private static let fromNow = Pattern(#"^(.+) from now$"#)
    private static let dayWords = "(?:(?:on |this )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)|(today|tonight|tomorrow)|this(?= (?:morning|afternoon|evening)))(?: (morning|afternoon|evening|night))?"
    private static let dayFirst = Pattern("^" + dayWords + "(?: (.+))?$")
    private static let dayLast = Pattern("^(.+?) " + dayWords + "$")

    /// When a spoken time next comes, in this phone's time zone. `needsClock`
    /// refuses a day on its own ("tomorrow"), which is no time for an alarm.
    private func when(_ raw: String, needsClock: Bool, allowBare: Bool) -> Date? {
        let text = Self.squeeze(raw.lowercased().replacingOccurrences(of: ",", with: " "))
        if let relative = Self.inThen.groups(text) ?? Self.fromNow.groups(text) {
            return Self.duration(relative[1]).map { now.addingTimeInterval($0) }
        }
        var day: (weekday: String, word: String, part: String)?
        var time = text
        if let m = Self.dayFirst.groups(text) {
            day = (m[1], m[2], m[3]); time = m[4]
        } else if let m = Self.dayLast.groups(text) {
            day = (m[2], m[3], m[4]); time = m[1]
        }
        let at = time.isEmpty ? nil : Self.clock(time)
        if !time.isEmpty, at == nil { return nil }
        if at == nil, needsClock || day == nil { return nil }
        if at?.bare == true, day == nil, !allowBare { return nil }

        let part = day.flatMap { $0.part.isEmpty ? ($0.word == "tonight" ? "night" : nil) : $0.part }
        let today = calendar.dateComponents([.year, .month, .day], from: now)
        let minute = at?.minute ?? 0
        func on(_ offset: Int, _ hour: Int) -> Date {
            calendar.date(from: DateComponents(year: today.year, month: today.month, day: today.day! + offset, hour: hour, minute: minute))!
        }

        let hours: [Int]
        if let at {
            if !at.either { hours = [at.hour] }
            else if let part { hours = [at.hour % 12 + (part == "morning" ? 0 : 12)] }
            else { hours = [at.hour % 12, at.hour % 12 + 12] }
        } else {
            hours = [Self.partHour[part ?? "morning"]!]
        }
        guard let day else {
            return [0, 1].flatMap { offset in hours.map { on(offset, $0) } }.filter { $0 > now }.min()
        }
        // A day was named and am or pm was not: an alarm is for the morning, and a
        // reminder for the hours people are up (1 to 6 is the afternoon).
        let chosen = hours.count == 1 ? hours[0]
            : at!.hour == 12 || (!needsClock && at!.hour < 7) ? hours[1] : hours[0]
        if day.word == "tomorrow" { return on(1, chosen) }
        if let index = Self.weekdays.firstIndex(of: day.weekday) {
            let ahead = (index - (calendar.component(.weekday, from: now) - 1) + 7) % 7
            let found = on(ahead, chosen)
            return found > now ? found : on(ahead + 7, chosen)
        }
        return hours.map { on(0, $0) }.first { $0 > now }
    }

    // MARK: Requests

    private static let leadIn = Pattern(#"^(?:hey|hi|ok|okay|alright|all right|so|now|and|also|just|please|yeah|um+|uh+|go ahead and|can you|could you|would you|will you|i need you to|i want you to|i'd like you to|chibi|atomic)(?=[\s,.:;!?-])[\s,.:;!?-]*"#)
    private static let trailer = Pattern(#"(?:[,.!?]*\s+(?:please|for me|thanks|thank you|right now|now)|[\s.!?,;:]+)$"#)
    /// Something about time that these rules did not read, so the bot should.
    private static let timey = Pattern(#"\b(?:every|each|daily|weekly|monthly|hourly|when|whenever|before|after|until|next|today|tonight|tomorrow|noon|midnight|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|weekdays?|weekends?|january|february|march|april|may|june|july|august|september|october|november|december|minutes?|hours?|days?|weeks?|months?|o'?clock|at \d+|in \d+|by \d+|on the \d+|\d+ ?[ap]m|\d+:\d\d|\d+\/\d+)\b"#)
    private static let repeats = Pattern(#"\b(?:every|each|daily|weekly|monthly|hourly|weekdays|weekends|(?:mon|tues|wednes|thurs|fri|satur|sun)days)\b"#)

    private static let verb = "(?:(?:set|start|create|make|begin|run|add|give me|i need|i want|put on)(?: me)? )?"
    private static let article = "(?:(?:an?|the|my|another|new) )*"
    private static let named = "(?:for|called|named|labell?ed) (?:the |my )?(.{1,60})"

    private static func tidy(_ text: String) -> String {
        var out = squeeze(text.replacingOccurrences(of: "\u{2018}", with: "'").replacingOccurrences(of: "\u{2019}", with: "'"))
        for _ in 0..<12 {
            let next = trailer.replacingFirst(leadIn.replacingFirst(out))
            if next == out { break }
            out = next
        }
        return out
    }

    private static let labelShape = Pattern(#"^[\p{L}\p{N}][\p{L}\p{N}' &-]{0,59}$"#)
    private static let labelArticle = Pattern("^(?:the|my|an?) ")
    private static func label(_ raw: String) -> String? {
        let text = labelArticle.replacingFirst(raw).trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return "" }
        return labelShape.matches(text) && split(text).count <= 5 ? text : nil
    }

    /// "8 minute pasta" before the word "timer": a duration, then maybe a name.
    private static func durationThenLabel(_ raw: String) -> (TimeInterval, String)? {
        let words = split(raw)
        for end in stride(from: words.count, to: 0, by: -1) {
            guard let seconds = duration(words[..<end].joined(separator: " ")) else { continue }
            return label(words[end...].joined(separator: " ")).map { (seconds, $0) }
        }
        return nil
    }

    private static let setForm = Pattern("^" + verb + article + "(?:(.{1,40}?) )?(timer|alarm)(?: (?:for|of|at))? (.+?)(?: " + named + ")?$")
    private static let timerLast = Pattern("^" + verb + "(?:(?:the|my|another|new) )*(.+?)[ -]timer(?: " + named + ")?$")
    private static let leadingIn = Pattern("^in ")
    private static let leadingArticle = Pattern("^an? ")
    private static let countdown = Pattern("^count ?down (?:from |for )?(.+)$")
    private static let buzz = Pattern("^(?:buzz|alert|ping) me in (.+)$")
    private static let wake = Pattern("^wake me(?: up)? (.+)$")

    private func setCommand(_ text: String) -> TimerCommand? {
        if let m = Self.setForm.groups(text), let name = Self.label(m[1].isEmpty ? m[4] : m[1]) {
            if let seconds = Self.duration(Self.leadingIn.replacingFirst(m[3])) { return .timer(duration: seconds, label: name) }
            if let at = when(m[3], needsClock: true, allowBare: true) { return .alarm(at: at, label: name) }
        }
        if let m = Self.timerLast.groups(text),
           let (seconds, inner) = Self.durationThenLabel(m[1]) ?? Self.durationThenLabel(Self.leadingArticle.replacingFirst(m[1])),
           let name = Self.label(m[2]) {
            return .timer(duration: seconds, label: inner.isEmpty ? name : inner)
        }
        if let m = Self.countdown.groups(text) ?? Self.buzz.groups(text), let seconds = Self.duration(m[1]) {
            return .timer(duration: seconds, label: "")
        }
        if let m = Self.wake.groups(text), let at = when(m[1], needsClock: true, allowBare: true) {
            return .alarm(at: at, label: "Wake up")
        }
        return nil
    }

    private static let addToList = Pattern("^add (.+) to (?:my |the )?reminders(?: list)?$")
    private static let earlyTime = Pattern("^remind me (.+?) (?:to|about|that) (.+)$")
    private static let remind = Pattern("^(?:remind me|(?:set|add|create|make) (?:me )?an? reminder) (?:to|about|for) (.+)$")

    private func reminderCommand(_ text: String) -> TimerCommand? {
        if Self.repeats.matches(text) { return nil }
        if let m = Self.addToList.groups(text) {
            return Self.timey.matches(m[1]) ? nil : .reminder(title: Self.capital(m[1]), at: nil)
        }
        if let m = Self.earlyTime.groups(text), let at = when(m[1], needsClock: false, allowBare: true) {
            return .reminder(title: Self.capital(m[2]), at: at)
        }
        guard let m = Self.remind.groups(text) else { return nil }
        let words = Self.split(m[1])
        for start in words.indices.dropFirst() {
            guard let at = when(words[start...].joined(separator: " "), needsClock: false, allowBare: false) else { continue }
            // "Bob next Friday": part of the time was left in the title, so it was not understood.
            let title = words[..<start].joined(separator: " ")
            return Self.timey.matches(title) ? nil : .reminder(title: Self.capital(title), at: at)
        }
        return Self.timey.matches(m[1]) ? nil : .reminder(title: Self.capital(m[1]), at: nil)
    }

    private static let titleEnd = Pattern(#"[\s,.;:]+$"#)
    private static func capital(_ text: String) -> String {
        let clean = titleEnd.replacingFirst(text)
        return clean.prefix(1).uppercased() + clean.dropFirst()
    }

    private static func target(_ word: String) -> TimerTarget {
        word.isEmpty ? .any : word.lowercased().hasPrefix("alarm") ? .alarm : .timer
    }

    private static let queries = [
        #"^how (?:much|long)(?: time| longer)?(?: is| do i have|'s)? (?:left|remaining)$"#,
        #"^how (?:much|long)(?: time| longer)?(?: is| do i have|'s)? (?:left|remaining) (?:on|in|for)(?: (?:the|my))?(?: .{1,40}?)? (timers?|alarms?)$"#,
        #"^(?:check|show|list|what(?:'s| is| are))(?: me)?(?: on)?(?: (?:the|my|all))*(?: active| running)? (timers?|alarms?)(?: status| at| running| set| on)?$"#,
        #"^(?:do i have|are there|is there)(?: an?| any)?(?: active| running)? (timers?|alarms?)(?: running| set| on| going)?$"#,
        #"^when(?:'s| is| does| will)(?: the| my) (timer|alarm)(?: go off| going off| end| done| set for| up)?$"#,
        #"^(timer|alarm) status$"#,
    ].map(Pattern.init)

    private static let silencing = Pattern("^(?:stop|stop it|dismiss|dismiss it|silence|quiet|shut up|enough|turn it off)$")
    private static let snoozing = Pattern("^snooze(?: it| the alarm| the timer| my alarm)?(?: (?:for )?(.+))?$")
    private static let cancelling = Pattern(#"^(?:cancel|stop|delete|remove|clear|end|turn off|kill|dismiss|silence)(?: (all))?(?: of)?(?: (?:my|the|that|this|those|both))*(?: (.{1,40}?))? ?\b(timers?|alarms?)(?: for (?:the |my )?(.{1,40}))?$"#)

    func parse(_ raw: String) -> TimerCommand? {
        if raw.utf16.count > 200 || raw.trimmingCharacters(in: .whitespacesAndNewlines).contains(where: \.isNewline) { return nil }
        let text = Self.tidy(raw)
        if text.isEmpty { return nil }
        if Self.silencing.matches(text) { return .silence }
        if let m = Self.snoozing.groups(text) {
            return m[1].isEmpty ? .snooze(duration: TimerCommand.snoozeLength) : Self.duration(m[1]).map { .snooze(duration: $0) }
        }
        if let m = Self.cancelling.groups(text) {
            guard let name = Self.label(m[2].isEmpty ? m[4] : m[2]) else { return nil }
            let seconds = name.isEmpty ? nil : Self.duration(name)
            return .cancel(target: Self.target(m[3]), all: !m[1].isEmpty || m[3].lowercased().hasSuffix("s"), label: seconds == nil ? name : "", duration: seconds)
        }
        for query in Self.queries {
            guard let m = query.groups(text) else { continue }
            let word = m.count > 1 ? m[1] : ""
            return .query(target: Self.target(word), named: !word.isEmpty)
        }
        return setCommand(text) ?? reminderCommand(text)
    }
}
