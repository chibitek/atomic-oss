import Foundation
import XCTest
@testable import CompanionCore

final class PinOrderTests: XCTestCase {
    func testMovesAPinOnePlaceAndNeverMovesChibiOrPastTheEnds() {
        let state = pinnedState()
        XCTAssertEqual(state.movablePins.map(\.id), ["early", "room", "late"])
        XCTAssertEqual(state.pinOrder(moving: "room", by: -1), [ref(.room, "room"), ref(.bot, "early"), ref(.bot, "late")])
        XCTAssertEqual(state.pinOrder(moving: "room", by: 1), [ref(.bot, "early"), ref(.bot, "late"), ref(.room, "room")])
        XCTAssertNil(state.pinOrder(moving: "early", by: -1))
        XCTAssertNil(state.pinOrder(moving: "late", by: 1))
        XCTAssertNil(state.pinOrder(moving: "chibi", by: 1))
        XCTAssertNil(state.pinOrder(moving: "plain", by: 1))
    }

    func testTheServersStampsReorderTheRowChibiStillFirst() throws {
        var state = pinnedState()
        let answer = Data(#"{"pins":[{"kind":"bot","id":"late","pinnedAt":100},{"kind":"room","id":"room","pinnedAt":150},{"kind":"bot","id":"early","pinnedAt":200},{"kind":"bot","id":"gone"}]}"#.utf8)
        let pins = try JSONDecoder().decode(PinOrderResponse.self, from: answer).pins
        XCTAssertEqual(pins.last, PinStamp(kind: .bot, id: "gone", pinnedAt: nil))
        state.applyPinStamps(pins)
        XCTAssertEqual(state.homeRoster().pinned.map(\.id), ["chibi", "late", "room", "early"])
    }

    func testTheRequestBodyIsKindAndId() throws {
        let body = try JSONEncoder().encode(PinOrderBody(order: [ref(.room, "r"), ref(.bot, "b")]))
        let decoded = try JSONSerialization.jsonObject(with: body) as? [String: [[String: String]]]
        XCTAssertEqual(decoded?["order"], [["kind": "room", "id": "r"], ["kind": "bot", "id": "b"]])
    }

    private func ref(_ kind: PinRef.Kind, _ id: String) -> PinRef { PinRef(kind: kind, id: id) }

    private func pinnedState() -> CompanionState {
        var chibi = bot("chibi", "Chibi")
        chibi.chiefOfStaff = true
        var early = bot("early", "Zed")
        early.pinned = true
        early.pinnedAt = 100
        var late = bot("late", "Ann")
        late.pinned = true
        late.pinnedAt = 200
        var pinnedRoom = Room(
            id: "room", threadId: "room-thread", name: "Crew", memberIds: [],
            defaultResponder: GroupResponder(kind: "all"), bulletin: "", unread: false, createdAt: 1
        )
        pinnedRoom.pinned = true
        pinnedRoom.pinnedAt = 150
        var state = CompanionState()
        state.bots = [late, bot("plain", "Plain"), early, chibi]
        state.rooms = [pinnedRoom]
        return state
    }

    private func bot(_ id: String, _ name: String) -> Bot {
        Bot(
            id: id, threadId: "\(id)-0", name: name, title: name,
            description: "", notifications: true, color: "green", unread: false,
            modelSelection: ModelSelection(instanceId: "engine", model: "default"),
            createdAt: 0, tasks: [BotTask(threadId: "\(id)-0", title: "x", createdAt: 0)]
        )
    }
}
