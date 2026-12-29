import XCTest
@testable import CompanionCore

final class PocketChibiDeviceListTests: XCTestCase {
    private let first = UUID(), second = UUID()

    func testTheOneDeviceOfAnOlderAtomicIsKept() throws {
        let old = PocketChibiDeviceList(saved: nil, single: first.uuidString)
        XCTAssertEqual(old.devices, [.init(slot: "", peripheral: first)])
        XCTAssertEqual(PocketChibiDeviceList(saved: nil, single: nil).devices, [])
        // Once there is a list, a forgotten device does not come back.
        var list = old
        list.forget("")
        XCTAssertEqual(PocketChibiDeviceList(saved: try XCTUnwrap(list.data), single: first.uuidString).devices, [])
    }

    func testDevicesComeAndGoWithoutEachOther() throws {
        var list = PocketChibiDeviceList(saved: nil, single: first.uuidString)
        list.paired(.init(slot: "b", peripheral: second, model: "bk7259"))
        XCTAssertTrue(list.knows(first) && list.knows(second) && !list.knows(UUID()))
        XCTAssertEqual(PocketChibiDeviceList(saved: try XCTUnwrap(list.data), single: nil), list)
        list.setName("  Desk  ", for: "")
        // Pairing the same slot again replaces it.
        let again = UUID()
        list.paired(.init(slot: "b", peripheral: again, model: "bk7259"))
        XCTAssertEqual(list.devices.map(\.peripheral), [first, again])
        list.forget("b")
        XCTAssertEqual(list.devices, [.init(slot: "", peripheral: first, name: "Desk")])
    }

    func testNames() {
        var list = PocketChibiDeviceList(saved: nil, single: first.uuidString)
        list.paired(.init(slot: "b", peripheral: second, model: "bk7259"))
        list.paired(.init(slot: "c", peripheral: UUID()))
        XCTAssertEqual(["", "b", "c"].map(list.title), ["Pocket Chibi", "Beken kit", "Pocket Chibi 2"])
        list.setName("Desk", for: "c")
        XCTAssertEqual(list.title("c"), "Desk")
        list.setName(" ", for: "c")
        XCTAssertEqual(list.title("c"), "Pocket Chibi 2")
        list.setModel("new", for: "c")
        XCTAssertEqual(list.title("c"), "Chibi device")
    }

    func testOnlyTheWaveshareDeviceIsOfferedTheBundledUpdate() {
        XCTAssertTrue(PocketChibiKnownDevice.takesBundledUpdate(model: nil))
        XCTAssertFalse(PocketChibiKnownDevice.takesBundledUpdate(model: "bk7259"))
        XCTAssertFalse(PocketChibiKnownDevice.takesBundledUpdate(model: PocketChibiKnownDevice.glasses))
        XCTAssertEqual(PocketChibiKnownDevice.kind(model: PocketChibiKnownDevice.glasses), "Glasses")
    }

    func testOneDeviceAnswersWhatTwoHear() {
        let now = ContinuousClock.now
        var first = PocketChibiFirstToHear()
        XCTAssertFalse(first.isTaken(for: "b", began: now))
        first.answers("a", began: now)
        XCTAssertTrue(first.isTaken(for: "b", began: now + .milliseconds(400)))
        XCTAssertTrue(first.isTaken(for: "b", began: now - .milliseconds(400)))
        XCTAssertFalse(first.isTaken(for: "a", began: now + .milliseconds(400)), "the same device goes on")
        XCTAssertFalse(first.isTaken(for: "b", began: now + .seconds(5)), "a later question")
    }
}
