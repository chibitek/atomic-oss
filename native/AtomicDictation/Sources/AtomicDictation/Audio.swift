// Microphone capture with AVAudioEngine. The engine runs only while a take
// records, so the orange microphone dot is on exactly when the person is
// dictating. Buffers go to the take's transcriber on the audio thread.
import AVFoundation

final class AudioCapture {
    private let engine = AVAudioEngine()
    private(set) var running = false

    enum CaptureError: Error {
        case noInput
        case startFailed(String)
    }

    /// Apple's voice processing (echo cancellation and noise suppression):
    /// without it the mic hears Atomic reading aloud, a call or a video on
    /// the speakers, and the engine types those words. Set before the format
    /// is read, because it changes it; a device that refuses it records plain.
    private var voiceProcessing: Bool?

    /// The format buffers arrive in (the default input device's own format).
    func inputFormat() throws -> AVAudioFormat {
        if voiceProcessing == nil { useVoiceProcessing(true) }
        let format = engine.inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else { throw CaptureError.noInput }
        return format
    }

    func start(onBuffer: @escaping (AVAudioPCMBuffer) -> Void) throws {
        stop()
        let format = try inputFormat()
        engine.inputNode.installTap(onBus: 0, bufferSize: 4_096, format: format) { buffer, _ in
            onBuffer(buffer)
        }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            engine.inputNode.removeTap(onBus: 0)
            // some aggregate and virtual devices start only without it
            if voiceProcessing == true {
                useVoiceProcessing(false)
                return try start(onBuffer: onBuffer)
            }
            throw CaptureError.startFailed(error.localizedDescription)
        }
        running = true
    }

    private func useVoiceProcessing(_ on: Bool) {
        let input = engine.inputNode
        do {
            try input.setVoiceProcessingEnabled(on)
            voiceProcessing = on
        } catch {
            voiceProcessing = false
            return
        }
        // keep the person's music and calls at their volume while dictating
        if on { input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min) }
    }

    func stop() {
        guard running else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        // Left on, voice processing holds the microphone in its
        // echo-cancelling mode after the take, and every other recorder on
        // it (the composer's speech helper too) gets near silence. The next
        // take turns it back on.
        if voiceProcessing == true {
            try? engine.inputNode.setVoiceProcessingEnabled(false)
            voiceProcessing = nil
        }
        running = false
    }
}

/// Converts whatever the microphone gives into the format an engine wants.
final class BufferConverter {
    let output: AVAudioFormat
    private var converter: AVAudioConverter?
    private var inputFormat: AVAudioFormat?

    init(output: AVAudioFormat) {
        self.output = output
    }

    func convert(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        if buffer.format == output { return buffer }
        if converter == nil || inputFormat != buffer.format {
            converter = AVAudioConverter(from: buffer.format, to: output)
            // Voice processing hands over the Mac mic as several discrete
            // channels (9 on a MacBook Pro), and the converter's mono mix of
            // discrete channels is silence: every take heard nothing. The
            // cleaned voice is channel 0, so take that one.
            if output.channelCount == 1, buffer.format.channelCount > 1 { converter?.channelMap = [0] }
            inputFormat = buffer.format
        }
        guard let converter else { return nil }
        let ratio = output.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 1_024
        guard let out = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: capacity) else { return nil }
        var consumed = false
        var error: NSError?
        let status = converter.convert(to: out, error: &error) { _, inputStatus in
            if consumed {
                inputStatus.pointee = .noDataNow
                return nil
            }
            consumed = true
            inputStatus.pointee = .haveData
            return buffer
        }
        if status == .error || error != nil { return nil }
        return out.frameLength > 0 ? out : nil
    }

    /// 16 kHz mono Float32, what Parakeet takes.
    static func parakeetFormat() -> AVAudioFormat {
        AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
    }

    static func samples(_ buffer: AVAudioPCMBuffer) -> [Float] {
        guard let data = buffer.floatChannelData else { return [] }
        return Array(UnsafeBufferPointer(start: data[0], count: Int(buffer.frameLength)))
    }
}
