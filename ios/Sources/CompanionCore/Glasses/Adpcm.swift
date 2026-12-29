// Same as iphone/Link in chibi-glasses, whose LINK.md is the contract. Change it there first.
import Foundation

/// IMA ADPCM in 20 ms frames of 16 kHz mono. Every frame carries its own decoder state.
public struct Adpcm: Sendable {
    public static let samples = 320, frameBytes = 163
    private static let steps = [
        7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
        130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
        1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484,
        7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767]
    private static let shift = [-1, -1, -1, -1, 2, 4, 6, 8]

    private var predictor = 0
    private var index = 0
    private var waiting: [Int16] = []

    public init() {}

    /// Takes 16-bit little-endian sound of any length and returns every full frame.
    public mutating func encode(_ pcm: Data) -> [Data] {
        let bytes = [UInt8](pcm)
        for at in stride(from: 0, to: bytes.count - 1, by: 2) { waiting.append(Int16(bitPattern: UInt16(bytes[at]) | UInt16(bytes[at + 1]) << 8)) }
        let full = waiting.count / Self.samples
        defer { waiting.removeFirst(full * Self.samples) }
        return (0..<full).map { frame(waiting[($0 * Self.samples)..<(($0 + 1) * Self.samples)]) }
    }

    /// The last part, filled up with silence.
    public mutating func finish() -> [Data] {
        guard !waiting.isEmpty else { return [] }
        let last = waiting + Array(repeating: 0, count: Self.samples - waiting.count)
        waiting = []
        return [frame(last[...])]
    }

    private mutating func frame(_ pcm: ArraySlice<Int16>) -> Data {
        var out = [UInt8](repeating: 0, count: Self.frameBytes)
        out[0] = UInt8(truncatingIfNeeded: predictor); out[1] = UInt8(truncatingIfNeeded: predictor >> 8); out[2] = UInt8(index)
        for (i, sample) in pcm.enumerated() {
            let step = Self.steps[index]
            var difference = Int(sample) - predictor, code = 0
            if difference < 0 { code = 8; difference = -difference }
            if difference >= step { code |= 4; difference -= step }
            if difference >= step >> 1 { code |= 2; difference -= step >> 1 }
            if difference >= step >> 2 { code |= 1 }
            advance(code)
            out[3 + i / 2] |= UInt8(i % 2 == 0 ? code : code << 4)
        }
        return Data(out)
    }

    /// 16-bit little-endian sound. Silence for a missing frame, so time is kept.
    public static func decode(_ frame: Data?) -> Data {
        guard let frame, frame.count == frameBytes else { return Data(count: samples * 2) }
        let bytes = [UInt8](frame)
        var state = Adpcm()
        state.predictor = Int(Int16(bitPattern: UInt16(bytes[0]) | UInt16(bytes[1]) << 8))
        state.index = min(88, Int(bytes[2]))
        var out = Data(capacity: samples * 2)
        for i in 0..<samples {
            state.advance(Int(bytes[3 + i / 2] >> (i % 2 == 0 ? 0 : 4)) & 15)
            let sample = UInt16(bitPattern: Int16(state.predictor))
            out.append(UInt8(sample & 0xff)); out.append(UInt8(sample >> 8))
        }
        return out
    }

    private mutating func advance(_ code: Int) {
        let step = Self.steps[index]
        var change = step >> 3
        if code & 4 != 0 { change += step }
        if code & 2 != 0 { change += step >> 1 }
        if code & 1 != 0 { change += step >> 2 }
        predictor = max(-32768, min(32767, code & 8 != 0 ? predictor - change : predictor + change))
        index = max(0, min(88, index + Self.shift[code & 7]))
    }
}
