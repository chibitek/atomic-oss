import XCTest
@testable import CompanionCore

final class LocalModelRuntimePolicyTests: XCTestCase {
    private let gib: Int64 = 1024 * 1024 * 1024
    private let instructions = "Answer briefly."

    private func model(_ id: String, weights: Int64) -> DownloadableModel {
        DownloadableModel(id: id, label: id, maker: "Test", description: "Test model.", revision: String(repeating: "a", count: 40),
                          files: [.init(name: "model.safetensors", bytes: weights, sha256: String(repeating: "b", count: 64))])
    }

    // MARK: Warm Brain

    func testWarmSessionContinuesOnlyOnExactTranscript() {
        let seen = [OnDeviceTurn(role: .user, text: "hi"), OnDeviceTurn(role: .assistant, text: "hello")]
        XCTAssertTrue(LocalWarmBrain.canContinue(sessionTurns: seen, windowTurns: seen, incoming: seen, instructions: instructions, question: "next"))
        var edited = seen
        edited[1].text = "hello!"
        XCTAssertFalse(LocalWarmBrain.canContinue(sessionTurns: seen, windowTurns: seen, incoming: edited, instructions: instructions, question: "next"))
        XCTAssertFalse(LocalWarmBrain.canContinue(sessionTurns: seen, windowTurns: seen, incoming: [], instructions: instructions, question: "next"))
        XCTAssertFalse(LocalWarmBrain.canContinue(sessionTurns: [], windowTurns: [], incoming: seen, instructions: instructions, question: "next"))
    }

    func testWarmSessionRebuildsWhenConversationOutgrowsBudget() {
        let long = String(repeating: "x", count: LocalWarmBrain.inputBudget * 4)
        let seen = [OnDeviceTurn(role: .user, text: long), OnDeviceTurn(role: .assistant, text: "ok")]
        XCTAssertFalse(LocalWarmBrain.canContinue(sessionTurns: seen, windowTurns: seen, incoming: seen, instructions: instructions, question: "next"))
        // Old turns trimmed at seeding are part of the identity, not the budget.
        XCTAssertTrue(LocalWarmBrain.canContinue(sessionTurns: seen, windowTurns: [seen[1]], incoming: seen, instructions: instructions, question: "next"))
    }

    func testInstructionsMatchTheColdPath() {
        XCTAssertTrue(LocalWarmBrain.instructions.contains("running locally on the user's iPhone"))
    }

    func testSeedKeepsNewestTurnsWithinBudgetAndStartsOnUser() {
        let chunk = String(repeating: "y", count: 1200) // about 300 tokens
        let turns = (0..<8).map { OnDeviceTurn(role: $0.isMultiple(of: 2) ? .user : .assistant, text: "\($0) \(chunk)") }
        let seed = LocalWarmBrain.seedTurns(turns, instructions: instructions, question: "q")
        XCTAssertFalse(seed.isEmpty)
        XCTAssertEqual(seed.last, turns.last)
        XCTAssertEqual(seed.first?.role, .user)
        XCTAssertLessThanOrEqual(LocalWarmBrain.estimatedTokens(instructions: instructions, turns: seed, question: "q"), LocalWarmBrain.inputBudget)
        XCTAssertEqual(LocalWarmBrain.seedTurns([], instructions: instructions, question: "q"), [])
    }

    func testResidentModelNeedsHeadroomNotASecondCopy() {
        let m = model("m", weights: 2 * gib)
        XCTAssertEqual(LocalWarmBrain.requiredFreeBytes(model: m, weightsResident: false), m.requiredWorkingBytes)
        XCTAssertEqual(LocalWarmBrain.requiredFreeBytes(model: m, weightsResident: true), LocalWarmBrain.residentHeadroomBytes)
    }

    func testHugeQuestionIsClippedToContext() {
        let huge = String(repeating: "z", count: 100_000)
        let clipped = LocalWarmBrain.clippedQuestion(huge, instructions: instructions)
        XCTAssertLessThan(OnDeviceBudget.estimateTokens(clipped), LocalWarmBrain.inputBudget)
        XCTAssertEqual(LocalWarmBrain.clippedQuestion("short", instructions: instructions), "short")
    }

    func testDefaultKVCompressionIsTheLibraryRecommendedPreset() {
        XCTAssertEqual(LocalKVCacheCompression.default, .balanced)
        XCTAssertEqual(LocalKVCacheCompression.balanced.documentedRatio, 2.75)
        XCTAssertEqual(LocalKVCacheCompression.off.documentedRatio, 1)
    }

    // MARK: Compute unit

    func testAutomaticPicksGPUForBurstsAndNeuralEngineForSustained() {
        let burst = LocalComputePlanner.decide(preference: .automatic, expectedReplyTokens: 256, deviceIsHot: false, neuralEngineAvailable: true)
        XCTAssertEqual(burst.unit, .gpu)
        let sustained = LocalComputePlanner.decide(preference: .automatic, expectedReplyTokens: 2048, deviceIsHot: false, neuralEngineAvailable: true)
        XCTAssertEqual(sustained.unit, .neuralEngine)
        let hot = LocalComputePlanner.decide(preference: .automatic, expectedReplyTokens: 64, deviceIsHot: true, neuralEngineAvailable: true)
        XCTAssertEqual(hot.unit, .neuralEngine)
    }

    func testNeuralEngineFallsBackToGPUWhenNotBuilt() {
        XCTAssertFalse(LocalComputePlanner.neuralEngineAvailable)
        let decision = LocalComputePlanner.decide(preference: .neuralEngine, expectedReplyTokens: 64, deviceIsHot: false)
        XCTAssertEqual(decision.preferred, .neuralEngine)
        XCTAssertEqual(decision.unit, .gpu)
        XCTAssertTrue(decision.reason.contains("not in this build"))
        let forcedGPU = LocalComputePlanner.decide(preference: .gpu, expectedReplyTokens: 4096, deviceIsHot: true, neuralEngineAvailable: true)
        XCTAssertEqual(forcedGPU.unit, .gpu)
        XCTAssertEqual(LocalComputePreference.default, .automatic)
    }

    // MARK: Measured memory budget

    func testProcessLimitIsAvailablePlusFootprint() {
        let budget = LocalMemoryBudget(availableBytes: 5 * gib, footprintBytes: gib, physicalBytes: 12 * gib, increasedMemoryLimitRequested: true)
        XCTAssertEqual(budget.processLimitBytes, 6 * gib)
        XCTAssertTrue(budget.logLine.hasPrefix("ATOMIC_MEMORY_BUDGET limit_mb=6144 "))
        XCTAssertTrue(budget.logLine.hasSuffix("increased_memory_limit_requested=yes"))
        let unmeasured = LocalMemoryBudget(availableBytes: 0, footprintBytes: gib, physicalBytes: 12 * gib, increasedMemoryLimitRequested: nil)
        XCTAssertEqual(unmeasured.processLimitBytes, 0)
        XCTAssertTrue(unmeasured.logLine.hasSuffix("increased_memory_limit_requested=unknown"))
    }

    func testFitUsesMeasuredLimitNotTotalRAM() {
        let m = model("m", weights: 4 * gib) // working set 5.5 GiB
        let sixGiB = LocalMemoryBudget(availableBytes: 6 * gib, footprintBytes: 0, physicalBytes: 12 * gib, increasedMemoryLimitRequested: true)
        let elevenGiB = LocalMemoryBudget(availableBytes: 11 * gib, footprintBytes: 0, physicalBytes: 12 * gib, increasedMemoryLimitRequested: true)
        let fourGiB = LocalMemoryBudget(availableBytes: 4 * gib, footprintBytes: 0, physicalBytes: 12 * gib, increasedMemoryLimitRequested: false)
        XCTAssertEqual(LocalModelMemoryFit.estimate(model: m, budget: sixGiB), .tight)
        XCTAssertEqual(LocalModelMemoryFit.estimate(model: m, budget: elevenGiB), .fits)
        XCTAssertEqual(LocalModelMemoryFit.estimate(model: m, budget: fourGiB), .tooBig)
        // Unmeasured (simulator): the old total-memory rule, then fail closed.
        let unmeasured = LocalMemoryBudget(availableBytes: 0, footprintBytes: 0, physicalBytes: 12 * gib, increasedMemoryLimitRequested: nil)
        XCTAssertEqual(LocalModelMemoryFit.estimate(model: m, budget: unmeasured),
                       LocalModelMemoryFit.estimate(sizeBytes: m.weightsBytes, totalMemoryBytes: UInt64(12 * gib)))
        let nothing = LocalMemoryBudget(availableBytes: 0, footprintBytes: 0, physicalBytes: 0, increasedMemoryLimitRequested: nil)
        XCTAssertEqual(LocalModelMemoryFit.estimate(model: m, budget: nothing), .unknown)
    }

    func testRecommendationFollowsMeasuredLimitAndCatalogRank() {
        let big = model("big", weights: 6 * gib), mid = model("mid", weights: 3 * gib), small = model("small", weights: gib / 2)
        let ranked = [big, mid, small]
        func budget(_ g: Int64) -> LocalMemoryBudget {
            LocalMemoryBudget(availableBytes: g * gib, footprintBytes: 0, physicalBytes: 12 * gib, increasedMemoryLimitRequested: true)
        }
        XCTAssertEqual(DownloadableModel.recommended(budget: budget(11), in: ranked)?.id, "big")
        XCTAssertEqual(DownloadableModel.recommended(budget: budget(6), in: ranked)?.id, "mid")
        XCTAssertEqual(DownloadableModel.recommended(budget: budget(2), in: ranked)?.id, "small")
        let nothing = LocalMemoryBudget(availableBytes: 0, footprintBytes: 0, physicalBytes: 0, increasedMemoryLimitRequested: nil)
        XCTAssertNil(DownloadableModel.recommended(budget: nothing, in: ranked))
        // Unmeasured limit falls back to total memory: 12 GiB fits "mid" by the old rule.
        let unmeasured = LocalMemoryBudget(availableBytes: 0, footprintBytes: 0, physicalBytes: 12 * gib, increasedMemoryLimitRequested: nil)
        XCTAssertEqual(DownloadableModel.recommended(budget: unmeasured, in: ranked)?.id, "mid")
    }
}
