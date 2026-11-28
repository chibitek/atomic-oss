// Deterministic policy for downloaded (MLX) models on iPhone and iPad.
// No inference happens here: these are the rules the app's runner follows,
// kept in CompanionCore so they are unit-tested without Metal or MLX.
//
// Three decisions live here:
// 1. Warm Brain: when a loaded model and its conversation (KV) cache may be
//    reused for the next message instead of reloading and re-prefilling.
// 2. Compute unit: GPU for short bursts, Neural Engine for long or sustained
//    generation, with an explicit fallback when the Neural Engine path is not
//    built.
// 3. Memory budget: model fit and recommendation from the usable memory the
//    process measured at launch, not from the device's total RAM.
import Foundation

// MARK: - Warm Brain

/// Rules for keeping one model resident and continuing a conversation's
/// KV cache across messages.
public enum LocalWarmBrain {
    /// Context window the runner shapes requests to. Unchanged from the cold
    /// path so memory use per conversation is comparable before and after.
    public static let contextTokens = 2048
    /// Output tokens per reply. Unchanged from the cold path.
    public static let replyTokens = 256
    /// Warm conversations kept at once (standalone chat plus one phone thread).
    /// Each holds its own compressed KV cache; older ones are dropped first.
    public static let maxWarmSessions = 2
    /// Free memory still required before a turn on an already resident model:
    /// room for the new KV entries and activations, not a second copy of the weights.
    public static let residentHeadroomBytes: Int64 = 256 * 1024 * 1024

    /// Input tokens allowed for instructions, history and the new question.
    public static var inputBudget: Int { OnDeviceBudget.inputBudget(contextSize: contextTokens) }

    /// Free memory to require before this turn. A cold load needs the whole
    /// working set; a resident model needs only headroom for the turn.
    public static func requiredFreeBytes(model: DownloadableModel, weightsResident: Bool) -> Int64 {
        weightsResident ? residentHeadroomBytes : model.requiredWorkingBytes
    }

    /// The question as the model sees it: clipped like the cold path so a
    /// single huge paste cannot overflow the context.
    public static func clippedQuestion(_ question: String, instructions: String) -> String {
        let room = inputBudget - OnDeviceBudget.estimateTokens(instructions) - 50
        return OnDeviceBudget.clip(question, tokens: max(0, room))
    }

    /// Estimated input tokens for a conversation continued with `question`.
    public static func estimatedTokens(instructions: String, turns: [OnDeviceTurn], question: String) -> Int {
        OnDeviceBudget.estimateTokens(instructions)
            + turns.reduce(0) { $0 + OnDeviceBudget.estimateTokens($1.text) + 4 }
            + OnDeviceBudget.estimateTokens(question) + 4
    }

    /// The most recent turns a fresh session is seeded with: as many as fit
    /// the input budget beside the instructions and the new question, oldest
    /// dropped first, never starting on an assistant turn.
    public static func seedTurns(_ turns: [OnDeviceTurn], instructions: String, question: String) -> [OnDeviceTurn] {
        var kept = turns
        while !kept.isEmpty, estimatedTokens(instructions: instructions, turns: kept, question: question) > inputBudget {
            kept.removeFirst()
        }
        while kept.first?.role == .assistant { kept.removeFirst() }
        return kept
    }

    /// A warm session may answer the next message only when the transcript it
    /// has already seen is exactly the one the app sends now (no edits,
    /// deletions, or another conversation), and the turns actually in its
    /// cache (`windowTurns`, which may omit old turns trimmed at seeding)
    /// plus the new question still fit the budget. Otherwise the runner
    /// rebuilds from `seedTurns`.
    public static func canContinue(sessionTurns: [OnDeviceTurn], windowTurns: [OnDeviceTurn],
                                   incoming: [OnDeviceTurn], instructions: String, question: String) -> Bool {
        sessionTurns == incoming
            && estimatedTokens(instructions: instructions, turns: windowTurns, question: question) <= inputBudget
    }

    /// System instructions for standalone downloaded-model chat, shared with
    /// the cold path.
    public static var instructions: String { OnDeviceAction.standaloneAnswer(question: "").instructions }
}

/// How the conversation (KV) cache is stored in memory while warm.
/// The runner maps these to mlx-swift-lm's typed KV cache configuration.
public enum LocalKVCacheCompression: String, CaseIterable, Codable, Sendable {
    /// Full fp16 cache. Used when compression fails for a model.
    case off
    /// mlx-swift-lm `turbo8v3`: 8-bit affine keys, 3-bit TurboQuant values.
    /// The library's recommended default; its docs measure about 2.75x
    /// smaller KV than fp16. Prefill stays fp16 and compresses on first decode.
    case balanced

    public static let `default`: LocalKVCacheCompression = .balanced

    /// Compression ratio published in mlx-swift-lm 3.32.3's KV cache
    /// quantization docs. A library figure, not an on-device measurement.
    public var documentedRatio: Double {
        switch self {
        case .off: 1
        case .balanced: 2.75
        }
    }
}

// MARK: - Compute unit

/// The person's choice in Settings.
public enum LocalComputePreference: String, CaseIterable, Codable, Sendable {
    case automatic, gpu, neuralEngine
    public static let storageKey = "localModelComputePreference"
    public static let `default`: LocalComputePreference = .automatic

    public var label: String {
        switch self {
        case .automatic: "Automatic"
        case .gpu: "GPU"
        case .neuralEngine: "Neural Engine"
        }
    }
}

public enum LocalComputeUnit: String, Sendable, Equatable {
    case gpu, neuralEngine
}

public struct LocalComputeDecision: Sendable, Equatable {
    /// Where this generation should run by policy.
    public let preferred: LocalComputeUnit
    /// Where it actually runs in this build.
    public let unit: LocalComputeUnit
    public let reason: String
}

/// GPU (MLX) for short bursts; Neural Engine for long or sustained replies.
///
/// Community measurements on iPhone 17 Pro (brief [N5]) show MLX on the GPU
/// is fastest for the first seconds but keeps about 38% of its speed after
/// 10 minutes, while a Core ML Neural Engine build keeps about 67% at about
/// half the power. A burst is therefore any reply short enough to finish
/// before the GPU throttles.
public enum LocalComputePlanner {
    /// Replies at or above this many tokens count as sustained. About 20 to
    /// 30 seconds of decoding at phone MLX speeds; the community curve shows
    /// MLX losing a quarter of its speed in about 35 seconds.
    public static let sustainedReplyTokens = 1024

    /// Whether this build contains a Neural Engine text generation path.
    /// mlx-swift-lm runs on Metal (GPU) or the CPU only; a Neural Engine path
    /// needs a Core ML or Core AI model build, which Atomic does not ship yet.
    public static let neuralEngineAvailable = false

    public static func decide(preference: LocalComputePreference,
                              expectedReplyTokens: Int,
                              deviceIsHot: Bool,
                              neuralEngineAvailable: Bool = neuralEngineAvailable) -> LocalComputeDecision {
        let preferred: LocalComputeUnit
        var reason: String
        switch preference {
        case .gpu:
            preferred = .gpu; reason = "set to GPU"
        case .neuralEngine:
            preferred = .neuralEngine; reason = "set to Neural Engine"
        case .automatic:
            if expectedReplyTokens >= sustainedReplyTokens {
                preferred = .neuralEngine; reason = "long reply (\(expectedReplyTokens) tokens)"
            } else if deviceIsHot {
                preferred = .neuralEngine; reason = "device is hot"
            } else {
                preferred = .gpu; reason = "short reply (\(expectedReplyTokens) tokens)"
            }
        }
        if preferred == .neuralEngine, !neuralEngineAvailable {
            reason += "; Neural Engine path not in this build, using GPU"
            return LocalComputeDecision(preferred: preferred, unit: .gpu, reason: reason)
        }
        return LocalComputeDecision(preferred: preferred, unit: preferred, reason: reason)
    }
}

// MARK: - Measured memory budget

/// The process's usable memory, measured once at launch.
public struct LocalMemoryBudget: Sendable, Equatable, Codable {
    /// `os_proc_available_memory()` at measurement time.
    public let availableBytes: Int64
    /// `phys_footprint` of the process at measurement time.
    public let footprintBytes: Int64
    /// `ProcessInfo.physicalMemory`.
    public let physicalBytes: Int64
    /// Whether the build was configured with the increased-memory-limit
    /// entitlement; nil when unknown. iOS cannot read the signed value back.
    public let increasedMemoryLimitRequested: Bool?

    public init(availableBytes: Int64, footprintBytes: Int64, physicalBytes: Int64, increasedMemoryLimitRequested: Bool?) {
        self.availableBytes = availableBytes
        self.footprintBytes = footprintBytes
        self.physicalBytes = physicalBytes
        self.increasedMemoryLimitRequested = increasedMemoryLimitRequested
    }

    /// The jetsam limit as the process sees it: what it already uses plus
    /// what the OS says it may still allocate. Zero when unmeasured.
    public var processLimitBytes: Int64 {
        availableBytes > 0 ? availableBytes + max(0, footprintBytes) : 0
    }

    /// One stable, greppable line for device logs and benchmarks.
    public var logLine: String {
        let mb: (Int64) -> Int64 = { $0 / (1024 * 1024) }
        let entitlement = increasedMemoryLimitRequested.map { $0 ? "yes" : "no" } ?? "unknown"
        return "ATOMIC_MEMORY_BUDGET limit_mb=\(mb(processLimitBytes)) available_mb=\(mb(availableBytes)) footprint_mb=\(mb(footprintBytes)) physical_mb=\(mb(physicalBytes)) increased_memory_limit_requested=\(entitlement)"
    }
}

extension LocalModelMemoryFit {
    /// Headroom kept for the app itself and the conversation cache beyond
    /// the model's own working set.
    public static let processHeadroomBytes: Int64 = 1024 * 1024 * 1024

    /// Fit against the measured process limit. `fits` leaves a 1 GiB margin
    /// beyond the working set (weights x 1.25 + 512 MiB); `tight` fits the
    /// working set with no margin. When the limit could not be measured
    /// (`os_proc_available_memory` returns 0 in the simulator), falls back to
    /// the total-memory rule used before; with neither, fails closed.
    public static func estimate(model: DownloadableModel, budget: LocalMemoryBudget) -> Self {
        let limit = budget.processLimitBytes
        guard limit > 0 else {
            return estimate(sizeBytes: model.weightsBytes, totalMemoryBytes: UInt64(max(0, budget.physicalBytes)))
        }
        guard model.weightsBytes > 0 else { return .unknown }
        let working = model.requiredWorkingBytes
        if working + processHeadroomBytes <= limit { return .fits }
        if working <= limit { return .tight }
        return .tooBig
    }
}

extension DownloadableModel {
    /// The best-ranked model that fits the measured process limit, falling
    /// back to one that fits tight. Nil when nothing fits or nothing could be
    /// measured. Uses the total-memory fallback when the limit is unmeasured.
    public static func recommended(budget: LocalMemoryBudget) -> DownloadableModel? {
        recommended(budget: budget, in: catalog)
    }

    static func recommended(budget: LocalMemoryBudget, in models: [DownloadableModel]) -> DownloadableModel? {
        models.first { LocalModelMemoryFit.estimate(model: $0, budget: budget) == .fits }
            ?? models.first { LocalModelMemoryFit.estimate(model: $0, budget: budget) == .tight }
    }
}
