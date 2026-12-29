import XCTest
@testable import CompanionCore

final class PocketChibiUpdateTests: XCTestCase {
    private func file(_ size: Int, version: String = "0.3.0") -> Data {
        var data = Data("PCU1".utf8)
        withUnsafeBytes(of: UInt32(size).littleEndian) { data.append(contentsOf: $0) }
        data.append(Data(version.utf8)); data.append(Data(count: 40 - data.count))
        data.append(Data(repeating: 9, count: 96))
        return data + Data((0..<size).map { UInt8($0 % 251) })
    }

    func testOnlyAWholeFileIsAccepted() throws {
        let good = try XCTUnwrap(PocketChibiUpdateFile(file(1000)))
        XCTAssertEqual(good.version, "0.3.0")
        XCTAssertEqual([good.header.count, good.software.count], [136, 1000])
        XCTAssertNil(PocketChibiUpdateFile(file(1000).dropLast()))
        XCTAssertNil(PocketChibiUpdateFile(Data("nope".utf8) + file(1000).dropFirst(4)))
        XCTAssertNil(PocketChibiUpdateFile(Data(count: 10)))
    }

    func testOnlyNewerSoftwareIsOffered() throws {
        let update = try XCTUnwrap(PocketChibiUpdateFile(file(10, version: "0.10.0")))
        XCTAssertTrue(update.isUpdate(for: "0.9.0"))
        XCTAssertFalse(update.isUpdate(for: "0.10.0"))
        XCTAssertFalse(update.isUpdate(for: "0.11.0"))
        XCTAssertFalse(update.isUpdate(for: "0.1.0"), "it can't receive updates yet")
        XCTAssertFalse(update.isUpdate(for: ""))
    }

    func testTheDeviceSetsThePaceAndGetsLostBytesAgain() throws {
        let update = try XCTUnwrap(PocketChibiUpdateFile(file(1000)))
        var transfer = PocketChibiUpdateTransfer(update)
        XCTAssertNil(transfer.nextPacket(limit: 104), "nothing before the device asks")
        transfer.receiving(upto: 250, from: nil)
        let packets = [transfer.nextPacket(limit: 104), transfer.nextPacket(limit: 104), transfer.nextPacket(limit: 104)].compactMap { $0 }
        XCTAssertEqual(packets.map(\.count), [104, 104, 54])
        XCTAssertEqual(Array(packets[1].prefix(4)), [100, 0, 0, 0])
        XCTAssertNil(transfer.nextPacket(limit: 104))
        transfer.receiving(upto: 250, from: 100)
        XCTAssertEqual(transfer.nextPacket(limit: 104), packets[1])
        transfer.receiving(upto: 5000, from: nil)
        var received = 200
        while let packet = transfer.nextPacket(limit: 512) { received += packet.count - 4 }
        XCTAssertEqual(received, 1000)
        XCTAssertEqual(transfer.progress, 1)
        XCTAssertNil(transfer.nextPacket(limit: 4))
    }

    func testMessages() throws {
        func decode(_ json: String) -> PocketChibiDeviceMessage? { .decode(Data(json.utf8)) }
        XCTAssertEqual(decode(#"{"t":"update","state":"receiving","upto":4096}"#), .update(.receiving(upto: 4096, from: nil)))
        XCTAssertEqual(decode(#"{"t":"update","state":"receiving","upto":4096,"from":12}"#), .update(.receiving(upto: 4096, from: 12)))
        XCTAssertEqual(decode(#"{"t":"update","state":"restarting"}"#), .update(.restarting))
        XCTAssertEqual(decode(#"{"t":"update","state":"failed","reason":"battery"}"#), .update(.failed(reason: "battery")))
        for bad in [#"{"t":"update"}"#, #"{"t":"update","state":"receiving"}"#, #"{"t":"update","state":"receiving","upto":-1}"#,
                    #"{"t":"update","state":"receiving","upto":9,"from":-1}"#] { XCTAssertNil(decode(bad), bad) }
        XCTAssertEqual(PocketChibiPhoneMessage.update(header: Data("ABC".utf8)).encoded(), [Data(#"{"header":"QUJD","t":"update"}"#.utf8)])
        XCTAssertEqual(PocketChibiPhoneMessage.updateCancel.encoded(), [Data(#"{"t":"update_cancel"}"#.utf8)])
        XCTAssertTrue(PocketChibiPhoneMessage.updateCancel.allowed(over: .lan))
    }
}
