import CompanionCore
import EventKit
import UIKit

/// Adds to the iPhone's own Reminders app, in its default list. Nothing is read.
@MainActor
enum PhoneReminders {
    static var refused: Bool {
        let status = EKEventStore.authorizationStatus(for: .reminder)
        return status != .notDetermined && status != .fullAccess
    }

    static func add(_ title: String, at: Date?, waits: Bool) async -> String {
        var store = EKEventStore()
        if EKEventStore.authorizationStatus(for: .reminder) == .notDetermined {
            guard UIApplication.shared.applicationState == .active else {
                return String(localized: "Not added yet. Open Atomic on your iPhone and ask again, so iOS can ask about Reminders.")
            }
            guard waits else {
                Task { _ = try? await EKEventStore().requestFullAccessToReminders() }
                return String(localized: "Not added yet. Tap Allow on your iPhone, then ask again.")
            }
            _ = try? await store.requestFullAccessToReminders()
            // A store made before the yes can stay empty.
            store = EKEventStore()
        }
        guard EKEventStore.authorizationStatus(for: .reminder) == .fullAccess else {
            return String(localized: "Not added. Turn on Reminders for Atomic in iOS Settings, Privacy & Security, Reminders.")
        }
        guard let list = store.defaultCalendarForNewReminders() else {
            return String(localized: "Not added. The Reminders app has no list that takes new reminders.")
        }
        let reminder = EKReminder(eventStore: store)
        reminder.calendar = list
        reminder.title = title
        if let at {
            reminder.dueDateComponents = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: at)
            reminder.addAlarm(EKAlarm(absoluteDate: at))
        }
        do { try store.save(reminder, commit: true) }
        catch { return String(localized: "Not added. Reminders said: \(error.localizedDescription)") }
        return PhoneTimerReply.reminded(title, at: at, now: .now)
    }
}
