// Opus through Apple's own codec: 20 ms mono packets, as the device speaks them.
import AVFoundation

public enum PocketChibiOpusError: Error { case unavailable, conversion }

private func opusFormat(rate: Int) -> AVAudioFormat? {
    var description = AudioStreamBasicDescription(
        mSampleRate: Double(rate), mFormatID: kAudioFormatOpus, mFormatFlags: 0, mBytesPerPacket: 0,
        mFramesPerPacket: UInt32(rate * PocketChibi.frameMilliseconds / 1000), mBytesPerFrame: 0,
        mChannelsPerFrame: 1, mBitsPerChannel: 0, mReserved: 0)
    return AVAudioFormat(streamDescription: &description)
}

private func pcmFormat(rate: Int) -> AVAudioFormat? {
    AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Double(rate), channels: 1, interleaved: true)
}

/// Opus packets in, 16-bit little-endian mono PCM out.
public final class PocketChibiOpusDecoder {
    private let converter: AVAudioConverter
    private let input: AVAudioFormat, output: AVAudioFormat
    private let samples: Int

    public init(rate: Int = PocketChibi.uplinkRate) throws {
        guard let input = opusFormat(rate: rate), let output = pcmFormat(rate: rate),
              let converter = AVAudioConverter(from: input, to: output) else { throw PocketChibiOpusError.unavailable }
        converter.primeMethod = .none
        self.input = input; self.output = output; self.converter = converter
        samples = rate * PocketChibi.frameMilliseconds / 1000
    }

    /// One frame. A lost or damaged one becomes silence of the same length.
    public func decode(_ frame: Data?) -> Data {
        let silence = Data(count: samples * 2)
        guard let frame, !frame.isEmpty else { return silence }
        let packet = AVAudioCompressedBuffer(format: input, packetCapacity: 1, maximumPacketSize: frame.count)
        frame.copyBytes(to: packet.data.assumingMemoryBound(to: UInt8.self), count: frame.count)
        packet.byteLength = UInt32(frame.count)
        packet.packetCount = 1
        packet.packetDescriptions?.pointee = AudioStreamPacketDescription(
            mStartOffset: 0, mVariableFramesInPacket: 0, mDataByteSize: UInt32(frame.count))
        guard let pcm = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: AVAudioFrameCount(samples * 6)) else { return silence }
        var given = false, error: NSError?
        let status = converter.convert(to: pcm, error: &error) { _, state in
            if given { state.pointee = .noDataNow; return nil }
            given = true; state.pointee = .haveData
            return packet
        }
        guard status != .error, let channel = pcm.int16ChannelData else { return silence }
        return Data(bytes: channel[0], count: Int(pcm.frameLength) * 2)
    }
}

/// 16-bit little-endian mono PCM in, Opus packets out. Leftover samples wait
/// for the next call, so arbitrary network chunks join without a click.
public final class PocketChibiOpusEncoder {
    private let converter: AVAudioConverter
    private let input: AVAudioFormat, output: AVAudioFormat
    private let frameBytes: Int
    private var pending = Data()

    public init(rate: Int = PocketChibi.downlinkRate, bitRate: Int = PocketChibi.downlinkBitRate) throws {
        guard let input = pcmFormat(rate: rate), let output = opusFormat(rate: rate),
              let converter = AVAudioConverter(from: input, to: output) else { throw PocketChibiOpusError.unavailable }
        converter.bitRate = bitRate
        self.input = input; self.output = output; self.converter = converter
        frameBytes = rate * PocketChibi.frameMilliseconds / 1000 * 2
    }

    public func encode(_ pcm: Data) throws -> [Data] {
        pending.append(pcm)
        let whole = pending.count / frameBytes * frameBytes
        guard whole > 0 else { return [] }
        let ready = Data(pending.prefix(whole))
        pending = Data(pending.dropFirst(whole))
        return try convert(ready, ending: false)
    }

    /// Pads the last partial frame with silence and flushes the codec.
    public func finish() throws -> [Data] {
        if !pending.isEmpty { pending.append(Data(count: frameBytes - pending.count)) }
        defer { pending = Data() }
        return try convert(pending, ending: true)
    }

    private func convert(_ pcm: Data, ending: Bool) throws -> [Data] {
        let count = pcm.count / 2
        var source: AVAudioPCMBuffer?
        if count > 0 {
            guard let buffer = AVAudioPCMBuffer(pcmFormat: input, frameCapacity: AVAudioFrameCount(count)),
                  let channel = buffer.int16ChannelData else { throw PocketChibiOpusError.conversion }
            buffer.frameLength = AVAudioFrameCount(count)
            _ = pcm.copyBytes(to: UnsafeMutableBufferPointer(start: channel[0], count: count))
            source = buffer
        }
        var packets: [Data] = []
        while true {
            let result = AVAudioCompressedBuffer(format: output, packetCapacity: 16, maximumPacketSize: max(1, converter.maximumOutputPacketSize))
            var error: NSError?
            let status = converter.convert(to: result, error: &error) { _, state in
                if let buffer = source { source = nil; state.pointee = .haveData; return buffer }
                state.pointee = ending ? .endOfStream : .noDataNow
                return nil
            }
            guard status != .error else { throw PocketChibiOpusError.conversion }
            if let descriptions = result.packetDescriptions {
                for index in 0..<Int(result.packetCount) {
                    let packet = descriptions[index]
                    packets.append(Data(bytes: result.data.advanced(by: Int(packet.mStartOffset)), count: Int(packet.mDataByteSize)))
                }
            }
            if status != .haveData || result.packetCount == 0 { return packets }
        }
    }
}
