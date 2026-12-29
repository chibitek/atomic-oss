import CryptoKit
import XCTest
@testable import CompanionCore

final class GlassesLinkTests: XCTestCase {
    private func golden(_ name: String) throws -> [[Data]] {
        let url = try XCTUnwrap(Bundle.module.url(forResource: "Fixtures/glasses-link", withExtension: "txt"))
        return try String(contentsOf: url, encoding: .utf8).split(separator: "\n").map { $0.split(separator: " ") }.filter { $0[0] == name }
            .map { $0.dropFirst().map { hex in
                let digits = Array(hex.utf8).map { $0 < 58 ? $0 - 48 : $0 - 87 }
                return Data(stride(from: 0, to: digits.count, by: 2).map { digits[$0] << 4 | digits[$0 + 1] })
            } }
    }
    private func bytes(_ key: SymmetricKey) -> Data { key.withUnsafeBytes { Data($0) } }

    func testPairingMatchesTheGlasses() throws {
        let g = try golden("pair")[0]
        var link = SecureLink(key: try .init(rawRepresentation: g[0]), nonce: g[1])
        XCTAssertEqual(try link.received(g[2]), [.hello(glasses: Data(1...8), pairing: true)])
        XCTAssertThrowsError(try link.resume(root: .init(size: .bits256)))
        XCTAssertEqual(try link.pair(), [.send(g[3])])
        XCTAssertEqual(try link.received(g[4]), [.code(String(decoding: g[5], as: UTF8.self))])
        XCTAssertNil(link.send(.control, Data()), "nothing is sent before the person confirms")
        let confirmed = try XCTUnwrap(link.confirm())
        XCTAssertEqual(confirmed.event, .send(g[6]))
        XCTAssertEqual(bytes(confirmed.root), g[7])
        XCTAssertFalse(link.isOpen)
        XCTAssertEqual(try link.received(g[8]), [.open, .message(.control, Data("{}".utf8))])
    }

    func testReconnectingMatchesTheGlasses() throws {
        let g = try golden("resume")[0]
        var link = SecureLink(key: try .init(rawRepresentation: g[0]), nonce: Data(count: 16))
        for byte in g[2].dropLast() { XCTAssertEqual(try link.received(Data([byte])), []) }
        XCTAssertEqual(try link.received(g[2].suffix(1)), [.hello(glasses: Data(1...8), pairing: false)])
        XCTAssertThrowsError(try link.pair())
        XCTAssertEqual(try link.resume(root: .init(data: g[1])), [.send(g[3])])
        XCTAssertEqual(try link.received(g[4]), [.open])
        let large = Data((0..<4096).map { UInt8(truncatingIfNeeded: $0 * 7) })
        guard case let .send(first)? = link.send(.size, Data([0, 2])), case let .send(second)? = link.send(.audio, large) else { return XCTFail() }
        XCTAssertEqual(first + second, g[5])
        var events: [SecureLink.Event] = [], at = 0
        while at < g[6].count { events += try link.received(g[6].dropFirst(at).prefix(20)); at += 20 }
        XCTAssertEqual(events, [.message(.photo, large), .message(.audio, Data([9]))])
    }

    func testRefusals() throws {
        let g = try golden("resume")[0], p = try golden("pair")[0]
        var other = SecureLink(key: try .init(rawRepresentation: g[0]), nonce: Data(count: 16))
        _ = try other.received(g[2])
        _ = try other.resume(root: .init(size: .bits256))
        XCTAssertThrowsError(try other.received(g[4]), "glasses without our key")

        var changed = SecureLink(key: try .init(rawRepresentation: g[0]), nonce: Data(count: 16))
        _ = try changed.received(g[2])
        _ = try changed.resume(root: .init(data: g[1]))
        _ = try changed.received(g[4])
        var damaged = g[6]; damaged[30] ^= 1
        XCTAssertThrowsError(try changed.received(damaged), "a changed record")

        var middle = SecureLink(key: try .init(rawRepresentation: p[0]), nonce: p[1])
        _ = try middle.received(p[2])
        _ = try middle.pair()
        var swapped = p[4]; swapped[80] ^= 1
        XCTAssertThrowsError(try middle.received(swapped), "a key that was not promised")
    }

    func testAudioMatchesTheGlasses() throws {
        var encoder = Adpcm()
        for g in try golden("audio") {
            // Speech arrives in parts of any size.
            let frames = encoder.encode(g[0].prefix(100)) + encoder.encode(Data(g[0].dropFirst(100)))
            XCTAssertEqual(frames, [g[1]])
            XCTAssertEqual(Adpcm.decode(g[1]), g[2])
        }
        XCTAssertEqual(encoder.finish(), [])
        XCTAssertEqual(encoder.encode(Data(count: 10)), [])
        XCTAssertEqual(encoder.finish().map(\.count), [Adpcm.frameBytes])
        XCTAssertEqual(Adpcm.decode(nil).count, 640)
    }
}
