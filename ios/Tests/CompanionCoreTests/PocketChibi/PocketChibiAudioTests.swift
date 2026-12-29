import XCTest
@testable import CompanionCore

final class PocketChibiAudioTests: XCTestCase {
    private func frame(_ byte: UInt8, _ count: Int = 40) -> Data { Data(repeating: byte, count: count) }

    func testPacketLayoutAndRejection() {
        let packet = PocketChibiAudioPacket(turn: 0x1234, index: 0x0102, frames: [Data([9]), Data([8, 7])])
        XCTAssertEqual(packet.encoded, Data([0x34, 0x12, 0x02, 0x01, 1, 9, 2, 8, 7]))
        XCTAssertEqual(PocketChibiAudioPacket(packet.encoded), packet)
        // A slice must parse the same as a fresh buffer.
        XCTAssertEqual(PocketChibiAudioPacket((Data([0]) + packet.encoded).dropFirst()), packet)
        for bad in [Data(), Data([1, 0, 0, 0]), packet.encoded.dropLast(), packet.encoded + Data([0]), Data([1, 0, 0, 0, 251]) + frame(1, 251)] {
            XCTAssertNil(PocketChibiAudioPacket(Data(bad)))
        }
    }

    func testUplinkFillsGapsAndDropsRepeats() {
        var uplink = PocketChibiUplink()
        XCTAssertEqual(uplink.add(.init(turn: 1, index: 0, frames: [frame(1), frame(2)])), [frame(1), frame(2)])
        XCTAssertEqual(uplink.add(.init(turn: 1, index: 1, frames: [frame(2), frame(3)])), [frame(3)])
        XCTAssertEqual(uplink.add(.init(turn: 1, index: 5, frames: [frame(6)])), [nil, nil, frame(6)])
        XCTAssertEqual(uplink.received, 6)
        XCTAssertTrue(uplink.add(.init(turn: 1, index: 65_000, frames: [frame(1)])).isEmpty, "past the longest press")
    }

    func testDownlinkNeverPassesCreditOrPacketSize() {
        var downlink = PocketChibiDownlink(turn: 3)
        downlink.append((0..<7).map { frame(UInt8($0)) })
        XCTAssertNil(downlink.next(limit: 500))
        downlink.grant(upto: 4)
        downlink.grant(upto: 2)
        XCTAssertEqual(downlink.next(limit: 500).flatMap(PocketChibiAudioPacket.init)?.frames.count, 3)
        let second = downlink.next(limit: 500).flatMap(PocketChibiAudioPacket.init)
        XCTAssertEqual(second?.index, 3)
        XCTAssertEqual(second?.frames, [frame(3)])
        XCTAssertNil(downlink.next(limit: 500), "the largest credit is kept, and it is spent")
        downlink.grant(upto: 100)
        XCTAssertEqual(downlink.next(limit: 90).flatMap(PocketChibiAudioPacket.init)?.frames.count, 2)
        XCTAssertFalse(downlink.isDrained)
        downlink.finish()
        _ = downlink.next(limit: 500)
        XCTAssertTrue(downlink.isDrained)
        XCTAssertEqual(downlink.sent, 7)
    }

    /// 440 Hz, so a wrong rate or a scrambled frame shows up as a wrong pitch.
    private func tone(rate: Int, seconds: Double) -> Data {
        var data = Data()
        for index in 0..<Int(Double(rate) * seconds) {
            let value = Int16(8000 * sin(2 * .pi * 440 * Double(index) / Double(rate)))
            withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
        }
        return data
    }
    private func pitch(_ pcm: Data, rate: Int) -> Double {
        let samples = pcm.withUnsafeBytes { Array($0.bindMemory(to: Int16.self)) }.dropFirst(rate / 10)
        let crossings = zip(samples, samples.dropFirst()).filter { $0 < 0 && $1 >= 0 }.count
        return Double(crossings) * Double(rate) / Double(samples.count)
    }

    private func assertRoundTrip(rate: Int, bitRate: Int, bandwidthBytes: ClosedRange<Double>) throws {
        let encoder = try PocketChibiOpusEncoder(rate: rate, bitRate: bitRate)
        let pcm = tone(rate: rate, seconds: 1)
        var frames: [Data] = []
        // Odd-sized pieces, as they come off the network.
        for start in stride(from: 0, to: pcm.count, by: 1501) { frames += try encoder.encode(pcm[start..<min(start + 1501, pcm.count)]) }
        frames += try encoder.finish()
        XCTAssertTrue((50...53).contains(frames.count), "\(frames.count) frames for one second")
        XCTAssertTrue(frames.allSatisfy { (1...PocketChibiAudioPacket.maxFrameBytes).contains($0.count) })
        for packet in frames {
            let toc = packet[packet.startIndex]
            XCTAssertEqual(toc & 0b111, 0, "mono, one frame per packet")
            let config = Int(toc >> 3)
            let isTwentyMilliseconds = config < 12 ? config % 4 == 1 : config < 16 ? config % 2 == 1 : config % 4 == 3
            XCTAssertTrue(isTwentyMilliseconds, "TOC config \(config)")
        }
        let average = Double(frames.map(\.count).reduce(0, +)) / Double(frames.count)
        XCTAssertTrue(bandwidthBytes.contains(average), "\(average) bytes per frame")
        let decoder = try PocketChibiOpusDecoder(rate: rate)
        var output = Data()
        for frame in frames { output += decoder.decode(frame) }
        XCTAssertEqual(Double(output.count), Double(frames.count * rate / 50 * 2), accuracy: Double(rate / 50 * 2))
        XCTAssertEqual(pitch(output, rate: rate), 440, accuracy: 12)
        XCTAssertEqual(decoder.decode(nil), Data(count: rate / 50 * 2), "a lost frame keeps time")
        XCTAssertEqual(decoder.decode(frames[10]).count, rate / 50 * 2, "and decoding goes on after it")
    }

    func testOpusRoundTripAtTheUplinkFormat() throws { try assertRoundTrip(rate: 16_000, bitRate: 16_000, bandwidthBytes: 20...60) }
    func testOpusRoundTripAtTheDownlinkFormat() throws { try assertRoundTrip(rate: 24_000, bitRate: 24_000, bandwidthBytes: 30...90) }
}
