import XCTest
@testable import CompanionCore

private final class MemoryStore: PocketChibiIdentityStore {
    struct Locked: Error {}
    var value: PocketChibiLinkIdentity?
    var locked = false
    func load() throws -> PocketChibiLinkIdentity? { if locked { throw Locked() }; return value }
    func save(_ identity: PocketChibiLinkIdentity) throws { if locked { throw Locked() }; value = identity }
    func remove() -> Bool { value = nil; return true }
}

final class PocketChibiLinkTests: XCTestCase {
    func testRecordsSplitAndJoinedAnywhere() throws {
        let records: [PocketChibiRecord] = [.control(Data("{}".utf8)), .audio(Data((0..<200).map { UInt8($0) })), .control(Data(count: 4096)), .audio(Data())]
        let stream = try records.reduce(Data()) { try $0 + XCTUnwrap($1.encoded) }
        XCTAssertEqual(records[0].encoded, Data([1, 2, 0, 0x7b, 0x7d]))
        for size in [1, 2, 3, 7, 500, stream.count] {
            var reader = PocketChibiRecordReader(), output: [PocketChibiRecord] = []
            for start in stride(from: 0, to: stream.count, by: size) { output += try reader.add(stream[start..<min(start + size, stream.count)]) }
            XCTAssertEqual(output, records, "\(size) bytes at a time")
        }
    }

    func testOversizeClosesBeforeThePayloadArrives() {
        XCTAssertNil(PocketChibiRecord.audio(Data(count: 4097)).encoded)
        var reader = PocketChibiRecordReader()
        XCTAssertThrowsError(try reader.add(Data([1, 0x01, 0x10])))
    }

    func testUnknownChannelIsSkipped() throws {
        var reader = PocketChibiRecordReader()
        XCTAssertEqual(try reader.add(Data([9, 1, 0, 5, 1, 1, 0, 65])), [.control(Data([65]))])
    }

    func testIdentityLivesExactlyAsLongAsThePairing() throws {
        let store = MemoryStore(), keeper = PocketChibiIdentityKeeper(store: store)
        XCTAssertNil(try keeper.existing())
        let first = try XCTUnwrap(keeper.beginPairing())
        XCTAssertEqual(first.key.count, 32)
        XCTAssertNotNil(UUID(uuidString: first.id))
        XCTAssertEqual(try keeper.current(), first, "a reconnect reuses it")
        let second = try XCTUnwrap(keeper.beginPairing())
        XCTAssertNotEqual(first.key, second.key)
        XCTAssertNotEqual(first.id, second.id)
        store.locked = true
        XCTAssertThrowsError(try keeper.current(), "a locked Keychain is not a missing identity")
        store.locked = false
        XCTAssertEqual(try keeper.current(), second)
        XCTAssertTrue(keeper.endPairing())
        XCTAssertNil(try keeper.existing())
    }

    func testNoRandomBytesMeansNoIdentity() throws {
        let store = MemoryStore()
        XCTAssertNil(try PocketChibiIdentityKeeper(store: store, make: { nil }).current())
        XCTAssertNil(store.value)
    }

    func testBluetoothAlwaysWins() {
        var links = PocketChibiLinkPreference()
        XCTAssertNil(links.active)
        XCTAssertTrue(links.set(.lan, up: true))
        XCTAssertEqual(links.active, .lan)
        XCTAssertTrue(links.set(.bluetooth, up: true), "taking over ends the turn")
        XCTAssertEqual(links.active, .bluetooth)
        XCTAssertFalse(links.set(.lan, up: false), "losing the spare link does not")
        XCTAssertFalse(links.set(.lan, up: true))
        XCTAssertTrue(links.set(.bluetooth, up: false))
        XCTAssertEqual(links.active, .lan)
    }

    func testANewThreadCanBeAddedWithoutChangingWhatIsOnScreen() {
        var workspace = PhoneWorkspace()
        let open = workspace.create()
        workspace.create(title: "Pocket Chibi", select: false)
        XCTAssertEqual(workspace.selectedID, open.id)
        XCTAssertEqual(workspace.threads.count, 2)
    }
}
