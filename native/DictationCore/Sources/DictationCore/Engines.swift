// Which speech engine a take uses (decision 5): Apple's SpeechAnalyzer on
// macOS 26 and later, Parakeet (FluidAudio, Mabel's engine) on macOS 14 and
// 15 or when the person picks it. Both run on this Mac only. A missing model
// is reported as "download it in Settings", never as an empty take.
import Foundation

public enum EngineKind: String, Codable, Sendable {
    case apple
    case parakeet
}

public struct EngineAvailability: Equatable, Sendable {
    /// macOS 26+ and the dictation language is one Apple's transcriber knows.
    public var appleSupported: Bool
    /// Apple's speech model for that language is on this Mac.
    public var appleInstalled: Bool
    /// Apple silicon (Parakeet runs on the Neural Engine).
    public var parakeetSupported: Bool
    /// Parakeet's model files are downloaded.
    public var parakeetInstalled: Bool

    public init(appleSupported: Bool, appleInstalled: Bool, parakeetSupported: Bool, parakeetInstalled: Bool) {
        self.appleSupported = appleSupported
        self.appleInstalled = appleInstalled
        self.parakeetSupported = parakeetSupported
        self.parakeetInstalled = parakeetInstalled
    }
}

public enum EngineDecision: Equatable, Sendable {
    case use(EngineKind)
    case needsDownload(EngineKind)
    case unsupported
}

public enum EnginePolicy {
    public static func decide(_ choice: HelperConfig.EngineChoice, _ available: EngineAvailability) -> EngineDecision {
        switch choice {
        case .apple:
            return available.appleInstalled && available.appleSupported ? .use(.apple)
                : available.appleSupported ? .needsDownload(.apple) : .unsupported
        case .parakeet:
            return available.parakeetInstalled && available.parakeetSupported ? .use(.parakeet)
                : available.parakeetSupported ? .needsDownload(.parakeet) : .unsupported
        case .auto:
            if available.appleSupported && available.appleInstalled { return .use(.apple) }
            if available.parakeetSupported && available.parakeetInstalled { return .use(.parakeet) }
            if available.appleSupported { return .needsDownload(.apple) }
            if available.parakeetSupported { return .needsDownload(.parakeet) }
            return .unsupported
        }
    }
}

/// Cuts Parakeet's audio into chunks it transcribes one at a time, so text
/// shows up while the person talks and a long take never becomes one huge
/// decode (Mabel PR #37: 20 s isolated chunks, no carried-over context).
public struct ChunkPlanner: Sendable {
    public let sampleRate: Int
    public let minimumSeconds: Double
    public let maximumSeconds: Double
    public let silenceSeconds: Double
    public let silenceLevel: Float
    private var samples: [Float] = []

    public init(sampleRate: Int = 16_000, minimumSeconds: Double = 5, maximumSeconds: Double = 20,
                silenceSeconds: Double = 0.4, silenceLevel: Float = 0.01) {
        self.sampleRate = sampleRate
        self.minimumSeconds = minimumSeconds
        self.maximumSeconds = maximumSeconds
        self.silenceSeconds = silenceSeconds
        self.silenceLevel = silenceLevel
    }

    public var bufferedSeconds: Double { Double(samples.count) / Double(sampleRate) }
    /// Audio not yet cut into a chunk (for a preview of the words so far).
    public var buffered: [Float] { samples }

    /// Add audio; returns any chunks that are ready.
    public mutating func append(_ newSamples: [Float]) -> [[Float]] {
        samples.append(contentsOf: newSamples)
        var ready: [[Float]] = []
        while let cut = cutPoint() {
            ready.append(Array(samples[..<cut]))
            samples.removeFirst(cut)
        }
        return ready
    }

    /// Whatever is left at the end of the take (nil when it is silence or tiny).
    public mutating func flush() -> [Float]? {
        defer { samples.removeAll() }
        guard Double(samples.count) / Double(sampleRate) >= 0.3, rms(samples[...]) >= silenceLevel / 2 else { return nil }
        return samples
    }

    private func cutPoint() -> Int? {
        let minimum = Int(minimumSeconds * Double(sampleRate))
        let maximum = Int(maximumSeconds * Double(sampleRate))
        guard samples.count >= minimum else { return nil }
        if samples.count >= maximum { return maximum }
        let window = Int(silenceSeconds * Double(sampleRate))
        let tail = samples[(samples.count - window)...]
        return rms(tail) < silenceLevel ? samples.count : nil
    }

    func rms(_ slice: ArraySlice<Float>) -> Float {
        guard !slice.isEmpty else { return 0 }
        let sum = slice.reduce(Float(0)) { $0 + $1 * $1 }
        return (sum / Float(slice.count)).squareRoot()
    }
}
