import AVFoundation
@testable import AtomicDictation
import XCTest

final class BufferConverterTests: XCTestCase {
    /// The shape voice processing gives the MacBook Pro mic: 9 discrete
    /// channels. Its mono conversion came out silent, so ⌥D heard nothing.
    func testDiscreteMultichannelMicKeepsTheVoiceInMono() throws {
        let layout = try XCTUnwrap(AVAudioChannelLayout(layoutTag: kAudioChannelLayoutTag_DiscreteInOrder | 9))
        let input = AVAudioFormat(standardFormatWithSampleRate: 48_000, channelLayout: layout)
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: input, frameCapacity: 4_800))
        buffer.frameLength = 4_800
        let channels = try XCTUnwrap(buffer.floatChannelData)
        for c in 0..<9 {
            for i in 0..<4_800 { channels[c][i] = 0.5 * sinf(Float(i) * 2 * .pi * 440 / 48_000) }
        }
        let out = try XCTUnwrap(BufferConverter(output: BufferConverter.parakeetFormat()).convert(buffer))
        let peak = BufferConverter.samples(out).map(abs).max() ?? 0
        XCTAssertGreaterThan(peak, 0.1)
    }
}
