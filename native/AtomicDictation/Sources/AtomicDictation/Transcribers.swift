// The two on-device speech engines behind one small interface. Neither sends
// audio anywhere: Apple's runs in the system's speech service with Apple's
// managed model, Parakeet runs here on the Neural Engine.
import AVFoundation
import DictationCore
@preconcurrency import FluidAudio
import Foundation
import Speech

/// What an engine reports while a take runs, on any thread. Volatile text
/// may still change (it feeds the bubble); final text never changes again
/// and has passed TranscriptIntegrity (it feeds ChunkSegmenter).
struct TranscriberEvents: Sendable {
    var volatile: @Sendable (String) -> Void = { _ in }
    var final: @Sendable (String) -> Void = { _ in }
    /// The same final text with where it lies in the audio, in seconds from
    /// the first buffer appended (Watch-Along timestamps its transcript by it).
    var timedFinal: @Sendable (String, Double, Double) -> Void = { _, _, _ in }
}

protocol TakeTranscriber: AnyObject {
    /// Prepare for audio in `inputFormat`.
    func start(inputFormat: AVAudioFormat, events: TranscriberEvents) async throws
    /// Called on the audio thread for every captured buffer.
    func append(_ buffer: AVAudioPCMBuffer)
    /// Finalize everything heard so far now (a forced chunk).
    func finalizeNow()
    /// End of the take; every final has been reported. Returns the whole
    /// accepted transcript (used by --transcribe-file).
    func finish() async throws -> String
    func cancel() async
}

enum TranscriberError: LocalizedError {
    case unsupportedLocale
    case modelMissing
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .unsupportedLocale: return "this language is not supported"
        case .modelMissing: return "the speech model is not downloaded"
        case .failed(let reason): return reason
        }
    }
}

/// Text that arrives on one task and is read on another.
final class TextParts: @unchecked Sendable {
    private let lock = NSLock()
    private var finals: [String] = []
    private var volatile = ""

    func final(_ text: String) {
        lock.lock(); defer { lock.unlock() }
        finals.append(text)
        volatile = ""
    }

    func volatile(_ text: String) {
        lock.lock(); defer { lock.unlock() }
        volatile = text
    }

    var live: String {
        lock.lock(); defer { lock.unlock() }
        return (finals + [volatile]).filter { !$0.isEmpty }.joined(separator: " ")
    }

    var accepted: [String] {
        lock.lock(); defer { lock.unlock() }
        return finals
    }
}

// MARK: - Apple SpeechAnalyzer (macOS 26+)

@available(macOS 26.0, *)
final class AppleTranscriber: TakeTranscriber {
    private let locale: Locale
    private let vocabulary: [String]
    private var analyzer: SpeechAnalyzer?
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var resultsTask: Task<Void, Error>?
    private var converter: BufferConverter?
    private let parts = TextParts()

    init(locale: Locale, vocabulary: [String]) {
        self.locale = locale
        self.vocabulary = vocabulary
    }

    /// The locale Apple's transcriber uses for `locale`, or nil if none.
    static func supportedLocale(_ locale: Locale) async -> Locale? {
        await SpeechTranscriber.supportedLocale(equivalentTo: locale)
    }

    static func module(locale: Locale, vocabulary: [String]) -> any SpeechModule {
        // DictationTranscriber when the person has a word list: only it reads
        // AnalysisContext.contextualStrings (plan 4.3).
        if vocabulary.isEmpty {
            return SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults],
                                     attributeOptions: [.transcriptionConfidence])
        }
        return DictationTranscriber(locale: locale, contentHints: [], transcriptionOptions: [.punctuation],
                                    reportingOptions: [.volatileResults], attributeOptions: [.transcriptionConfidence])
    }

    static func installed(locale: Locale) async -> Bool {
        guard let supported = await supportedLocale(locale) else { return false }
        let status = await AssetInventory.status(forModules: [module(locale: supported, vocabulary: [])])
        return status == .installed
    }

    /// Ask the system to download Apple's model for this language.
    static func install(locale: Locale, progress: @escaping @Sendable (Double) -> Void) async throws {
        guard let supported = await supportedLocale(locale) else { throw TranscriberError.unsupportedLocale }
        let modules = [module(locale: supported, vocabulary: []), module(locale: supported, vocabulary: ["x"])]
        _ = try? await AssetInventory.reserve(locale: supported)
        guard let request = try await AssetInventory.assetInstallationRequest(supporting: modules) else { return }
        let observer = request.progress.observe(\.fractionCompleted) { value, _ in progress(value.fractionCompleted) }
        defer { observer.invalidate() }
        try await request.downloadAndInstall()
    }

    func start(inputFormat: AVAudioFormat, events: TranscriberEvents) async throws {
        guard let supported = await Self.supportedLocale(locale) else { throw TranscriberError.unsupportedLocale }
        let module = Self.module(locale: supported, vocabulary: vocabulary)
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module], considering: inputFormat) else {
            throw TranscriberError.failed("no audio format")
        }
        converter = BufferConverter(output: format)
        let analyzer = SpeechAnalyzer(modules: [module], options: .init(priority: .userInitiated, modelRetention: .processLifetime))
        if !vocabulary.isEmpty {
            let context = AnalysisContext()
            context.contextualStrings[.general] = vocabulary
            try await analyzer.setContext(context)
        }
        try await analyzer.prepareToAnalyze(in: format)
        let (stream, continuation) = AsyncStream.makeStream(of: AnalyzerInput.self)
        self.continuation = continuation
        self.analyzer = analyzer
        let parts = self.parts
        // Apple finalizes a result at a pause in speech: that is the chunk
        // boundary signal; volatile results are the bubble's live words.
        let report: @Sendable (AttributedString, Bool, CMTimeRange) -> Void = { attributed, isFinal, range in
            let text = String(attributed.characters)
            if isFinal {
                // per-word confidence: words guessed out of room noise score low
                let runs = attributed.runs.compactMap { run in
                    run.transcriptionConfidence.map { (length: attributed[run.range].characters.count, confidence: $0) }
                }
                guard let accepted = TranscriptIntegrity.accept(text, confidence: TranscriptIntegrity.confidence(runs)) else { return }
                parts.final(accepted)
                events.final(accepted)
                if range.isValid { events.timedFinal(accepted, range.start.seconds, range.end.seconds) }
            } else {
                parts.volatile(text)
                events.volatile(text)
            }
        }
        if let transcriber = module as? SpeechTranscriber {
            resultsTask = Task {
                for try await result in transcriber.results { report(result.text, result.isFinal, result.range) }
            }
        } else if let transcriber = module as? DictationTranscriber {
            resultsTask = Task {
                for try await result in transcriber.results { report(result.text, result.isFinal, result.range) }
            }
        }
        try await analyzer.start(inputSequence: stream)
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        guard let converted = converter?.convert(buffer) else { return }
        continuation?.yield(AnalyzerInput(buffer: converted))
    }

    func finalizeNow() {
        guard let analyzer else { return }
        Task { try? await analyzer.finalize(through: nil) }
    }

    func finish() async throws -> String {
        continuation?.finish()
        continuation = nil
        try await analyzer?.finalizeAndFinishThroughEndOfInput()
        _ = try await resultsTask?.value
        analyzer = nil
        return parts.accepted.joined(separator: " ")
    }

    func cancel() async {
        continuation?.finish()
        continuation = nil
        await analyzer?.cancelAndFinishNow()
        resultsTask?.cancel()
        analyzer = nil
    }
}

// MARK: - Parakeet (FluidAudio), ported from Mabel's MabelASR

/// One warm Parakeet session for the helper's whole life. FluidAudio's CoreML
/// cache is process-wide: a new AsrManager per take leaves take 2 and later
/// empty until quit (Mabel PR #30). Load once; only the decoder state is new
/// per chunk.
actor ParakeetSession {
    static let shared = ParakeetSession()
    static let version: AsrModelVersion = .v3

    private var manager: AsrManager?
    private var decoderLayers = 0

    static var cacheDirectory: URL { AsrModels.defaultCacheDirectory(for: version) }

    static func installed() -> Bool {
        AsrModels.modelsExist(at: cacheDirectory, version: version)
    }

    static func download(progress: @escaping @Sendable (Double) -> Void) async throws {
        _ = try await AsrModels.download(version: version, progressHandler: { update in progress(update.fractionCompleted) })
    }

    func warm() async throws {
        guard manager == nil else { return }
        guard Self.installed() else { throw TranscriberError.modelMissing }
        let models = try await AsrModels.load(from: Self.cacheDirectory, version: Self.version)
        let next = AsrManager(config: .default)
        try await next.loadModels(models)
        guard await next.isAvailable else { throw TranscriberError.failed("Parakeet did not load") }
        manager = next
        decoderLayers = models.version.decoderLayers
    }

    /// One isolated chunk: no text from earlier chunks is fed back in.
    func transcribe(_ samples: [Float]) async throws -> (text: String, confidence: Double) {
        try await warm()
        guard let manager else { throw TranscriberError.modelMissing }
        // Parakeet rejects clips under one second; pad short tails with silence.
        var padded = samples
        if padded.count < 16_000 { padded.append(contentsOf: [Float](repeating: 0, count: 16_000 - padded.count)) }
        var state = try TdtDecoderState(decoderLayers: decoderLayers)
        let result = try await manager.transcribe(padded, decoderState: &state, language: nil)
        return (result.text.trimmingCharacters(in: .whitespacesAndNewlines), Double(result.confidence))
    }
}

final class ParakeetTranscriber: TakeTranscriber {
    private let converter = BufferConverter(output: BufferConverter.parakeetFormat())
    private var planner: ChunkPlanner
    private let lock = NSLock()
    private var queue: Task<Void, Never>?
    private var preview: Task<Void, Never>?
    private var samplesSincePreview = 0
    /// Where the next chunk starts, in samples from the first one appended.
    private var chunkStart = 0
    private let parts = TextParts()
    private var events = TranscriberEvents()
    private var failure: Error?

    /// Phrases end at short pauses (VAD on the audio's energy), so a chunk's
    /// final text is ready by the time the person's pause becomes a commit.
    init(timing: ChunkTiming = ChunkTiming()) {
        planner = ChunkPlanner(minimumSeconds: 1, maximumSeconds: timing.maxChunkSeconds, silenceSeconds: min(0.6, timing.pauseSeconds / 2))
    }

    func start(inputFormat: AVAudioFormat, events: TranscriberEvents) async throws {
        self.events = events
        try await ParakeetSession.shared.warm()
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        guard let converted = converter.convert(buffer) else { return }
        let samples = BufferConverter.samples(converted)
        let (ready, previewSamples) = lock.withLock { () -> ([[Float]], [Float]?) in
            let ready = planner.append(samples)
            samplesSincePreview += samples.count
            // about once a second, decode what is not final yet for the bubble
            guard ready.isEmpty, samplesSincePreview >= 16_000, preview == nil, planner.bufferedSeconds >= 1 else { return (ready, nil) }
            samplesSincePreview = 0
            return (ready, planner.buffered)
        }
        for chunk in ready { enqueue(chunk) }
        if let previewSamples { startPreview(previewSamples) }
    }

    private func startPreview(_ samples: [Float]) {
        let events = self.events
        let task = Task { [weak self] in
            if let (text, _) = try? await ParakeetSession.shared.transcribe(samples), !text.isEmpty { events.volatile(text) }
            self?.lock.withLock { self?.preview = nil }
        }
        lock.withLock { preview = task }
    }

    /// Chunks are transcribed one after another, in order.
    private func enqueue(_ chunk: [Float]) {
        lock.withLock {
            let previous = queue
            let parts = self.parts
            let events = self.events
            let rate = Double(planner.sampleRate)
            let start = Double(chunkStart) / rate, end = Double(chunkStart + chunk.count) / rate
            chunkStart += chunk.count
            queue = Task { [weak self] in
                await previous?.value
                do {
                    let (text, confidence) = try await ParakeetSession.shared.transcribe(chunk)
                    if let accepted = TranscriptIntegrity.accept(text, confidence: confidence) {
                        parts.final(accepted)
                        events.final(accepted)
                        events.timedFinal(accepted, start, end)
                    }
                } catch {
                    self?.recordFailure(error)
                }
            }
        }
    }

    private func recordFailure(_ error: Error) {
        lock.withLock { failure = error }
    }

    func finalizeNow() {
        if let tail = flushTail() { enqueue(tail) }
    }

    /// The planner's leftover audio as a chunk, or nil when it was silence;
    /// dropped silence still moves the next chunk's start time on.
    private func flushTail() -> [Float]? {
        lock.withLock {
            let buffered = planner.buffered.count
            guard let tail = planner.flush() else {
                chunkStart += buffered
                return nil
            }
            return tail
        }
    }

    func finish() async throws -> String {
        if let tail = flushTail() { enqueue(tail) }
        await lock.withLock({ queue })?.value
        let error = lock.withLock { failure }
        let text = parts.accepted.joined(separator: " ")
        if text.isEmpty, let error { throw error }
        return text
    }

    func cancel() async {
        let last = lock.withLock { () -> Task<Void, Never>? in
            _ = planner.flush()
            preview?.cancel()
            return queue
        }
        last?.cancel()
    }
}
