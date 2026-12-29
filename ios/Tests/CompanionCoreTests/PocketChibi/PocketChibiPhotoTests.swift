import CryptoKit
import XCTest
@testable import CompanionCore

final class PocketChibiPhotoTests: XCTestCase {
    private let jpeg = Data([0xFF, 0xD8]) + Data((0..<40_000).map { UInt8(truncatingIfNeeded: $0 &* 31) })
    private func offer(_ data: Data, id: UInt16 = 7) -> PocketChibiPhotoOffer {
        .init(id: id, bytes: data.count, width: 1280, height: 720, sha256: Data(SHA256.hash(data: data)))
    }
    private func packet(_ offset: Int, _ bytes: Data) -> Data { withUnsafeBytes(of: UInt32(offset).littleEndian) { Data($0) } + bytes }

    /// A device that sends only what is welcome, and loses the packets in `lost` once.
    private func send(_ data: Data, lost: Set<Int> = []) -> (Data?, reports: [PocketChibiPhotoReport]) {
        var transfer = PocketChibiPhotoTransfer(offer(data)), lost = lost
        var reports = [transfer.start()], next = 0, upto = 0, handled = 0
        while true {
            while handled < reports.count {
                guard case let .receiving(limit, from) = reports[handled] else { return (nil, reports) }
                upto = limit; if let from { next = from }
                handled += 1
            }
            guard next < upto else { reports.append(transfer.ask()); if reports.count > 100 { return (nil, reports) }; continue }
            let end = min(next + 508, upto), start = next
            next = end
            if lost.remove(start) != nil { continue }
            switch transfer.receive(packet(start, data[start..<end])) {
            case .none: break
            case let .report(report): reports.append(report)
            case let .arrived(whole): return (whole, reports)
            }
        }
    }

    func testAPictureArrivesWhole() {
        let (whole, reports) = send(jpeg)
        XCTAssertEqual(whole, jpeg)
        XCTAssertEqual(reports.first, .receiving(upto: 16 * 1024, from: 0))
        XCTAssertLessThan(reports.count, 8)
    }

    func testLostBytesAreAskedForAgain() {
        let (whole, reports) = send(jpeg, lost: [0, 508 * 5, 508 * 30])
        XCTAssertEqual(whole, jpeg)
        XCTAssertTrue(reports.contains(.receiving(upto: 508 * 5 + 16 * 1024, from: 508 * 5)))
    }

    func testAGapIsAskedForOnce() {
        var transfer = PocketChibiPhotoTransfer(offer(jpeg))
        _ = transfer.start()
        XCTAssertEqual(transfer.receive(packet(0, jpeg.prefix(100))), .none)
        XCTAssertEqual(transfer.receive(packet(200, Data([1]))), .report(.receiving(upto: 100 + 16 * 1024, from: 100)))
        XCTAssertEqual(transfer.receive(packet(201, Data([1]))), .none)
        // Part known, part new.
        XCTAssertEqual(transfer.receive(packet(50, jpeg[50..<150])), .none)
        XCTAssertEqual(transfer.received, 150)
    }

    func testDamagedAndWrongPicturesAreRefused() {
        var other = jpeg; other[500] ^= 1
        var transfer = PocketChibiPhotoTransfer(offer(jpeg))
        XCTAssertEqual(transfer.receive(packet(0, other)), .report(.failed(.damaged)))
        let text = Data("not a picture".utf8)
        transfer = PocketChibiPhotoTransfer(offer(text))
        XCTAssertEqual(transfer.receive(packet(0, text)), .report(.failed(.damaged)))
        transfer = PocketChibiPhotoTransfer(offer(jpeg))
        XCTAssertEqual(transfer.receive(packet(0, jpeg + [0])), .report(.failed(.damaged)))
        XCTAssertEqual(PocketChibiPhotoTransfer.problem(.init(id: 1, bytes: 600_000, width: 1, height: 1, sha256: Data(count: 32))), .tooLarge)
        XCTAssertEqual(PocketChibiPhotoTransfer.problem(.init(id: 1, bytes: 0, width: 1, height: 1, sha256: Data(count: 32))), .damaged)
        XCTAssertNil(PocketChibiPhotoTransfer.problem(offer(jpeg)))
    }

    func testMessages() throws {
        let hash = Data(repeating: 1, count: 32)
        let json = #"{"t":"photo","id":65535,"bytes":30000,"width":1280,"height":720,"sha256":"\#(hash.base64EncodedString())"}"#
        XCTAssertEqual(PocketChibiDeviceMessage.decode(Data(json.utf8)), .photo(.init(id: 65535, bytes: 30000, width: 1280, height: 720, sha256: hash)))
        XCTAssertEqual(PocketChibiDeviceMessage.decode(Data(#"{"t":"photo_cancel","id":3}"#.utf8)), .photoCancel(id: 3))
        XCTAssertNil(PocketChibiDeviceMessage.decode(Data(#"{"t":"photo","id":3}"#.utf8)))
        XCTAssertEqual(PocketChibiDeviceMessage.decode(Data(#"{"t":"timer_stop","id":"3"}"#.utf8)), .timerStop(id: "3"))
        func text(_ report: PocketChibiPhotoReport) -> String { String(decoding: PocketChibiPhoneMessage.photo(id: 9, report).encoded()[0], as: UTF8.self) }
        XCTAssertEqual(text(.receiving(upto: 5, from: nil)), #"{"id":9,"state":"receiving","t":"photo","upto":5}"#)
        XCTAssertEqual(text(.receiving(upto: 5, from: 0)), #"{"from":0,"id":9,"state":"receiving","t":"photo","upto":5}"#)
        XCTAssertEqual(text(.saved), #"{"id":9,"state":"saved","t":"photo"}"#)
        XCTAssertEqual(text(.failed(.tooLarge)), #"{"id":9,"reason":"too_large","state":"failed","t":"photo"}"#)
    }
}
