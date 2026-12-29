import XCTest
@testable import CompanionCore

final class LocalMemoryProbeTests: XCTestCase {
    private let mib: Int64 = 1024 * 1024
    private let gib: Int64 = 1024 * 1024 * 1024

    private func model(_ id: String, weights: Int64) -> DownloadableModel {
        DownloadableModel(id: id, label: id, maker: "", description: "", revision: String(repeating: "a", count: 40),
                          files: [.init(name: "model.safetensors", bytes: weights, sha256: String(repeating: "b", count: 64))])
    }

    /// Ranked best first, like the catalog. Working sets are
    /// weights x 1.25 + 512 MiB: 5.5 GiB, 3 GiB and 1.75 GiB.
    private var ranked: [DownloadableModel] {
        [model("big", weights: 4 * gib), model("mid", weights: 2 * gib), model("small", weights: 1 * gib)]
    }

    private func reading(limits: [Int64], pressure: LocalMemoryPressure = .normal, warnings: Int = 0) -> LocalMemoryProbeReading {
        var reading = LocalMemoryProbeReading(physicalBytes: 12 * gib, increasedMemoryLimit: .provisioned)
        for (index, limit) in limits.enumerated() {
            let footprint: Int64 = 300 * mib
            reading.record(LocalMemorySample(uptimeSeconds: Double(index * 5), availableBytes: limit > 0 ? limit - footprint : 0, footprintBytes: footprint))
        }
        reading.record(pressure: pressure)
        reading.memoryWarnings = warnings
        return reading
    }

    // MARK: Samples

    func testLimitIsAvailablePlusFootprintAndZeroWhenUnmeasured() {
        XCTAssertEqual(LocalMemorySample(uptimeSeconds: 0, availableBytes: 5 * gib, footprintBytes: gib).limitBytes, 6 * gib)
        XCTAssertEqual(LocalMemorySample(uptimeSeconds: 0, availableBytes: 0, footprintBytes: gib).limitBytes, 0)
        XCTAssertEqual(LocalMemorySample(uptimeSeconds: 0, availableBytes: gib, footprintBytes: -5).limitBytes, gib)
    }

    func testReadingTrustsTheLowestLimitAndIgnoresUnmeasuredSamples() {
        let r = reading(limits: [8 * gib, 0, 6 * gib, 7 * gib])
        XCTAssertEqual(r.lowestLimitBytes, 6 * gib)
        XCTAssertEqual(r.highestLimitBytes, 8 * gib)
        XCTAssertEqual(r.lowestAvailableBytes, 6 * gib - 300 * mib)
        XCTAssertEqual(r.peakFootprintBytes, 300 * mib)
    }

    func testReadingKeepsOnlyTheNewestSamples() {
        var r = LocalMemoryProbeReading(physicalBytes: 0, increasedMemoryLimit: .unknown)
        for index in 0..<(LocalMemoryProbeReading.maxSamples + 10) {
            r.record(LocalMemorySample(uptimeSeconds: Double(index), availableBytes: gib, footprintBytes: 0))
        }
        XCTAssertEqual(r.samples.count, LocalMemoryProbeReading.maxSamples)
        XCTAssertEqual(r.samples.first?.uptimeSeconds, 10)
    }

    func testPressureOnlyGetsWorseAndAMemoryWarningCountsAsWarning() {
        var r = reading(limits: [8 * gib])
        r.record(pressure: .critical)
        r.record(pressure: .normal)
        XCTAssertEqual(r.worstPressure, .critical)
        XCTAssertEqual(reading(limits: [8 * gib], warnings: 1).effectivePressure, .warning)
        XCTAssertEqual(reading(limits: [8 * gib], pressure: .critical, warnings: 1).effectivePressure, .critical)
        XCTAssertEqual(reading(limits: [8 * gib]).effectivePressure, .normal)
    }

    // MARK: Entitlement evidence

    private func profile(entitlements: String?) -> Data {
        let inner = entitlements.map { "<key>Entitlements</key><dict>\($0)</dict>" } ?? ""
        let plist = """
        <?xml version="1.0" encoding="UTF-8"?>
        <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
        <plist version="1.0"><dict><key>Name</key><string>Atomic Dev</string>\(inner)</dict></plist>
        """
        // Real profiles wrap the plist in CMS bytes on both sides.
        return Data([0x30, 0x82, 0x1f, 0x00, 0x06, 0x09]) + Data(plist.utf8) + Data([0xa0, 0x82, 0x00, 0xff])
    }

    func testProfileGrantsReadsTheEntitlementInsideSignedBytes() {
        let key = LocalIncreasedMemoryLimitEvidence.entitlementKey
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.profileGrants(profile(entitlements: "<key>\(key)</key><true/>")), true)
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.profileGrants(profile(entitlements: "<key>\(key)</key><false/>")), false)
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.profileGrants(profile(entitlements: "<key>get-task-allow</key><true/>")), false)
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.profileGrants(profile(entitlements: nil)), false)
    }

    func testProfileGrantsIsNilWithoutAReadablePlist() {
        XCTAssertNil(LocalIncreasedMemoryLimitEvidence.profileGrants(Data()))
        XCTAssertNil(LocalIncreasedMemoryLimitEvidence.profileGrants(Data("<?xml version=\"1.0\"?><plist><dict>".utf8)))
        XCTAssertNil(LocalIncreasedMemoryLimitEvidence.profileGrants(Data("<?xml version=\"1.0\"?>not a plist</plist>".utf8)))
    }

    func testEntitlementStateCombinesMarkerAndProfile() {
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.state(requested: true, profileGrants: true), .provisioned)
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.state(requested: true, profileGrants: false), .requestedNotProvisioned)
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.state(requested: true, profileGrants: nil), .unknown)
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.state(requested: false, profileGrants: true), .notRequested)
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.state(requested: nil, profileGrants: true), .unknown)
    }

    // MARK: Picker

    func testPickerChoosesTheBestRankedModelThatFitsWithHeadroom() {
        // 6.5 GiB fits big's 5.5 GiB working set plus 1 GiB headroom exactly.
        let pick = LocalModelSizePicker.pick(reading: reading(limits: [6 * gib + gib / 2]), models: ranked)
        XCTAssertEqual(pick.modelID, "big")
        XCTAssertEqual(pick.outcome, .fits)
        XCTAssertEqual(pick.ceilingBytes, 6 * gib + gib / 2)
    }

    func testPickerUsesTheLowestLimitSeenNotTheLatest() {
        let pick = LocalModelSizePicker.pick(reading: reading(limits: [8 * gib, 4 * gib, 8 * gib]), models: ranked)
        XCTAssertEqual(pick.modelID, "mid")
        XCTAssertEqual(pick.ceilingBytes, 4 * gib)
    }

    func testPickerFallsBackToTightOnlyWithoutPressure() {
        // 5.5 GiB: big fits with no headroom; mid fits with headroom, so mid wins as `fits`.
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [5 * gib + gib / 2]), models: ranked).modelID, "mid")
        // Only `small` exists and 2 GiB holds its 1.75 GiB working set but not the headroom.
        let onlySmall = [model("small", weights: gib)]
        let tight = LocalModelSizePicker.pick(reading: reading(limits: [2 * gib]), models: onlySmall)
        XCTAssertEqual(tight.outcome, .tight)
        XCTAssertEqual(tight.modelID, "small")
        // A memory warning rules tight out (and cuts the ceiling to 1.5 GiB).
        let warned = LocalModelSizePicker.pick(reading: reading(limits: [2 * gib], warnings: 1), models: onlySmall)
        XCTAssertEqual(warned.outcome, .nothingFits)
        XCTAssertNil(warned.modelID)
    }

    func testPressureCutsTheCeiling() {
        XCTAssertEqual(LocalModelSizePicker.ceilingBytes(reading(limits: [8 * gib])), 8 * gib)
        XCTAssertEqual(LocalModelSizePicker.ceilingBytes(reading(limits: [8 * gib], pressure: .warning)), 6 * gib)
        XCTAssertEqual(LocalModelSizePicker.ceilingBytes(reading(limits: [8 * gib], pressure: .critical)), 4 * gib)
        // 8 GiB normally fits big; under critical pressure (4 GiB) only mid does.
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [8 * gib]), models: ranked).modelID, "big")
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [8 * gib], pressure: .critical), models: ranked).modelID, "mid")
    }

    func testExtraResidentBytesCountAgainstTheCeiling() {
        let r = reading(limits: [6 * gib + gib / 2])
        XCTAssertEqual(LocalModelSizePicker.pick(reading: r, models: ranked).modelID, "big")
        XCTAssertEqual(LocalModelSizePicker.pick(reading: r, models: ranked, extraResidentBytes: 1).modelID, "mid")
        XCTAssertEqual(LocalModelSizePicker.pick(reading: r, models: ranked, extraResidentBytes: -gib).modelID, "big")
    }

    func testPickerIsUnmeasuredWithoutAUsableSampleAndSkipsUnsizedModels() {
        let none = LocalModelSizePicker.pick(reading: reading(limits: [0, 0]), models: ranked)
        XCTAssertEqual(none.outcome, .unmeasured)
        XCTAssertNil(none.modelID)
        let empty = LocalModelSizePicker.pick(reading: LocalMemoryProbeReading(physicalBytes: 0, increasedMemoryLimit: .unknown), models: ranked)
        XCTAssertEqual(empty.outcome, .unmeasured)
        let unsized = DownloadableModel(id: "nofiles", label: "x", maker: "", description: "", revision: "r", files: [])
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [16 * gib]), models: [unsized] + ranked).modelID, "big")
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [gib]), models: ranked).outcome, .nothingFits)
    }

    func testPickerWorksOnTheShippedCatalog() {
        // Whatever the catalog holds, a huge limit picks its first sized model
        // and a tiny one picks nothing.
        let catalog = DownloadableModel.catalog
        guard let first = catalog.first(where: { $0.weightsBytes > 0 }) else { return XCTFail("catalog is empty") }
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [64 * gib]), models: catalog).modelID, first.id)
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [512 * mib]), models: catalog).outcome, .nothingFits)
    }

    // MARK: KV cache size

    func testKVCacheBytesFollowsTheDenseAttentionFormula() {
        // Illustrative shape: 28 layers, 8 KV heads, head dim 128, 2,048 tokens,
        // fp16: 2 x 8 x 128 x 2048 x 28 x 2 bytes = 224 MiB.
        XCTAssertEqual(LocalModelSizePicker.kvCacheBytes(layers: 28, kvHeads: 8, headDim: 128, tokens: 2048), 224 * mib)
        // 2.75x compression (mlx-swift-lm's documented turbo8v3 ratio).
        let compressed = LocalModelSizePicker.kvCacheBytes(layers: 28, kvHeads: 8, headDim: 128, tokens: 2048, compressionRatio: 2.75)
        XCTAssertEqual(compressed, Int64((Double(224 * mib) / 2.75).rounded(.up)))
        XCTAssertEqual(LocalModelSizePicker.kvCacheBytes(layers: 28, kvHeads: 8, headDim: 128, tokens: 2048, bytesPerElement: 0.5), 56 * mib)
    }

    func testKVCacheBytesIsZeroForNonsenseShapes() {
        XCTAssertEqual(LocalModelSizePicker.kvCacheBytes(layers: 0, kvHeads: 8, headDim: 128, tokens: 10), 0)
        XCTAssertEqual(LocalModelSizePicker.kvCacheBytes(layers: 2, kvHeads: 8, headDim: 128, tokens: -1), 0)
        XCTAssertEqual(LocalModelSizePicker.kvCacheBytes(layers: 2, kvHeads: 8, headDim: 128, tokens: 10, compressionRatio: 0.5), 0)
    }

    // MARK: Log line

    func testLogLineIsOneGreppableJSONLine() throws {
        let r = reading(limits: [6 * gib], warnings: 2)
        let pick = LocalModelSizePicker.pick(reading: r, models: ranked)
        let line = r.logLine(trigger: "memory_warning", pick: pick)
        XCTAssertTrue(line.hasPrefix("ATOMIC_MEMORY_PROBE {"))
        XCTAssertFalse(line.contains("\n"))
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(line.dropFirst("ATOMIC_MEMORY_PROBE ".count).utf8)) as? [String: Any])
        XCTAssertEqual(json["trigger"] as? String, "memory_warning")
        XCTAssertEqual(json["pressure"] as? String, "warning")
        XCTAssertEqual(json["memoryWarnings"] as? Int, 2)
        XCTAssertEqual(json["lowestLimitMB"] as? Int, 6 * 1024)
        XCTAssertEqual(json["ceilingMB"] as? Int, Int(Double(6 * 1024) * 0.75))
        XCTAssertEqual(json["increasedMemoryLimit"] as? String, "provisioned")
        XCTAssertEqual(json["pick"] as? String, pick.modelID ?? "none")
    }
}
