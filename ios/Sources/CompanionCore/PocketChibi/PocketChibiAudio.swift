// Audio packets, uplink ordering and downlink flow control for Pocket Chibi.
import Foundation

public struct PocketChibiAudioPacket: Equatable, Sendable {
    public static let maxFrames = 3
    public static let maxFrameBytes = 250
    public let turn: UInt16
    public let index: Int
    public let frames: [Data]

    public init(turn: UInt16, index: Int, frames: [Data]) { self.turn = turn; self.index = index; self.frames = frames }

    /// nil unless every length adds up exactly.
    public init?(_ data: Data) {
        let bytes = [UInt8](data)
        guard bytes.count > 4 else { return nil }
        var frames: [Data] = [], offset = 4
        while offset < bytes.count {
            let length = Int(bytes[offset])
            guard (1...Self.maxFrameBytes).contains(length), offset + 1 + length <= bytes.count else { return nil }
            frames.append(Data(bytes[(offset + 1)..<(offset + 1 + length)]))
            offset += 1 + length
        }
        turn = UInt16(bytes[0]) | UInt16(bytes[1]) << 8
        index = Int(bytes[2]) | Int(bytes[3]) << 8
        self.frames = frames
    }

    public var encoded: Data {
        var data = Data([UInt8(turn & 0xff), UInt8(turn >> 8), UInt8(index & 0xff), UInt8((index >> 8) & 0xff)])
        for frame in frames { data.append(UInt8(frame.count)); data.append(frame) }
        return data
    }
}

/// Puts uplink frames in order. A lost frame comes out as nil so the decoder
/// keeps time; a repeated one is dropped.
public struct PocketChibiUplink: Sendable {
    public private(set) var received = 0
    public init() {}

    public mutating func add(_ packet: PocketChibiAudioPacket) -> [Data?] {
        var output: [Data?] = []
        for (offset, frame) in packet.frames.enumerated() {
            let index = packet.index + offset
            guard index >= received, index < PocketChibi.maxUplinkFrames else { continue }
            output += Array(repeating: nil, count: index - received)
            output.append(frame)
            received = index + 1
        }
        return output
    }
}

/// Holds encoded reply frames and releases them only as the device grants credit.
public struct PocketChibiDownlink: Sendable {
    private let turn: UInt16
    private var frames: [Data] = []
    private var head = 0
    private var upto = 0
    public private(set) var finished = false
    /// Index of the next frame to send, which is also how many were sent.
    public var sent: Int { head }
    public var isDrained: Bool { finished && head == frames.count }

    public init(turn: UInt16) { self.turn = turn }

    /// The wire index is 16 bits, about 21 minutes of speech. Later frames are dropped.
    public mutating func append(_ new: [Data]) {
        guard !finished else { return }
        let usable = new.filter { (1...PocketChibiAudioPacket.maxFrameBytes).contains($0.count) }
        frames += usable.prefix(max(0, Int(UInt16.max) - frames.count))
    }
    public mutating func finish() { finished = true }
    public mutating func grant(upto value: Int) { upto = max(upto, value) }

    /// The next packet of at most `limit` bytes, or nil when out of frames or credit.
    public mutating func next(limit: Int) -> Data? {
        var packet: [Data] = [], size = 4
        while packet.count < PocketChibiAudioPacket.maxFrames, head + packet.count < min(frames.count, upto) {
            let frame = frames[head + packet.count]
            guard size + 1 + frame.count <= limit else { break }
            packet.append(frame); size += 1 + frame.count
        }
        guard !packet.isEmpty else { return nil }
        defer { head += packet.count }
        return PocketChibiAudioPacket(turn: turn, index: head, frames: packet).encoded
    }
}
