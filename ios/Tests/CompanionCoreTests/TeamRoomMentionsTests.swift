import XCTest
@testable import CompanionCore

final class TeamRoomMentionsTests: XCTestCase {
    let names = ["Chibi · Alex", "Chibi · Jordan", "Chibi · 調査"]

    func testOwnerSelectionAndCompletion() {
        XCTAssertEqual(TeamRoomMentions.choices(in: "Hello @", names: names), names)
        XCTAssertEqual(TeamRoomMentions.choices(in: "@jor", names: names), [names[1]])
        XCTAssertEqual(TeamRoomMentions.inserting(names[1], into: "Hello @jor"), "Hello @Chibi · Jordan ")
        XCTAssertEqual(TeamRoomMentions.inserting(names[1], into: "Hello @jor "), "Hello @Chibi · Jordan ")
        XCTAssertEqual(TeamRoomMentions.choices(in: "@Chibi · Jordan ", names: names), [])
        XCTAssertEqual(TeamRoomMentions.choices(in: "@調", names: names), [names[2]])
    }

    func testEmailsAndEarlierLinesAreNotQueries() {
        XCTAssertEqual(TeamRoomMentions.choices(in: "alex@example.com", names: names), [])
        XCTAssertEqual(TeamRoomMentions.choices(in: "@Chibi\nmessage", names: names), [])
        XCTAssertEqual(TeamRoomMentions.inserting(names[0], into: "Hello"), "Hello @Chibi · Alex ")
        XCTAssertEqual(TeamRoomMentions.inserting(names[1], into: "@Chibi · Alex review this"), "@Chibi · Alex review this @Chibi · Jordan ")
    }
}
