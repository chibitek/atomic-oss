import XCTest
@testable import CompanionCore

final class PhoneCalendarTests: XCTestCase {
    private var calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/New_York")!
        return calendar
    }()
    private func at(_ day: Int, _ hour: Int = 0, _ minute: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
    }

    func testDaysDefaultToTodayAndIncludeTheLastDay() throws {
        let now = at(24, 9)
        XCTAssertEqual(try PhoneCalendar.request([:], now: now, calendar: calendar).days, DateInterval(start: at(24), end: at(25)))
        let week = try PhoneCalendar.request(["from": .string("2026-12-28"), "to": .string("2026-12-30T23:59:00"), "search": .string(" ")], now: now, calendar: calendar)
        XCTAssertEqual(week.days, DateInterval(start: at(28), end: at(31)))
        XCTAssertNil(week.search)
    }

    func testRefusesDaysItCannotRead() {
        for arguments: [String: PhoneToolJSON] in [
            ["from": .string("tomorrow")], ["from": .string("2026-02-30")],
            ["from": .string("2026-12-24"), "to": .string("2026-12-23")],
            ["from": .string("2026-01-01"), "to": .string("2026-12-31")],
        ] {
            XCTAssertThrowsError(try PhoneCalendar.request(arguments, now: at(24), calendar: calendar))
        }
    }

    func testListsEventsInOrderWithWhatMatters() throws {
        let request = try PhoneCalendar.request(["to": .string("2026-12-25")], now: at(24), calendar: calendar)
        let text = PhoneCalendar.answer([
            .init(title: "Holiday", start: at(25), end: at(25, 23, 59), allDay: true, calendar: "Home"),
            .init(title: "Budget\nreview", start: at(24, 14), end: at(24, 15, 30), allDay: false, calendar: "Work", location: "Room 2", people: ["Ana", "Bo"], declined: true),
        ], to: request, calendars: 2, calendar: calendar)
        XCTAssertEqual(text, """
        Events for Thursday, December 24, 2026 to Friday, December 25, 2026, in America/New_York time:
        - Thursday, December 24, 2026, 2:00 PM to 3:30 PM: Budget review [Work], at Room 2, with Ana, Bo (they declined this)
        - Friday, December 25, 2026, all day: Holiday [Home]
        """)
    }

    func testSearchLooksAtTitlePlaceAndPeople() throws {
        let request = try PhoneCalendar.request(["search": .string("ana review")], now: at(24), calendar: calendar)
        let events: [PhoneCalendar.Event] = [
            .init(title: "Review", start: at(24, 9), end: at(24, 10), allDay: false, calendar: "Work", people: ["Ana"]),
            .init(title: "Lunch", start: at(24, 12), end: at(24, 13), allDay: false, calendar: "Work", people: ["Ana"]),
        ]
        let text = PhoneCalendar.answer(events, to: request, calendars: 1, calendar: calendar)
        XCTAssertTrue(text.contains("Review"))
        XCTAssertFalse(text.contains("Lunch"))
    }

    func testAnEmptyDayIsNotTheSameAsNoCalendars() throws {
        let request = try PhoneCalendar.request([:], now: at(24), calendar: calendar)
        XCTAssertTrue(PhoneCalendar.answer([], to: request, calendars: 3, calendar: calendar).hasPrefix("No events for Thursday"))
        XCTAssertTrue(PhoneCalendar.answer([], to: request, calendars: 0, calendar: calendar).contains("has no calendars"))
    }

    func testSaysWhenEventsAreLeftOut() throws {
        let request = try PhoneCalendar.request([:], now: at(24), calendar: calendar)
        let events = (0..<103).map { PhoneCalendar.Event(title: "E\($0)", start: at(24, 9), end: at(24, 10), allDay: false, calendar: "Work") }
        XCTAssertTrue(PhoneCalendar.answer(events, to: request, calendars: 1, calendar: calendar).hasSuffix("3 more not shown. Ask for fewer days."))
    }

    func testNewEventsLastAnHourUnlessToldOtherwise() throws {
        let event = try PhoneCalendar.newEvent(["title": .string(" Dentist "), "start": .string("2026-12-28T14:30")], calendar: calendar)
        XCTAssertEqual(event.title, "Dentist")
        XCTAssertEqual(event.start, at(28, 14, 30))
        XCTAssertEqual(event.end, at(28, 15, 30))
        XCTAssertFalse(event.allDay)
        XCTAssertNil(event.calendar)
        let long = try PhoneCalendar.newEvent(["title": .string("Trip"), "start": .string("2026-12-28T22:00:00"), "end": .string("2026-12-29T01:00")], calendar: calendar)
        XCTAssertEqual(long.end, at(29, 1))
    }

    func testADayWithoutATimeIsAllDay() throws {
        let day = try PhoneCalendar.newEvent(["title": .string("Off"), "start": .string("2026-12-28")], calendar: calendar)
        XCTAssertTrue(day.allDay)
        XCTAssertEqual(day.end, at(28))
        XCTAssertEqual(try PhoneCalendar.newEvent(["title": .string("Off"), "start": .string("2026-12-28"), "end": .string("2026-12-30")], calendar: calendar).end, at(30))
    }

    func testRefusesNewEventsItCannotPlace() {
        for (title, start, end) in [
            ("", "2026-12-28T14:00", nil), ("A", "", nil), ("A", "tomorrow at 2", nil), ("A", "2026-12-28T25:00", nil),
            ("A", "2026-12-28T14:00Z", nil), ("A", "2026-12-28T14:00-05:00", nil), ("A", "2026-12-28T14", nil),
            ("A", "2026-12-28T14:00", "2026-12-28T13:00"), ("A", "2026-12-28T14:00", "2026-12-29"),
        ] as [(String, String, String?)] {
            var arguments: [String: PhoneToolJSON] = ["title": .string(title), "start": .string(start)]
            arguments["end"] = end.map { .string($0) }
            XCTAssertThrowsError(try PhoneCalendar.newEvent(arguments, calendar: calendar), "\(start) \(end ?? "")")
        }
    }

    func testReadsBackWhatWasSaved() {
        XCTAssertEqual(PhoneCalendar.added(.init(title: "Dentist", start: at(28, 14, 30), end: at(28, 15, 30), allDay: false, calendar: "Home"), calendar: calendar),
                       "Added:\n- Monday, December 28, 2026, 2:30 PM to 3:30 PM: Dentist [Home]")
    }
}
