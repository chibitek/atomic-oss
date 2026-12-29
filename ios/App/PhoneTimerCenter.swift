import ActivityKit
import AlarmKit
import CompanionCore
import SwiftUI
import UserNotifications

/// Timers and alarms set on this iPhone. iOS rings them, also with Atomic
/// closed: AlarmKit where it is available and allowed, else a notification.
@MainActor @Observable
final class PhoneTimerCenter {
    static let shared = PhoneTimerCenter()
    private static let savedKey = "phone.timers"

    private(set) var book: PhoneTimerBook
    private(set) var alarmsAllowed = false
    /// For Pocket Chibi, which counts down and rings by itself.
    @ObservationIgnored var changed: () -> Void = {}
    @ObservationIgnored var pocketChibiRings: () -> Bool = { false }
    /// A timer was set while iOS could not show its question, so ask when Atomic opens.
    private static let wantedKey = "phone.timers.alarms-wanted"

    @ObservationIgnored private var sent: [PhoneTimer] = []

    private init() {
        let saved = UserDefaults.standard.data(forKey: Self.savedKey)
        book = PhoneTimerBook(saved.flatMap { try? JSONDecoder().decode([PhoneTimer].self, from: $0) } ?? [])
        refresh()
        checkAllowed()
        guard #available(iOS 26.0, *) else { return }
        Task { [weak self] in
            for await _ in AlarmManager.shared.alarmUpdates { self?.refresh() }
        }
    }

    /// Does what the words ask and returns the reply, or nil when they are not
    /// a timer, alarm or reminder for this phone. `alone` is true when there is
    /// nowhere else to send them. `waits` is false when nobody may be looking
    /// at the phone to answer a permission question.
    func answer(_ text: String, alone: Bool, waits: Bool = true) async -> String? {
        guard let command = TimerCommand.parse(text, now: .now) else { return nil }
        refresh()
        guard let action = PhoneTimerAction.decide(command, book: book, now: .now, alone: alone) else { return nil }
        switch action {
        case let .say(reply):
            return reply
        case let .remind(title, at):
            // Without access the bot can still help, as it did before.
            if PhoneReminders.refused, !alone { return nil }
            return await PhoneReminders.add(title, at: at, waits: waits)
        case let .stop(ids, reply):
            stop(ids)
            return reply
        case let .start(kind, endsAt, duration, label):
            let set = await start(kind, endsAt: endsAt, duration: duration, label: label, waits: waits)
            return set.reply
        case let .snooze(ids, duration, label):
            let set = await start(.timer, endsAt: .now, duration: duration, label: label, waits: waits)
            guard set.isSet else { return set.reply }
            stop(ids)
            return PhoneTimerReply.snoozed(set.timer, now: .now)
        }
    }

    /// The timers without the alarms: what Pocket Chibi counts down and Chibi's own tools change.
    var countdowns: [PhoneTimer] { book.timers.filter { $0.kind == .timer } }

    func set(_ timer: PhoneTimer, waits: Bool) async -> (reply: String, isSet: Bool) {
        let set = await start(timer.kind, endsAt: timer.endsAt, duration: timer.duration, label: timer.label, waits: waits)
        return (set.reply, set.isSet)
    }

    func stop(key: String) { stop(countdowns.filter { $0.key == key }.map(\.id)) }

    func stop(_ ids: [UUID]) {
        for id in ids {
            if #available(iOS 26.0, *) {
                try? AlarmManager.shared.stop(id: id)
                try? AlarmManager.shared.cancel(id: id)
            }
        }
        let names = ids.map(Self.notificationID)
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: names)
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: names)
        book.remove(ids)
        save()
    }

    /// Catches up with what iOS did while Atomic was not looking.
    func refresh() {
        var known: Set<UUID> = []
        if #available(iOS 26.0, *) {
            guard let alarms = try? AlarmManager.shared.alarms else { return }
            known = Set(alarms.map(\.id))
            for alarm in alarms where alarm.state == .countdown {
                // Snoozed from the ringing screen, so it rings again later.
                guard var timer = book.timers.first(where: { $0.id == alarm.id }), timer.endsAt <= .now else { continue }
                timer.endsAt = Self.fireDate(alarm.id) ?? .now.addingTimeInterval(TimerCommand.snoozeLength)
                book.add(timer)
            }
        }
        book.reconcile(alarms: known, now: .now)
        save()
    }

    // MARK: - Setting one

    private struct Started {
        var timer: PhoneTimer
        var reply: String
        var isSet = false
    }

    private func start(_ kind: PhoneTimer.Kind, endsAt: Date, duration: TimeInterval?, label: String, waits: Bool) async -> Started {
        var timer = PhoneTimer(kind: kind, label: label, endsAt: endsAt, duration: duration)
        if let reply = await permission(waits: waits, orPocketChibi: kind == .timer) { return Started(timer: timer, reply: reply) }
        // The permission question can take a while to answer.
        if let duration { timer.endsAt = .now.addingTimeInterval(duration) }
        if !(await ring(timer)) {
            timer.ring = .notification
            guard await notify(timer) else {
                if kind == .timer, pocketChibiRings() {
                    book.add(timer)
                    save()
                    return Started(timer: timer, reply: String(localized: "Timer set. Only Pocket Chibi will ring. To ring here too, turn on alarms or notifications for Atomic in iOS Settings."), isSet: true)
                }
                return Started(timer: timer, reply: String(localized: "Not set. Turn on alarms or notifications for Atomic in iOS Settings, then ask again."))
            }
        }
        book.add(timer)
        save()
        return Started(timer: timer, reply: PhoneTimerReply.started(timer, now: .now), isSet: true)
    }

    private func permission(waits: Bool, orPocketChibi: Bool) async -> String? {
        let undecided: Bool
        if #available(iOS 26.0, *) {
            undecided = AlarmManager.shared.authorizationState == .notDetermined
        } else {
            undecided = await NotificationCoordinator.shared.authorizationStatus() == .notDetermined
        }
        guard undecided else { return nil }
        // Pocket Chibi rings whatever the answer, so the timer need not wait for it.
        if orPocketChibi, !waits, pocketChibiRings() {
            if UIApplication.shared.applicationState == .active { Task { await askPermission() } }
            else { UserDefaults.standard.set(true, forKey: Self.wantedKey) }
            return nil
        }
        guard UIApplication.shared.applicationState == .active else {
            return String(localized: "Not set yet. Open Atomic on your iPhone and ask again, so iOS can ask about alarms.")
        }
        guard waits else {
            Task { await askPermission() }
            return String(localized: "Not set yet. Tap Allow on your iPhone, then ask again.")
        }
        await askPermission()
        return nil
    }

    var canAsk: Bool {
        if #available(iOS 26.0, *) { AlarmManager.shared.authorizationState == .notDetermined } else { false }
    }
    /// Older iPhones ring with a notification instead.
    static var hasAlarms: Bool { if #available(iOS 26.0, *) { true } else { false } }

    func checkAllowed() {
        if #available(iOS 26.0, *) { alarmsAllowed = AlarmManager.shared.authorizationState == .authorized }
    }

    /// Atomic came on screen.
    func opened() {
        refresh()
        checkAllowed()
        if canAsk, UserDefaults.standard.bool(forKey: Self.wantedKey) { Task { await askPermission() } }
    }

    func askPermission() async {
        UserDefaults.standard.removeObject(forKey: Self.wantedKey)
        defer { checkAllowed() }
        if #available(iOS 26.0, *) { _ = try? await AlarmManager.shared.requestAuthorization() }
        else { _ = await NotificationCoordinator.shared.requestAuthorization() }
    }

    static func title(_ timer: PhoneTimer) -> String {
        guard timer.label.isEmpty else { return timer.label.prefix(1).uppercased() + timer.label.dropFirst() }
        return timer.kind == .timer ? String(localized: "Timer") : String(localized: "Alarm")
    }

    private func ring(_ timer: PhoneTimer) async -> Bool {
        guard #available(iOS 26.0, *), AlarmManager.shared.authorizationState == .authorized else { return false }
        let name = Self.title(timer)
        let title = LocalizedStringResource(stringLiteral: name)
        let snooze = AlarmButton(text: "Snooze", textColor: .white, systemImageName: "zzz")
        let alert: AlarmPresentation.Alert
        if #available(iOS 26.1, *) {
            alert = .init(title: title, secondaryButton: snooze, secondaryButtonBehavior: .countdown)
        } else {
            alert = .init(title: title, stopButton: .init(text: "Stop", textColor: .white, systemImageName: "stop.fill"),
                          secondaryButton: snooze, secondaryButtonBehavior: .countdown)
        }
        let attributes = AlarmAttributes(presentation: .init(alert: alert, countdown: .init(title: title)),
                                         metadata: PhoneAlarmMetadata(title: name), tintColor: .orange)
        let configuration = AlarmManager.AlarmConfiguration(
            countdownDuration: .init(preAlert: timer.duration, postAlert: TimerCommand.snoozeLength),
            schedule: timer.duration == nil ? .fixed(timer.endsAt) : nil,
            attributes: attributes,
            stopIntent: StopTimerIntent(timer: timer.id.uuidString))
        do {
            _ = try await AlarmManager.shared.schedule(id: timer.id, configuration: configuration)
            return true
        } catch {
            trace("alarm refused \((error as NSError).domain) \((error as NSError).code)")
            return false
        }
    }

    private func notify(_ timer: PhoneTimer) async -> Bool {
        if await NotificationCoordinator.shared.authorizationStatus() == .notDetermined {
            guard UIApplication.shared.applicationState == .active else { return false }
        }
        guard await NotificationCoordinator.shared.requestAuthorization() else { return false }
        let content = UNMutableNotificationContent()
        content.title = Self.title(timer)
        content.body = timer.duration.map { String(localized: "\(TimerCommand.spoken(duration: $0)) is up.") } ?? String(localized: "It's time.")
        content.sound = .default
        content.interruptionLevel = .timeSensitive
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: max(1, timer.endsAt.timeIntervalSinceNow), repeats: false)
        do {
            try await UNUserNotificationCenter.current().add(.init(identifier: Self.notificationID(timer.id), content: content, trigger: trigger))
            return true
        } catch { return false }
    }

    private static func notificationID(_ id: UUID) -> String { "atomic.timer.\(id.uuidString)" }

    @available(iOS 26.0, *)
    private static func fireDate(_ id: UUID) -> Date? {
        for activity in Activity<AlarmAttributes<PhoneAlarmMetadata>>.activities where activity.content.state.alarmID == id {
            if case let .countdown(countdown) = activity.content.state.mode { return countdown.fireDate }
        }
        return nil
    }

    private func save() {
        UserDefaults.standard.set(try? JSONEncoder().encode(book.timers), forKey: Self.savedKey)
        // Every refresh saves, and Pocket Chibi only needs to hear about changes.
        guard sent != countdowns else { return }
        sent = countdowns
        changed()
    }
}

/// The timers running on this iPhone, above the composer.
struct PhoneTimerStrip: View {
    private let center = PhoneTimerCenter.shared

    var body: some View {
        if !center.book.timers.isEmpty {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                VStack(spacing: 6) {
                    ForEach(shown(context.date)) { timer in row(timer, now: context.date) }
                }
            }
            .padding(.horizontal, 12)
            .padding(.bottom, 6)
            .task(id: center.book) {
                // A notification does not say when it was dismissed.
                while !Task.isCancelled, !center.book.timers.isEmpty {
                    try? await Task.sleep(for: .seconds(15))
                    if !center.book.ringing(.now).isEmpty { center.refresh() }
                }
            }
        }
    }

    private func shown(_ now: Date) -> [PhoneTimer] {
        center.book.timers.filter { $0.kind == .timer || $0.endsAt <= now }
    }

    private func row(_ timer: PhoneTimer, now: Date) -> some View {
        let ringing = timer.endsAt <= now
        return HStack(spacing: 10) {
            Image(systemName: ringing ? "bell.fill" : "timer")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Color.orange)
            if ringing {
                Text("Ringing").font(.system(size: 14, weight: .semibold))
            } else {
                Text(timerInterval: now...timer.endsAt, countsDown: true)
                    .font(.system(size: 16, weight: .semibold).monospacedDigit())
            }
            Text(verbatim: timer.label)
                .font(.system(size: 14))
                .foregroundStyle(Color.secondary)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button(ringing ? "Stop" : "Cancel") {
                center.stop([timer.id])
                Haptics.selection()
            }
            .font(.system(size: 14, weight: .semibold))
            .frame(minHeight: 32)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 4)
        .glassCapsule()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("phone-timer")
    }
}
