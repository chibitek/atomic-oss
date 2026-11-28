import XCTest
@testable import CompanionCore

final class OutboxTests: XCTestCase {
    private struct Offline: Error {}

    func testPendingKeepsWritingOrderPerComputerAndThread() {
        var outbox = Outbox()
        outbox.enqueue("one", to: .bot(id: "b", threadId: "t1"), connectionID: "mac")
        outbox.enqueue("elsewhere", to: .bot(id: "b", threadId: "t1"), connectionID: "air")
        outbox.enqueue("two", to: .room(id: "r", threadId: "t2"), connectionID: "mac")
        outbox.enqueue("three", to: .bot(id: "b", threadId: "t1"), connectionID: "mac")
        XCTAssertEqual(outbox.pending(connectionID: "mac").map(\.text), ["one", "two", "three"])
        XCTAssertEqual(outbox.pending(connectionID: "mac", threadId: "t1").map(\.text), ["one", "three"])
        XCTAssertEqual(outbox.pending(connectionID: "air").map(\.text), ["elsewhere"])
        outbox.removeAll(connectionID: "mac")
        XCTAssertEqual(outbox.entries.map(\.text), ["elsewhere"])
    }

    func testDrainSendsInOrderAndStopsAtFirstFailure() async {
        var outbox = Outbox()
        for text in ["a", "b", "c", "d"] { outbox.enqueue(text, to: .bot(id: "b", threadId: "t"), connectionID: "mac") }
        var delivered: [String] = []
        let error = await Outbox.drain(outbox.pending(connectionID: "mac")) { entry in
            if entry.text == "c" { throw Offline() }
            delivered.append(entry.text)
        } sent: { entry in
            outbox.remove(id: entry.id)
        }
        XCTAssertNotNil(error)
        XCTAssertEqual(delivered, ["a", "b"])
        XCTAssertEqual(outbox.entries.map(\.text), ["c", "d"])

        let retry = await Outbox.drain(outbox.pending(connectionID: "mac")) { delivered.append($0.text) } sent: { outbox.remove(id: $0.id) }
        XCTAssertNil(retry)
        XCTAssertEqual(delivered, ["a", "b", "c", "d"])
        XCTAssertTrue(outbox.entries.isEmpty)
    }

    func testEntryIDIsAValidSendID() {
        let entry = OutboxEntry(connectionID: "mac", destination: .bot(id: "b", threadId: "t"), text: "x")
        XCTAssertTrue((16...80).contains(entry.id.utf8.count))
        XCTAssertTrue(entry.id.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" })
    }

    func testStoreRoundTripsAndKeepsOrder() throws {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent(UUID().uuidString)
            .appendingPathComponent("outbox.json")
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let store = OutboxStore(url: url)
        XCTAssertEqual(store.load(), Outbox())

        var outbox = Outbox()
        outbox.enqueue("first", to: .bot(id: "b", threadId: "t"), connectionID: "mac", at: Date(timeIntervalSince1970: 1))
        outbox.enqueue("second", to: .room(id: "r", threadId: "u"), connectionID: "mac", at: Date(timeIntervalSince1970: 2))
        try store.save(outbox)

        let loaded = OutboxStore(url: url).load()
        XCTAssertEqual(loaded, outbox)
        XCTAssertEqual(loaded.entries.map(\.destination), [.bot(id: "b", threadId: "t"), .room(id: "r", threadId: "u")])
    }

    func testCorruptFileLoadsEmpty() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: url) }
        try Data("not json".utf8).write(to: url)
        XCTAssertEqual(OutboxStore(url: url).load(), Outbox())
    }
}
