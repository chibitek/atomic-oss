import Foundation
import Observation
import CompanionCore
import MLX
import MLXLLM
import MLXLMCommon
import MLXHuggingFace
import Tokenizers
import UIKit
import os

private let runnerLog = Logger(subsystem: "com.chibitek.atomic", category: "LocalModels")

/// How a downloaded model runs. Defaults are the shipping behavior; the cold
/// path is kept for the before/after benchmark and as a kill switch.
struct LocalRunOptions: Sendable {
    /// Keep the model loaded and reuse each conversation's KV cache.
    var warmBrain = true
    var compression: LocalKVCacheCompression = .default
    var compute: LocalComputePreference = .default
}

/// One turn's measurements. Printed as one `ATOMIC_LOCAL_BENCH` JSON line so
/// a device run can be captured from the Xcode console or `log stream`.
struct LocalTurnMetrics: Sendable, Codable {
    var mode: String
    var model: String
    var reusedSession: Bool
    var loadMs: Int
    var firstTokenMs: Int?
    var totalMs: Int
    var promptTokens: Int
    var cachedPromptTokens: Int
    var promptTokensPerSecond: Double
    var generatedTokens: Int
    var tokensPerSecond: Double
    var footprintMB: Int
    var peakFootprintMB: Int
    var mlxPeakMB: Int
    var kvCache: String
    var compute: String
    var computeReason: String

    var logLine: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let json = (try? encoder.encode(self)).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
        return "ATOMIC_LOCAL_BENCH " + json
    }
}

/// One inference at a time, including while a cancelled request unwinds.
///
/// Warm Brain: the last used model stays loaded between messages, and each
/// recent conversation keeps its `ChatSession`, whose KV cache mlx-swift-lm
/// carries across turns. The cache is stored compressed (TurboQuant
/// `turbo8v3` by default). A turn reuses a session only when the transcript
/// it has seen is exactly what the app sends; anything else rebuilds.
actor DownloadedModelRunner {
    private struct Resident {
        let key: String
        let container: ModelContainer
    }
    private final class WarmSession {
        let session: ChatSession
        let compression: LocalKVCacheCompression
        /// The app transcript this session has seen, for identity.
        var turns: [OnDeviceTurn]
        /// The turns actually in its cache, for the context budget.
        var window: [OnDeviceTurn]
        init(session: ChatSession, compression: LocalKVCacheCompression, turns: [OnDeviceTurn], window: [OnDeviceTurn]) {
            self.session = session; self.compression = compression; self.turns = turns; self.window = window
        }
    }
    private struct TurnResult {
        var reply = ""
        var info: GenerateCompletionInfo?
        var firstTokenMs: Int?
        var reused = false
    }

    private var busy = false
    private var resident: Resident?
    /// Newest last; at most `LocalWarmBrain.maxWarmSessions`.
    private var sessions: [WarmSession] = []
    private var releasePending = false
    /// Models whose cache could not be compressed; they run with a full cache.
    private var uncompressible: Set<String> = []
    private(set) var lastMetrics: LocalTurnMetrics?

    var isResident: Bool { resident != nil }

    func respond(model: DownloadableModel, directory: URL, question: String, turns: [OnDeviceTurn],
                 options: LocalRunOptions = .init()) async throws -> String {
        guard !busy else { throw DownloadedModelError.busy }
        busy = true
        defer {
            busy = false
            if releasePending { releaseNow(reason: "deferred until the turn finished") }
        }
        try Task.checkCancellation()
        let weightsResident = options.warmBrain && resident?.key == model.storageKey
        // Drop a different (or no longer wanted) resident model before the
        // memory check, so its weights don't count against the new load.
        if !weightsResident, resident != nil {
            releaseNow(reason: options.warmBrain ? "switching to \(model.id)" : "Warm Brain turned off")
        }
        guard Int64(os_proc_available_memory()) > LocalWarmBrain.requiredFreeBytes(model: model, weightsResident: weightsResident) else {
            throw LocalizedModelError("There isn't enough available memory right now. Close other apps or choose the smaller model.")
        }
        let thermal = ProcessInfo.processInfo.thermalState
        guard thermal != .critical else {
            throw LocalizedModelError("This device needs to cool down before running a local model.")
        }
        let compute = LocalComputePlanner.decide(preference: options.compute, expectedReplyTokens: LocalWarmBrain.replyTokens,
                                                 deviceIsHot: thermal == .serious)
        Memory.peakMemory = 0
        let started = ContinuousClock.now
        let loadMs: Int
        let container: ModelContainer
        if weightsResident, let resident {
            container = resident.container
            loadMs = 0
        } else {
            // Local-directory loading has no downloader and cannot fetch model data.
            container = try await LLMModelFactory.shared.loadContainer(from: directory, using: #huggingFaceTokenizerLoader())
            loadMs = Self.milliseconds(since: started)
            if options.warmBrain { resident = Resident(key: model.storageKey, container: container) }
        }
        try Task.checkCancellation()

        var compression: LocalKVCacheCompression = uncompressible.contains(model.storageKey) ? .off : options.compression
        var result: TurnResult
        if options.warmBrain {
            do {
                result = try await warmTurn(container: container, question: question, turns: turns, compression: compression, started: started)
            } catch let error as KVCacheConfigurationError where compression != .off {
                runnerLog.notice("KV compression unavailable for \(model.id, privacy: .public): \(error.localizedDescription, privacy: .public); using a full cache")
                uncompressible.insert(model.storageKey)
                compression = .off
                result = try await warmTurn(container: container, question: question, turns: turns, compression: compression, started: started)
            }
        } else {
            compression = .off
            result = try await coldTurn(container: container, question: question, turns: turns, started: started)
        }
        try Task.checkCancellation()

        let memory = DeviceMemoryProbe.footprint()
        let metrics = LocalTurnMetrics(
            mode: options.warmBrain ? "warm" : "cold", model: model.id, reusedSession: result.reused,
            loadMs: loadMs, firstTokenMs: result.firstTokenMs, totalMs: Self.milliseconds(since: started),
            promptTokens: result.info?.promptTokenCount ?? 0, cachedPromptTokens: result.info?.cachedPromptTokenCount ?? 0,
            promptTokensPerSecond: Self.finite(result.info?.promptTokensPerSecond),
            generatedTokens: result.info?.generationTokenCount ?? 0, tokensPerSecond: Self.finite(result.info?.tokensPerSecond),
            footprintMB: Int(memory.current / 1_048_576), peakFootprintMB: Int(memory.peak / 1_048_576),
            mlxPeakMB: Memory.peakMemory / 1_048_576, kvCache: compression.rawValue,
            compute: compute.unit.rawValue, computeReason: compute.reason)
        lastMetrics = metrics
        runnerLog.notice("\(metrics.logLine, privacy: .public)")
        return result.reply
    }

    /// Unloads the model and every warm conversation. Waits for a running
    /// turn to finish first.
    func release(reason: String) {
        if busy { releasePending = true } else { releaseNow(reason: reason) }
    }

    private func releaseNow(reason: String) {
        releasePending = false
        guard resident != nil || !sessions.isEmpty else { return }
        runnerLog.notice("Releasing local model: \(reason, privacy: .public)")
        sessions.removeAll()
        resident = nil
        Memory.clearCache()
    }

    private func parameters(_ compression: LocalKVCacheCompression) -> GenerateParameters {
        switch compression {
        case .off:
            return GenerateParameters(maxTokens: LocalWarmBrain.replyTokens)
        case .balanced:
            // Allow layers the strategy cannot compress (sliding-window or
            // recurrent layers in some catalog models) to stay full precision.
            return GenerateParameters(maxTokens: LocalWarmBrain.replyTokens,
                                      kvCache: KVCacheConfiguration(strategy: .turboQuant(.balanced), compatibility: .allowPartial))
        }
    }

    private func warmTurn(container: ModelContainer, question: String, turns: [OnDeviceTurn],
                          compression: LocalKVCacheCompression, started: ContinuousClock.Instant) async throws -> TurnResult {
        let instructions = LocalWarmBrain.instructions
        let warm: WarmSession
        var reused = false
        if let index = sessions.lastIndex(where: {
            $0.compression == compression
                && LocalWarmBrain.canContinue(sessionTurns: $0.turns, windowTurns: $0.window, incoming: turns,
                                              instructions: instructions, question: question)
        }) {
            warm = sessions.remove(at: index)
            reused = true
        } else {
            let seed = LocalWarmBrain.seedTurns(turns, instructions: instructions, question: question)
            let history: [MLXLMCommon.Chat.Message] = seed.map { $0.role == .user ? .user($0.text) : .assistant($0.text) }
            let session = ChatSession(container, instructions: instructions, history: history,
                                      generateParameters: parameters(compression),
                                      additionalContext: ["enable_thinking": false])
            warm = WarmSession(session: session, compression: compression, turns: turns, window: seed)
        }
        // A failed or cancelled turn throws out of here before the session is
        // put back: its cache no longer provably matches the transcript, so
        // the next turn rebuilds from the transcript instead.
        var result = TurnResult(reused: reused)
        for try await item in warm.session.streamDetails(to: LocalWarmBrain.clippedQuestion(question, instructions: instructions)) {
            if let chunk = item.chunk {
                if result.firstTokenMs == nil { result.firstTokenMs = Self.milliseconds(since: started) }
                result.reply += chunk
            }
            if let info = item.info { result.info = info }
            try Task.checkCancellation()
        }
        try Task.checkCancellation()
        let newTurns = [OnDeviceTurn(role: .user, text: question), OnDeviceTurn(role: .assistant, text: result.reply)]
        warm.turns = turns + newTurns
        warm.window += newTurns
        sessions.append(warm)
        if sessions.count > LocalWarmBrain.maxWarmSessions { sessions.removeFirst(sessions.count - LocalWarmBrain.maxWarmSessions) }
        return result
    }

    /// The pre-Warm Brain path, unchanged: flattened transcript, fresh
    /// session, full-precision cache, model dropped after the turn.
    private func coldTurn(container: ModelContainer, question: String, turns: [OnDeviceTurn],
                          started: ContinuousClock.Instant) async throws -> TurnResult {
        let request = OnDeviceAction.standaloneAnswer(question: question).request(transcript: turns, contextSize: LocalWarmBrain.contextTokens)
        let session = ChatSession(container, instructions: request.instructions,
                                  generateParameters: parameters(.off),
                                  additionalContext: ["enable_thinking": false])
        var result = TurnResult()
        for try await item in session.streamDetails(to: request.prompt) {
            if let chunk = item.chunk {
                if result.firstTokenMs == nil { result.firstTokenMs = Self.milliseconds(since: started) }
                result.reply += chunk
            }
            if let info = item.info { result.info = info }
            try Task.checkCancellation()
        }
        return result
    }

    private static func milliseconds(since start: ContinuousClock.Instant) -> Int {
        let elapsed = ContinuousClock.now - start
        return Int(elapsed.components.seconds * 1000 + elapsed.components.attoseconds / 1_000_000_000_000_000)
    }

    private static func finite(_ value: Double?) -> Double {
        guard let value, value.isFinite else { return 0 }
        return (value * 10).rounded() / 10
    }
}

struct LocalizedModelError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

@MainActor @Observable
final class DownloadedModels {
    static let warmBrainKey = "localModelWarmBrain"

    let store: DownloadedModelStore
    /// Usable process memory measured once at launch; sizes model fit and
    /// the suggestion. The runner still checks live memory before each turn.
    let memoryBudget: LocalMemoryBudget
    init() {
        memoryBudget = DeviceMemoryProbe.measure()
#if DEBUG
        // Off unless launched with -atomic-memory-probe; logs only.
        MemoryHeadroomProbe.startIfEnabled()
#endif
        warmBrain = UserDefaults.standard.object(forKey: Self.warmBrainKey) as? Bool ?? true
        computePreference = UserDefaults.standard.string(forKey: LocalComputePreference.storageKey)
            .flatMap(LocalComputePreference.init(rawValue:)) ?? .default
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-local-chat-preview") {
            store = DownloadedModelStore(root: FileManager.default.temporaryDirectory.appendingPathComponent("preview-local-models"))
            observeMemoryPressure()
            return
        }
#endif
        store = DownloadedModelStore.applicationSupport()
        observeMemoryPressure()
    }
    private let runner = DownloadedModelRunner()
    private let voiceEngine = LocalVoiceEngine()
    private(set) var installed: Set<String> = []
    private(set) var downloading: String?
    private(set) var completedBytes: Int64 = 0
    private(set) var totalBytes: Int64 = 0
    private(set) var generating = false
    private(set) var lastMetrics: LocalTurnMetrics?
    var error: String?
    /// Keep the model loaded between messages (Warm Brain). On by default.
    var warmBrain: Bool {
        didSet {
            UserDefaults.standard.set(warmBrain, forKey: Self.warmBrainKey)
            if !warmBrain { releaseModel(reason: "Warm Brain turned off") }
        }
    }
    var computePreference: LocalComputePreference {
        didSet { UserDefaults.standard.set(computePreference.rawValue, forKey: LocalComputePreference.storageKey) }
    }
    /// What Automatic resolves to for a normal chat reply on this build.
    var computeDecision: LocalComputeDecision {
        LocalComputePlanner.decide(preference: computePreference, expectedReplyTokens: LocalWarmBrain.replyTokens,
                                   deviceIsHot: ProcessInfo.processInfo.thermalState == .serious)
    }
    private var downloadTask: Task<Void, Never>?
    @ObservationIgnored private var pressureObservers: [NSObjectProtocol] = []

    private func observeMemoryPressure() {
        // A resident model is the largest thing this app holds. Give it back
        // on a memory warning or when Atomic leaves the screen, so iOS does
        // not end the whole app to reclaim it.
        let center = NotificationCenter.default
        pressureObservers = [
            center.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.releaseModel(reason: "memory warning"); self?.releaseVoice(reason: "memory warning") }
            },
            center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.releaseModel(reason: "app in background"); self?.releaseVoice(reason: "app in background") }
            },
        ]
    }

    func releaseModel(reason: String) {
        let runner = runner
        Task { await runner.release(reason: reason) }
    }

    func refresh() async {
        do { try await store.discardInterruptedDownload() }
        catch { self.error = error.localizedDescription }
        var ids: Set<String> = []
        for model in DownloadableModel.catalog + DownloadableModel.voiceCatalog {
            if await store.installedDirectory(model) != nil { ids.insert(model.id) }
        }
        installed = ids
    }
    func download(_ model: DownloadableModel) {
        guard downloading == nil, !generating else { return }
        error = nil; downloading = model.id; completedBytes = 0; totalBytes = model.downloadBytes
        downloadTask = Task {
            defer { downloading = nil; downloadTask = nil }
            do {
                try await store.download(model) { done, total in
                    Task { @MainActor [weak self] in
                        guard self?.downloading == model.id else { return }
                        self?.completedBytes = max(self?.completedBytes ?? 0, done); self?.totalBytes = total
                    }
                }
                await refresh()
            } catch is CancellationError {
            } catch let failure as URLError where failure.code == .cancelled {
            } catch { self.error = error.localizedDescription }
        }
    }
    func cancelDownload() { downloadTask?.cancel() }
    func remove(_ model: DownloadableModel) async {
        guard downloading == nil, !generating else { return }
        await runner.release(reason: "removing \(model.id)")
        await voiceEngine.release(reason: "removing \(model.id)")
        do { try await store.remove(model); await refresh() }
        catch { self.error = error.localizedDescription }
    }
    func respond(model: DownloadableModel, question: String, turns: [OnDeviceTurn]) async throws -> String {
        guard !generating, downloading == nil else { throw DownloadedModelError.busy }
        generating = true
        defer { generating = false }
        guard let directory = await store.installedDirectory(model) else { throw DownloadedModelError.notInstalled }
        let options = LocalRunOptions(warmBrain: warmBrain, compute: computePreference)
        let reply = try await runner.respond(model: model, directory: directory, question: question, turns: turns, options: options)
        lastMetrics = await runner.lastMetrics
        return reply
    }

    // MARK: - On-device voice

    /// The speech model voice mode can read replies with.
    var voiceModel: DownloadableModel? { DownloadableModel.voiceCatalog.first }
    var voiceInstalled: Bool { voiceModel.map { installed.contains($0.id) } ?? false }

    /// One utterance as WAV audio, read by the downloaded speech model.
    func voiceSpeech(_ text: String, speaker: LocalVoice.Speaker) async throws -> Data {
        guard let voice = voiceModel, let directory = await store.installedDirectory(voice) else {
            throw DownloadedModelError.notInstalled
        }
        return try await voiceEngine.speech(text, speaker: speaker, model: voice, directory: directory)
    }

    func releaseVoice(reason: String) {
        let engine = voiceEngine
        Task { await engine.release(reason: reason) }
    }
}
