// `atomic-dictation --transcribe-file <audio> [--engine apple|parakeet] [--locale en-US]`
// runs one take from a file instead of the microphone and prints JSON: the
// raw transcript, the cleaned text and the engine. For support and for the
// smoke test in docs/chibitek/dictation.md; it never types anywhere.
// With --chunks the file is played in real time through the same
// ChunkSegmenter and voice detection as a live take, and each committed chunk
// is printed with why it ended (sentence end, pause, forced, end of take).
import AVFoundation
import DictationCore
import Foundation

enum SelfTest {
    static func run(file: String, engine: String?, locale: String?, chunks: Bool = false) async -> Int32 {
        let locale = locale.map(Locale.init(identifier:)) ?? Locale.current
        do {
            let transcriber: TakeTranscriber
            var kind = engine ?? "auto"
            if kind == "auto" { kind = ParakeetSession.installed() ? "parakeet" : "apple" }
            if #available(macOS 26.0, *), kind == "apple" {
                if !(await AppleTranscriber.installed(locale: locale)) {
                    try await AppleTranscriber.install(locale: locale) { _ in }
                }
                transcriber = AppleTranscriber(locale: locale, vocabulary: [])
            } else if kind == "parakeet" {
                transcriber = ParakeetTranscriber()
            } else {
                print(#"{"error":"engine-unsupported"}"#)
                return 1
            }
            let audio = try AVAudioFile(forReading: URL(fileURLWithPath: file))
            let recorder = ChunkRecorder(transcriber: transcriber)
            let events = chunks ? TranscriberEvents(volatile: { recorder.volatile($0) }, final: { recorder.final($0) }) : TranscriberEvents()
            try await transcriber.start(inputFormat: audio.processingFormat, events: events)
            let started = Date()
            while audio.framePosition < audio.length {
                guard let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: 4_096) else { break }
                try audio.read(into: buffer, frameCount: 4_096)
                if buffer.frameLength == 0 { break }
                transcriber.append(buffer)
                if chunks {
                    let rms = buffer.floatChannelData.map { EnergyVAD.rms(UnsafeBufferPointer(start: $0[0], count: Int(buffer.frameLength))) } ?? 0
                    recorder.voice(rms: rms)
                    // play at real time so pauses are pauses
                    let due = Double(audio.framePosition) / audio.processingFormat.sampleRate
                    let wait = due - Date().timeIntervalSince(started)
                    if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
                }
            }
            let raw = try await transcriber.finish()
            if chunks {
                try? await Task.sleep(nanoseconds: 200_000_000)
                recorder.finish()
                let list = recorder.committed.map { ["text": $0.0, "reason": $0.1, "at": $0.2] as [String: Any] }
                let data = try JSONSerialization.data(withJSONObject: ["engine": kind, "chunks": list, "bubbleSeen": recorder.bubbleSeen], options: [.sortedKeys])
                print(String(decoding: data, as: UTF8.self))
                return recorder.committed.isEmpty ? 3 : 0
            }
            let cleaned = DeterministicCleaner.clean(raw)
            let object: [String: Any] = ["engine": kind, "raw": raw, "cleaned": cleaned]
            let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
            print(String(decoding: data, as: UTF8.self))
            return raw.isEmpty ? 3 : 0
        } catch {
            print(#"{"error":"\#(error.localizedDescription.replacingOccurrences(of: "\"", with: "'"))"}"#)
            return 2
        }
    }
}

/// The live session's chunk rules, driven from a file (SelfTest --chunks).
final class ChunkRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var segmenter = ChunkSegmenter()
    private var vad = EnergyVAD()
    private let start = Date()
    private weak var transcriber: TakeTranscriber?
    private(set) var committed: [(String, String, Double)] = []
    private(set) var bubbleSeen = 0

    init(transcriber: TakeTranscriber) {
        self.transcriber = transcriber
    }

    private var now: Double { Date().timeIntervalSince(start) }

    func voice(rms: Float) {
        let actions = lock.withLock { segmenter.voice(at: now, speaking: vad.speaking(rms: rms)) }
        apply(actions)
    }

    func volatile(_ text: String) {
        lock.withLock {
            segmenter.volatile(text)
            if !BubbleModel.make(pending: segmenter.pending, volatile: segmenter.volatile, paused: false).text.isEmpty { bubbleSeen += 1 }
        }
    }

    func final(_ text: String) {
        let actions = lock.withLock { segmenter.finalized(text, at: now) }
        apply(actions)
    }

    func finish() {
        apply(lock.withLock { segmenter.finish() })
    }

    private func apply(_ actions: [SegmenterAction]) {
        for action in actions {
            switch action {
            case .commit(let text, let reason):
                let t = now
                lock.withLock { committed.append((text, reason.rawValue, (t * 10).rounded() / 10)) }
            case .requestFinalize:
                transcriber?.finalizeNow()
            }
        }
    }
}
