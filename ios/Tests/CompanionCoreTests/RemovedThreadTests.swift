import Foundation
import XCTest
@testable import CompanionCore

/// A thread the computer answers "no such conversation" for was removed
/// there. The phone drops it instead of showing that as an error.
final class RemovedThreadTests: XCTestCase {
    func testOnlyTheServersNoSuchConversationMeansRemoved() {
        XCTAssertTrue(APIError.status(code: 404, message: "no such conversation").meansConversationRemoved)
        // An unknown scrollback cursor on a live thread is a real error.
        XCTAssertFalse(APIError.status(code: 404, message: "no such message").meansConversationRemoved)
        XCTAssertFalse(APIError.status(code: 404, message: nil).meansConversationRemoved)
        XCTAssertFalse(APIError.status(code: 500, message: "no such conversation").meansConversationRemoved)
        XCTAssertFalse(APIError.transport("offline").meansConversationRemoved)
    }

    func testForgettingABackgroundTaskDropsItAndItsTranscript() throws {
        var state = try hydrated()
        state.forgetRemovedThread("t-old")
        let bot = try XCTUnwrap(state.bot("b1"))
        XCTAssertEqual(bot.tasks?.map(\.threadId), ["t-main"])
        XCTAssertEqual(bot.threadId, "t-main")
        XCTAssertNil(state.messages["t-old"])
        XCTAssertFalse(state.hasLoadedPage(forThread: "t-old"))
        XCTAssertNil(state.bot(forThread: "t-old"), "Nothing may still resolve the removed thread.")
        XCTAssertTrue(crossBotAttentionThreads(state.bots).allSatisfy { $0.task.threadId != "t-old" },
                      "Ready for you must stop offering it.")
    }

    func testForgettingTheSelectedThreadMovesTheBotToItsOpeningThread() throws {
        var state = try hydrated()
        state.forgetRemovedThread("t-main")
        let bot = try XCTUnwrap(state.bot("b1"))
        XCTAssertEqual(bot.tasks?.map(\.threadId), ["t-old"])
        XCTAssertEqual(bot.threadId, "t-old")
        XCTAssertNil(state.messages["t-main"])
    }

    func testForgettingARoomsLastThreadRemovesTheRoom() throws {
        var state = try hydrated()
        XCTAssertEqual(state.rooms.map(\.id), ["g1", "g2"])
        state.forgetRemovedThread("t-room")
        XCTAssertEqual(state.rooms.map(\.id), ["g2"])
        XCTAssertNil(state.messages["t-room"])
        XCTAssertEqual(state.bots.count, 1, "Bots are untouched by a room's thread going.")
    }

    func testForgettingARoomsSelectedTaskMovesItToTheNextOne() throws {
        var state = try hydrated()
        state.forgetRemovedThread("t-r1")
        let room = try XCTUnwrap(state.rooms.first { $0.id == "g2" })
        XCTAssertEqual(room.threadId, "t-r2")
        XCTAssertEqual(room.tasks?.map(\.threadId), ["t-r2"])
    }

    func testForgettingAnUnknownThreadChangesNothing() throws {
        var state = try hydrated()
        let before = state.bots
        state.forgetRemovedThread("t-never")
        XCTAssertEqual(state.bots, before)
        XCTAssertEqual(state.rooms.map(\.threadId), ["t-room", "t-r1"])
    }

    private func hydrated() throws -> CompanionState {
        let json = #"""
        {"bots":[{
          "id":"b1","threadId":"t-main","name":"Scout","title":"","description":"",
          "notifications":true,"color":"green","unread":true,
          "modelSelection":{"instanceId":"i1","model":"m1"},"createdAt":1,
          "tasks":[
            {"threadId":"t-main","title":"Main","createdAt":2,"usedAt":2},
            {"threadId":"t-old","title":"Old","createdAt":1,"usedAt":1,"unread":true}
          ],
          "messages":[{"id":"m1","role":"user","kind":"text","at":1,"text":"hi"}]
        }],"groups":[{
          "id":"g1","threadId":"t-room","name":"Room","memberIds":["b1"],
          "defaultResponder":{"kind":"first"},"bulletin":"","unread":false,"createdAt":1,
          "messages":[]
        },{
          "id":"g2","threadId":"t-r1","name":"Channel","memberIds":["b1"],
          "defaultResponder":{"kind":"first"},"bulletin":"","unread":false,"createdAt":1,
          "tasks":[{"threadId":"t-r1","title":"One","createdAt":1},{"threadId":"t-r2","title":"Two","createdAt":2}],
          "messages":[]
        }]}
        """#
        var state = CompanionState()
        state.hydrate(try JSONDecoder().decode(Fleet.self, from: Data(json.utf8)))
        state.merge(ThreadPage(messages: [], hasMore: false), intoThread: "t-old")
        return state
    }
}
