import EventKit
import SwiftUI
import CompanionCore

/// The iPhone's own Calendar, for Chibi. Events are read when asked for and not kept, and added when asked.
@MainActor @Observable
final class PhoneCalendarAccess {
    private(set) var status = EKEventStore.authorizationStatus(for: .event)
    @ObservationIgnored private var store = EKEventStore()

    var allowed: Bool { status == .fullAccess }
    /// Whether iOS will still show its question. After a no, only iOS Settings can change it.
    var canAsk: Bool { status == .notDetermined || status == .writeOnly }

    func refresh() { status = EKEventStore.authorizationStatus(for: .event) }

    func ask() async {
        _ = try? await store.requestFullAccessToEvents()
        // A store made before the yes can stay empty.
        store = EKEventStore()
        refresh()
        trace("calendar access=\(allowed)")
    }

    /// One set per question, so an event is added once and only a few at a time.
    func tools(for policy: PhoneToolPolicy) -> [PhoneLocalTool] {
        var added: [PhoneCalendar.NewEvent] = []
        return [
            .init(tool: PhoneCalendar.tool(), progress: String(localized: "Checking your calendar")) { arguments in
                await self.withAccess(policy) { try await self.events(arguments) }
            },
            .init(tool: PhoneCalendar.addTool(), progress: String(localized: "Adding to your calendar")) { arguments in
                await self.withAccess(policy) {
                    let event = try PhoneCalendar.newEvent(arguments)
                    guard !added.contains(event) else { return "Already added for this question. Nothing more was added." }
                    guard added.count < PhoneCalendar.mostNew else { return "Not added. At most \(PhoneCalendar.mostNew) events can be added for one question. Tell the person which ones are missing." }
                    let answer = try self.add(event)
                    added.append(event)
                    return answer
                }
            },
        ]
    }

    private func withAccess(_ policy: PhoneToolPolicy, _ work: () async throws -> String) async -> String {
        refresh()
        if !allowed {
            guard canAsk else { return "The person has not allowed calendar access. They can turn it on in Atomic: Settings, Skills & tools, Calendar." }
            guard UIApplication.shared.applicationState == .active else {
                return "Atomic needs a one-time OK to use the calendar. Tell the person to open Atomic on their iPhone and ask again."
            }
            if policy == .pocketChibi {
                // Pocket Chibi can't wait for a tap on another screen.
                Task { await ask() }
                return "The iPhone is now asking for calendar access. Tell the person to tap Allow Full Access there, then ask again."
            }
            await ask()
            guard allowed else { return "The person did not allow calendar access." }
        }
        do { return try await work() }
        catch { return (error as? PhoneCalendar.Invalid)?.message ?? "The calendar refused: \(error.localizedDescription)" }
    }

    private func events(_ arguments: [String: PhoneToolJSON]) async throws -> String {
        let request = try PhoneCalendar.request(arguments)
        let store = store
        let (events, calendars) = await Task.detached {
            let found = store.events(matching: store.predicateForEvents(withStart: request.days.start, end: request.days.end, calendars: nil))
            return (found.filter { $0.status != .canceled }.map(PhoneCalendar.Event.init), store.calendars(for: .event).count)
        }.value
        trace("calendar events=\(events.count) calendars=\(calendars)")
        return PhoneCalendar.answer(events, to: request, calendars: calendars)
    }

    private func add(_ new: PhoneCalendar.NewEvent) throws -> String {
        let writable = store.calendars(for: .event).filter(\.allowsContentModifications)
        let target: EKCalendar
        if let name = new.calendar {
            let named = writable.filter { $0.title.localizedCaseInsensitiveCompare(name) == .orderedSame }
            guard named.count == 1 else {
                let names = Set(writable.map(\.title)).sorted().joined(separator: ", ")
                return named.isEmpty ? "Not added. No calendar called \(name) can take new events. These can: \(names)."
                    : "Not added. Several calendars are called \(name). Leave the calendar out to use the iPhone's default."
            }
            target = named[0]
        } else {
            guard let usual = store.defaultCalendarForNewEvents else { return "Not added. The iPhone's Calendar app has no calendar that takes new events." }
            target = usual
        }
        // Asking again after an unclear answer must not leave two of the same event.
        let near = store.predicateForEvents(withStart: new.start, end: new.start.addingTimeInterval(60), calendars: nil)
        if let same = store.events(matching: near).first(where: { $0.title == new.title && $0.startDate == new.start && $0.isAllDay == new.allDay }) {
            return "Not added, because the same event is already in the calendar \(same.calendar?.title ?? "")."
        }
        let event = EKEvent(eventStore: store)
        event.calendar = target
        event.title = new.title
        event.isAllDay = new.allDay
        event.startDate = new.start
        event.endDate = new.end
        event.location = new.location
        event.notes = new.notes
        try store.save(event, span: .thisEvent, commit: true)
        trace("calendar added")
        return PhoneCalendar.added(.init(event))
    }
}

private extension PhoneCalendar.Event {
    init(_ event: EKEvent) {
        let guests = (event.attendees ?? []).filter { $0.participantType != .room && $0.participantType != .resource }
        self.init(title: event.title ?? "", start: event.startDate, end: event.endDate, allDay: event.isAllDay,
                  calendar: event.calendar?.title ?? "", location: event.location,
                  people: guests.filter { !$0.isCurrentUser }.compactMap(\.name),
                  declined: guests.contains { $0.isCurrentUser && $0.participantStatus == .declined })
    }
}

struct PhoneCalendarSection: View {
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    let calendar: PhoneCalendarAccess

    var body: some View {
        Section {
            if calendar.allowed {
                LabeledContent("Calendar access", value: String(localized: "On"))
            } else {
                Button("Turn on calendar access") {
                    if calendar.canAsk { Task { await calendar.ask() } }
                    else if let settings = URL(string: UIApplication.openSettingsURLString) { openURL(settings) }
                }
                .accessibilityIdentifier("phone-calendar-access")
            }
        } header: { Text("Calendar") } footer: {
            Text("Chibi can look up events from every account in this iPhone's Calendar app, and adds new ones right away when you ask, here and on Pocket Chibi. It can't change or delete events. The events it looks up go to the AI model that answers you.")
        }
        .onChange(of: scenePhase, initial: true) { calendar.refresh() }
    }
}
