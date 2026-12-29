// Readings from the debug-only memory probe (App/MemoryHeadroomProbe.swift)
// and the model-size rule that reads them. Pure: nothing here calls Darwin
// APIs, so it is unit-tested with `swift test` on any machine.
//
// Research and citations: docs/specs/ios-local-model-memory/research.md.
// This builds on the launch-time `LocalMemoryBudget` from PR #459. That
// budget is one sample; the probe keeps sampling, records memory pressure
// and memory warnings, and checks whether the increased-memory-limit
// entitlement is actually provisioned. The picker is not wired into the
// shipping model choice: it only feeds the probe's log line.
import Foundation

// MARK: - Reading

/// Worst memory pressure the probe saw, from the dispatch memory-pressure
/// source (`DispatchSource.MemoryPressureEvent`).
public enum LocalMemoryPressure: Int, Codable, Sendable, Comparable, CaseIterable {
    case normal = 0, warning = 1, critical = 2

    public static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }

    public var label: String {
        switch self {
        case .normal: "normal"
        case .warning: "warning"
        case .critical: "critical"
        }
    }
}

/// One sample of the process's own memory numbers.
public struct LocalMemorySample: Codable, Sendable, Equatable {
    /// Seconds since boot when sampled (`ProcessInfo.systemUptime`).
    public let uptimeSeconds: Double
    /// `os_proc_available_memory()`. Zero when not an app (the simulator,
    /// tests) or when the process is already over its limit.
    public let availableBytes: Int64
    /// `phys_footprint`, the number the limit is enforced against.
    public let footprintBytes: Int64

    public init(uptimeSeconds: Double, availableBytes: Int64, footprintBytes: Int64) {
        self.uptimeSeconds = uptimeSeconds
        self.availableBytes = availableBytes
        self.footprintBytes = footprintBytes
    }

    /// Apple documents the available value as "the current memory limit minus
    /// the memory footprint", so limit = available + footprint. Zero when
    /// unmeasured.
    public var limitBytes: Int64 {
        availableBytes > 0 ? availableBytes + max(0, footprintBytes) : 0
    }
}

/// Whether the increased-memory-limit entitlement is in effect for this
/// build, as far as an app can tell. iOS has no public API that reads the
/// signed entitlements back, so this combines two pieces of evidence.
public enum LocalIncreasedMemoryLimitState: String, Codable, Sendable {
    /// The build asks for it (Info.plist marker set beside the entitlement)
    /// and the embedded provisioning profile grants it.
    case provisioned
    /// The build asks for it but the embedded profile does not grant it, so
    /// the signature cannot carry it: the App ID is missing the capability.
    case requestedNotProvisioned
    /// The build does not ask for it.
    case notRequested
    /// No way to tell: no embedded profile (App Store and TestFlight builds
    /// strip it, the simulator has none) or the marker is missing.
    case unknown
}

public enum LocalIncreasedMemoryLimitEvidence {
    public static let entitlementKey = "com.apple.developer.kernel.increased-memory-limit"

    /// Whether an `embedded.mobileprovision` grants the entitlement. The
    /// file is CMS-signed data with an XML property list inside; this reads
    /// the plist and does not verify the signature. Nil when no plist could
    /// be read, false when the plist has no such entitlement.
    public static func profileGrants(_ profile: Data) -> Bool? {
        guard let start = profile.range(of: Data("<?xml".utf8)),
              let end = profile.range(of: Data("</plist>".utf8), in: start.lowerBound..<profile.endIndex) else { return nil }
        let plistData = profile.subdata(in: start.lowerBound..<end.upperBound)
        guard let plist = try? PropertyListSerialization.propertyList(from: plistData, format: nil) as? [String: Any] else { return nil }
        guard let entitlements = plist["Entitlements"] as? [String: Any] else { return false }
        return entitlements[entitlementKey] as? Bool ?? false
    }

    public static func state(requested: Bool?, profileGrants: Bool?) -> LocalIncreasedMemoryLimitState {
        switch (requested, profileGrants) {
        case (false?, _): .notRequested
        case (true?, true?): .provisioned
        case (true?, false?): .requestedNotProvisioned
        default: .unknown
        }
    }
}

/// Everything the probe saw since it started.
public struct LocalMemoryProbeReading: Codable, Sendable, Equatable {
    public var samples: [LocalMemorySample]
    public var worstPressure: LocalMemoryPressure
    /// `UIApplication.didReceiveMemoryWarningNotification` count.
    public var memoryWarnings: Int
    /// `ProcessInfo.physicalMemory`.
    public var physicalBytes: Int64
    public var increasedMemoryLimit: LocalIncreasedMemoryLimitState

    /// Samples kept; older ones are dropped first. At one sample every five
    /// seconds this is one hour.
    public static let maxSamples = 720

    public init(samples: [LocalMemorySample] = [], worstPressure: LocalMemoryPressure = .normal, memoryWarnings: Int = 0,
                physicalBytes: Int64, increasedMemoryLimit: LocalIncreasedMemoryLimitState) {
        self.samples = samples
        self.worstPressure = worstPressure
        self.memoryWarnings = memoryWarnings
        self.physicalBytes = physicalBytes
        self.increasedMemoryLimit = increasedMemoryLimit
    }

    public mutating func record(_ sample: LocalMemorySample) {
        samples.append(sample)
        if samples.count > Self.maxSamples { samples.removeFirst(samples.count - Self.maxSamples) }
    }

    public mutating func record(pressure: LocalMemoryPressure) {
        worstPressure = max(worstPressure, pressure)
    }

    private var measured: [LocalMemorySample] { samples.filter { $0.limitBytes > 0 } }

    /// The lowest limit seen. Apple says the limit can change while the app
    /// runs, so the picker trusts the worst case, not the latest sample.
    public var lowestLimitBytes: Int64 { measured.map(\.limitBytes).min() ?? 0 }
    public var highestLimitBytes: Int64 { measured.map(\.limitBytes).max() ?? 0 }
    public var lowestAvailableBytes: Int64 { measured.map(\.availableBytes).min() ?? 0 }
    public var peakFootprintBytes: Int64 { samples.map(\.footprintBytes).max() ?? 0 }

    /// A memory warning counts as at least `.warning` even if the dispatch
    /// source missed it (the two are delivered separately).
    public var effectivePressure: LocalMemoryPressure {
        memoryWarnings > 0 ? max(worstPressure, .warning) : worstPressure
    }
}

// MARK: - Model-size rule

public struct LocalModelSizePick: Sendable, Equatable {
    public enum Outcome: String, Sendable {
        /// The best-ranked model that fits with the 1 GiB process headroom.
        case fits
        /// Only the working set fits, no headroom. Never chosen under pressure.
        case tight
        /// Measured, but no model fits.
        case nothingFits
        /// No sample had a usable limit (simulator, tests): use the
        /// launch-time rule from PR #459 instead.
        case unmeasured
    }

    public let modelID: String?
    public let outcome: Outcome
    /// The memory the rule allowed the model to use, after the pressure cut.
    public let ceilingBytes: Int64
    public let reason: String
}

public enum LocalModelSizePicker {
    /// Share of the lowest limit trusted under each pressure level. These
    /// are starting values, not measured ones: tune them from probe logs.
    public static func trustedShare(_ pressure: LocalMemoryPressure) -> Double {
        switch pressure {
        case .normal: 1.0
        case .warning: 0.75
        case .critical: 0.5
        }
    }

    /// Memory the rule lets a model use: the lowest limit seen, cut by the
    /// worst pressure seen.
    public static func ceilingBytes(_ reading: LocalMemoryProbeReading) -> Int64 {
        Int64(Double(reading.lowestLimitBytes) * trustedShare(reading.effectivePressure))
    }

    /// Bytes for a dense full-attention KV cache, using the formula in
    /// mlx-swift-lm's wired-memory article: 2 x kvHeads x headDim x tokens x
    /// layers x bytesPerElement, divided by the cache compression ratio.
    public static func kvCacheBytes(layers: Int, kvHeads: Int, headDim: Int, tokens: Int,
                                    bytesPerElement: Double = 2, compressionRatio: Double = 1) -> Int64 {
        guard layers > 0, kvHeads > 0, headDim > 0, tokens > 0, bytesPerElement > 0, compressionRatio >= 1 else { return 0 }
        let raw = 2.0 * Double(kvHeads) * Double(headDim) * Double(tokens) * Double(layers) * bytesPerElement
        return Int64((raw / compressionRatio).rounded(.up))
    }

    /// The best-ranked model (catalog order) for this reading.
    ///
    /// - `extraResidentBytes`: memory kept beside the weights between turns,
    ///   such as warm conversation caches (see `kvCacheBytes`).
    /// - `fits`: working set (weights x 1.25 + 512 MiB) + extra + 1 GiB
    ///   headroom fits the ceiling.
    /// - `tight`: working set + extra fits with no headroom, and only when
    ///   no pressure or memory warning was seen.
    public static func pick(reading: LocalMemoryProbeReading, models: [DownloadableModel],
                            extraResidentBytes: Int64 = 0) -> LocalModelSizePick {
        let pressure = reading.effectivePressure
        guard reading.lowestLimitBytes > 0 else {
            return LocalModelSizePick(modelID: nil, outcome: .unmeasured, ceilingBytes: 0,
                                      reason: "no usable memory sample; use the launch-time rule")
        }
        let ceiling = ceilingBytes(reading)
        let extra = max(0, extraResidentBytes)
        let sized = models.filter { $0.weightsBytes > 0 }
        let pressureNote = pressure == .normal ? "" : ", \(pressure.label) pressure seen"
        let mb = { (bytes: Int64) in bytes / (1024 * 1024) }
        if let model = sized.first(where: { $0.requiredWorkingBytes + extra + LocalModelMemoryFit.processHeadroomBytes <= ceiling }) {
            return LocalModelSizePick(modelID: model.id, outcome: .fits, ceilingBytes: ceiling,
                                      reason: "fits \(mb(ceiling)) MB with headroom\(pressureNote)")
        }
        if pressure == .normal, let model = sized.first(where: { $0.requiredWorkingBytes + extra <= ceiling }) {
            return LocalModelSizePick(modelID: model.id, outcome: .tight, ceilingBytes: ceiling,
                                      reason: "fits \(mb(ceiling)) MB with no headroom")
        }
        return LocalModelSizePick(modelID: nil, outcome: .nothingFits, ceilingBytes: ceiling,
                                  reason: "nothing fits \(mb(ceiling)) MB\(pressureNote)")
    }
}

// MARK: - Log line

extension LocalMemoryProbeReading {
    /// One stable, greppable line: `ATOMIC_MEMORY_PROBE {json}` with sorted keys.
    public func logLine(trigger: String, pick: LocalModelSizePick) -> String {
        let mb = { (bytes: Int64) in bytes / (1024 * 1024) }
        let fields: [String: Any] = [
            "trigger": trigger,
            "samples": samples.count,
            "lowestLimitMB": mb(lowestLimitBytes),
            "highestLimitMB": mb(highestLimitBytes),
            "lowestAvailableMB": mb(lowestAvailableBytes),
            "peakFootprintMB": mb(peakFootprintBytes),
            "physicalMB": mb(physicalBytes),
            "pressure": effectivePressure.label,
            "memoryWarnings": memoryWarnings,
            "increasedMemoryLimit": increasedMemoryLimit.rawValue,
            "pick": pick.modelID ?? "none",
            "pickOutcome": pick.outcome.rawValue,
            "ceilingMB": mb(pick.ceilingBytes),
        ]
        let data = (try? JSONSerialization.data(withJSONObject: fields, options: [.sortedKeys])) ?? Data("{}".utf8)
        return "ATOMIC_MEMORY_PROBE " + (String(data: data, encoding: .utf8) ?? "{}")
    }
}
