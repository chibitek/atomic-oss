// M0 spike (docs/chibitek/watch-along/m0-spike.md, item d): on-device
// transcription speed with Apple SpeechAnalyzer + SpeechTranscriber, the
// engine Atomic Dictation uses on macOS 26 and later. Measurement only.
//
// For each audio file it runs two passes:
//   batch: the whole file as fast as the engine goes (real-time factor)
//   live:  buffers fed at wall-clock pace, as the player would deliver them,
//          and the lag from "audio fed" to "final text for it arrived"
// The 2x file is the 1x file time-stretched with pitch kept (ffmpeg atempo),
// which is what the player's 2x speed sounds like, so in live mode 2x feeds
// two seconds of speech per wall-clock second.
//
//   swiftc -parse-as-library -O speech-bench.swift -o speech-bench && ./speech-bench a.wav b.wav
import AVFoundation
import Foundation
import Speech

struct PassResult: Codable {
    var file: String
    var mode: String
    var audioSeconds: Double
    var wallSeconds: Double
    var rtf: Double
    var lagMedianMs: Double?
    var lagP90Ms: Double?
    var lagMaxMs: Double?
    var firstTextMs: Double?
    var text: String
}

@available(macOS 26.0, *)
func makeTranscriber() async throws -> SpeechTranscriber {
    let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")) ?? Locale(identifier: "en-US")
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        try await request.downloadAndInstall()
    }
    return transcriber
}

@available(macOS 26.0, *)
func batch(_ url: URL) async throws -> PassResult {
    let transcriber = try await makeTranscriber()
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let file = try AVAudioFile(forReading: url)
    let seconds = Double(file.length) / file.processingFormat.sampleRate
    let start = Date()
    let collector = Task { () -> String in
        var text = ""
        for try await result in transcriber.results { text += String(result.text.characters) }
        return text
    }
    if let last = try await analyzer.analyzeSequence(from: file) {
        try await analyzer.finalizeAndFinish(through: last)
    } else {
        await analyzer.cancelAndFinishNow()
    }
    let text = try await collector.value
    let wall = Date().timeIntervalSince(start)
    return PassResult(file: url.lastPathComponent, mode: "batch", audioSeconds: seconds, wallSeconds: wall, rtf: wall / seconds, text: text)
}

@available(macOS 26.0, *)
func live(_ url: URL) async throws -> PassResult {
    let transcriber = try await makeTranscriber()
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let file = try AVAudioFile(forReading: url)
    let inFormat = file.processingFormat
    let seconds = Double(file.length) / inFormat.sampleRate
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber], considering: inFormat) else {
        throw NSError(domain: "bench", code: 1, userInfo: [NSLocalizedDescriptionKey: "no audio format"])
    }
    let converter = AVAudioConverter(from: inFormat, to: format)!
    let (stream, continuation) = AsyncStream<AnalyzerInput>.makeStream()
    try await analyzer.start(inputSequence: stream)
    let start = Date()
    let chunkFrames = AVAudioFrameCount(inFormat.sampleRate / 10) // 100 ms, like a capture tap
    // Wall-clock time each audio second was fed, to compute lag per result.
    actor Clock { var fedAt: [Double] = []; func add(_ t: Double) { fedAt.append(t) }; func at(_ i: Int) -> Double? { i < fedAt.count ? fedAt[i] : fedAt.last } }
    let clock = Clock()
    let collector = Task { () -> (String, [Double], Double?) in
        var text = ""
        var lags: [Double] = []
        var first: Double?
        for try await result in transcriber.results {
            let now = Date().timeIntervalSince(start)
            if first == nil { first = now * 1000 }
            text += String(result.text.characters)
            let endAudio = CMTimeGetSeconds(result.range.end)
            if endAudio.isFinite, let fed = await clock.at(Int(endAudio * 10)) { lags.append((now - fed) * 1000) }
        }
        return (text, lags, first)
    }
    var fed: AVAudioFramePosition = 0
    var chunkIndex = 0
    while fed < file.length {
        let buffer = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: chunkFrames)!
        try file.read(into: buffer, frameCount: chunkFrames)
        if buffer.frameLength == 0 { break }
        fed += AVAudioFramePosition(buffer.frameLength)
        let outCapacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / inFormat.sampleRate) + 32
        let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: outCapacity)!
        var given = false
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true
            status.pointee = .haveData
            return buffer
        }
        continuation.yield(AnalyzerInput(buffer: out))
        chunkIndex += 1
        // Pace: chunk N is "heard" at N * 100 ms of wall time.
        let target = Double(chunkIndex) * 0.1
        let elapsed = Date().timeIntervalSince(start)
        await clock.add(elapsed)
        if target > elapsed { try await Task.sleep(nanoseconds: UInt64((target - elapsed) * 1e9)) }
    }
    continuation.finish()
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    let (text, lags, first) = try await collector.value
    let wall = Date().timeIntervalSince(start)
    let sorted = lags.sorted()
    func pct(_ p: Double) -> Double? { sorted.isEmpty ? nil : sorted[min(sorted.count - 1, Int(Double(sorted.count) * p))] }
    return PassResult(file: url.lastPathComponent, mode: "live", audioSeconds: seconds, wallSeconds: wall, rtf: wall / seconds,
                      lagMedianMs: pct(0.5), lagP90Ms: pct(0.9), lagMaxMs: sorted.last, firstTextMs: first, text: text)
}

@main
struct Bench {
    static func main() async {
        guard #available(macOS 26.0, *) else { print("{\"error\":\"needs macOS 26\"}"); return }
        var results: [PassResult] = []
        for path in CommandLine.arguments.dropFirst() {
            let url = URL(fileURLWithPath: path)
            do {
                results.append(try await batch(url))
                results.append(try await live(url))
            } catch {
                FileHandle.standardError.write("\(path): \(error)\n".data(using: .utf8)!)
            }
        }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        print(String(data: try! encoder.encode(results), encoding: .utf8)!)
    }
}
