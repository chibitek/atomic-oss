import XCTest
@testable import CompanionCore

/// Edge cases for the model-size rule (`LocalModelSizePicker`) and the
/// memory check that feeds it (`LocalMemoryProbeReading`), added Oct 30 on
/// top of `LocalMemoryProbeTests`. Boundaries, ranking, warm-cache cost, the
/// sample window and the entitlement evidence.
final class LocalMemoryCheckTests: XCTestCase {
    private let mib: Int64 = 1024 * 1024
    private let gib: Int64 = 1024 * 1024 * 1024
    private let headroom = LocalModelMemoryFit.processHeadroomBytes

    private func model(_ id: String, weights: Int64) -> DownloadableModel {
        DownloadableModel(id: id, label: id, maker: "", description: "", revision: String(repeating: "a", count: 40),
                          files: [.init(name: "model.safetensors", bytes: weights, sha256: String(repeating: "b", count: 64))])
    }

    /// Working sets: 5.5 GiB, 3 GiB, 1.75 GiB.
    private var ranked: [DownloadableModel] {
        [model("big", weights: 4 * gib), model("mid", weights: 2 * gib), model("small", weights: gib)]
    }

    private func reading(limits: [Int64], pressure: LocalMemoryPressure = .normal, warnings: Int = 0,
                         footprint: Int64 = 300 * 1024 * 1024) -> LocalMemoryProbeReading {
        var reading = LocalMemoryProbeReading(physicalBytes: 12 * gib, increasedMemoryLimit: .provisioned)
        for (index, limit) in limits.enumerated() {
            reading.record(LocalMemorySample(uptimeSeconds: Double(index * 5),
                                             availableBytes: limit > 0 ? limit - footprint : 0, footprintBytes: footprint))
        }
        reading.record(pressure: pressure)
        reading.memoryWarnings = warnings
        return reading
    }

    // MARK: Model-size rule: boundaries

    func testOneByteShortOfHeadroomDropsToTheNextModel() {
        let bigNeeds = model("big", weights: 4 * gib).requiredWorkingBytes + headroom
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [bigNeeds]), models: ranked).modelID, "big")
        let short = LocalModelSizePicker.pick(reading: reading(limits: [bigNeeds - 1]), models: ranked)
        XCTAssertEqual(short.modelID, "mid")
        XCTAssertEqual(short.outcome, .fits)
    }

    func testTightBoundaryIsTheWorkingSetExactly() {
        let only = [model("small", weights: gib)]
        let working = only[0].requiredWorkingBytes
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [working]), models: only).outcome, .tight)
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [working - 1]), models: only).outcome, .nothingFits)
    }

    func testDispatchWarningAloneRulesOutTightToo() {
        // The memory-warning path is covered in LocalMemoryProbeTests; this is
        // the dispatch source path with no UIKit warning counted.
        let only = [model("small", weights: gib)]
        let working = only[0].requiredWorkingBytes
        // Under warning the ceiling is 75%, so give enough that 75% still holds
        // the working set but not the headroom.
        let limit = Int64((Double(working) / 0.75).rounded(.up))
        let pick = LocalModelSizePicker.pick(reading: reading(limits: [limit], pressure: .warning), models: only)
        XCTAssertEqual(pick.outcome, .nothingFits)
        XCTAssertNil(pick.modelID)
        XCTAssertTrue(pick.reason.contains("warning pressure seen"), pick.reason)
    }

    func testCriticalPressureStillPicksAModelThatFitsWithHeadroom() {
        // 16 GiB under critical is 8 GiB: big (5.5 + 1) still fits.
        let pick = LocalModelSizePicker.pick(reading: reading(limits: [16 * gib], pressure: .critical), models: ranked)
        XCTAssertEqual(pick.modelID, "big")
        XCTAssertEqual(pick.outcome, .fits)
        XCTAssertEqual(pick.ceilingBytes, 8 * gib)
        XCTAssertTrue(pick.reason.contains("critical pressure seen"), pick.reason)
    }

    // MARK: Model-size rule: ranking and inputs

    func testCatalogOrderWinsOverSize() {
        // A smaller model ranked first is chosen even when a bigger one fits.
        let smallFirst = [model("small", weights: gib), model("big", weights: 4 * gib)]
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [32 * gib]), models: smallFirst).modelID, "small")
    }

    func testEmptyModelListIsNothingFitsOnceMeasured() {
        let pick = LocalModelSizePicker.pick(reading: reading(limits: [8 * gib]), models: [])
        XCTAssertEqual(pick.outcome, .nothingFits)
        XCTAssertEqual(pick.ceilingBytes, 8 * gib)
    }

    func testOnlyWeightFilesCountTowardTheSize() {
        // Tokenizer and config files are in the download but not the weights.
        let withExtras = DownloadableModel(id: "m", label: "m", maker: "", description: "", revision: String(repeating: "a", count: 40), files: [
            .init(name: "model.safetensors", bytes: gib, sha256: String(repeating: "b", count: 64)),
            .init(name: "tokenizer.json", bytes: 4 * gib, sha256: String(repeating: "c", count: 64)),
        ])
        XCTAssertEqual(withExtras.weightsBytes, gib)
        let limit = withExtras.requiredWorkingBytes + headroom
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [limit]), models: [withExtras]).outcome, .fits)
    }

    func testTwoWarmCompressedCachesCanPushThePickDownOneSize() {
        // Qwen3 1.7B shape from the research page: 28 layers, 8 KV heads,
        // head dim 128, 2,048 tokens, turbo8v3 at 2.75x; two warm sessions.
        let perSession = LocalModelSizePicker.kvCacheBytes(layers: 28, kvHeads: 8, headDim: 128, tokens: 2048, compressionRatio: 2.75)
        let warm = perSession * Int64(LocalWarmBrain.maxWarmSessions)
        XCTAssertEqual(warm / mib, 162) // about 163 MiB, rounded down to whole MiB
        let exact = model("big", weights: 4 * gib).requiredWorkingBytes + headroom
        let r = reading(limits: [exact])
        XCTAssertEqual(LocalModelSizePicker.pick(reading: r, models: ranked).modelID, "big")
        XCTAssertEqual(LocalModelSizePicker.pick(reading: r, models: ranked, extraResidentBytes: warm).modelID, "mid")
        XCTAssertEqual(LocalModelSizePicker.pick(reading: reading(limits: [exact + warm]), models: ranked, extraResidentBytes: warm).modelID, "big")
    }

    func testUncompressedCacheCostsTheDocumentedRatioMore() {
        let full = LocalModelSizePicker.kvCacheBytes(layers: 28, kvHeads: 8, headDim: 128, tokens: 2048,
                                                     compressionRatio: LocalKVCacheCompression.off.documentedRatio)
        let balanced = LocalModelSizePicker.kvCacheBytes(layers: 28, kvHeads: 8, headDim: 128, tokens: 2048,
                                                         compressionRatio: LocalKVCacheCompression.balanced.documentedRatio)
        XCTAssertEqual(full, 224 * mib)
        XCTAssertEqual(Double(full) / Double(balanced), 2.75, accuracy: 0.001)
    }

    // MARK: Memory check: the reading

    func testALowLimitIsForgottenOnceItLeavesTheSampleWindow() {
        // Documents current behavior: the picker trusts the lowest limit among
        // the newest maxSamples, so a dip older than about an hour stops counting.
        var r = LocalMemoryProbeReading(physicalBytes: 8 * gib, increasedMemoryLimit: .unknown)
        r.record(LocalMemorySample(uptimeSeconds: 0, availableBytes: 2 * gib, footprintBytes: 0))
        XCTAssertEqual(r.lowestLimitBytes, 2 * gib)
        for index in 1...LocalMemoryProbeReading.maxSamples {
            r.record(LocalMemorySample(uptimeSeconds: Double(index * 5), availableBytes: 6 * gib, footprintBytes: 0))
        }
        XCTAssertEqual(r.lowestLimitBytes, 6 * gib)
    }

    func testPressureIsNotForgottenWithTheSamples() {
        var r = reading(limits: [8 * gib], pressure: .critical)
        for index in 0..<(LocalMemoryProbeReading.maxSamples + 1) {
            r.record(LocalMemorySample(uptimeSeconds: Double(index), availableBytes: 8 * gib, footprintBytes: 0))
        }
        XCTAssertEqual(r.effectivePressure, .critical)
    }

    func testPeakFootprintCountsUnmeasuredSamples() {
        // A sample with no available value still says how much the app used.
        var r = LocalMemoryProbeReading(physicalBytes: 8 * gib, increasedMemoryLimit: .unknown)
        r.record(LocalMemorySample(uptimeSeconds: 0, availableBytes: 4 * gib, footprintBytes: 500 * mib))
        r.record(LocalMemorySample(uptimeSeconds: 5, availableBytes: 0, footprintBytes: 3 * gib))
        XCTAssertEqual(r.peakFootprintBytes, 3 * gib)
        XCTAssertEqual(r.lowestLimitBytes, 4 * gib + 500 * mib)
    }

    func testAllUnmeasuredMeansUnmeasuredEvenWithPhysicalMemoryKnown() {
        var r = LocalMemoryProbeReading(physicalBytes: 12 * gib, increasedMemoryLimit: .provisioned)
        r.record(LocalMemorySample(uptimeSeconds: 0, availableBytes: 0, footprintBytes: gib))
        let pick = LocalModelSizePicker.pick(reading: r, models: ranked)
        XCTAssertEqual(pick.outcome, .unmeasured)
        XCTAssertEqual(pick.ceilingBytes, 0)
        XCTAssertEqual(r.lowestAvailableBytes, 0)
    }

    func testProbeLimitMatchesTheLaunchBudgetForTheSameNumbers() {
        // The probe and #459's launch-time budget must read one sample the same way.
        let sample = LocalMemorySample(uptimeSeconds: 0, availableBytes: 5 * gib, footprintBytes: 700 * mib)
        let budget = LocalMemoryBudget(availableBytes: 5 * gib, footprintBytes: 700 * mib, physicalBytes: 8 * gib, increasedMemoryLimitRequested: true)
        XCTAssertEqual(sample.limitBytes, budget.processLimitBytes)
        // With no pressure the picker and #459's recommendation agree on fit.
        var r = LocalMemoryProbeReading(physicalBytes: 8 * gib, increasedMemoryLimit: .provisioned)
        r.record(sample)
        let pick = LocalModelSizePicker.pick(reading: r, models: ranked)
        XCTAssertEqual(pick.modelID, DownloadableModel.recommended(budget: budget, in: ranked)?.id)
    }

    func testReadingSurvivesACodableRoundTrip() throws {
        let r = reading(limits: [8 * gib, 6 * gib], pressure: .warning, warnings: 3)
        let decoded = try JSONDecoder().decode(LocalMemoryProbeReading.self, from: JSONEncoder().encode(r))
        XCTAssertEqual(decoded, r)
        XCTAssertEqual(decoded.lowestLimitBytes, 6 * gib)
        XCTAssertEqual(decoded.effectivePressure, .warning)
    }

    // MARK: Memory check: entitlement evidence

    func testEntitlementMustBeABooleanTrue() {
        let key = LocalIncreasedMemoryLimitEvidence.entitlementKey
        let plist = """
        <?xml version="1.0" encoding="UTF-8"?>
        <plist version="1.0"><dict><key>Entitlements</key><dict><key>\(key)</key><string>true</string></dict></dict></plist>
        """
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.profileGrants(Data(plist.utf8)), false)
    }

    func testEntitlementStateWhenNothingIsKnown() {
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.state(requested: nil, profileGrants: nil), .unknown)
        XCTAssertEqual(LocalIncreasedMemoryLimitEvidence.state(requested: false, profileGrants: nil), .notRequested)
    }

    // MARK: Log line

    func testLogLineForAnUnmeasuredPick() throws {
        let r = LocalMemoryProbeReading(physicalBytes: 6 * gib, increasedMemoryLimit: .unknown)
        let pick = LocalModelSizePicker.pick(reading: r, models: ranked)
        let line = r.logLine(trigger: "start", pick: pick)
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(line.dropFirst("ATOMIC_MEMORY_PROBE ".count).utf8)) as? [String: Any])
        XCTAssertEqual(json["pick"] as? String, "none")
        XCTAssertEqual(json["pickOutcome"] as? String, "unmeasured")
        XCTAssertEqual(json["ceilingMB"] as? Int, 0)
        XCTAssertEqual(json["samples"] as? Int, 0)
        XCTAssertEqual(json["physicalMB"] as? Int, 6 * 1024)
        XCTAssertEqual(json["increasedMemoryLimit"] as? String, "unknown")
    }
}
