import XCTest
import CompanionCore

final class LocalModelDeviceTests: XCTestCase {
    func testRealFoundationModelsInference() async throws {
        #if targetEnvironment(simulator)
        throw XCTSkip("Requires a physical device; a simulator is not inference evidence.")
        #else
        let model = SystemOnDeviceModel()
        let availability = await model.availability()
        guard availability.isAvailable else {
            XCTFail("Real FoundationModels unavailable: \(availability)")
            return
        }
        let reply = try await model.respond(instructions: "Answer briefly.", prompt: "What is two plus two?", maxTokens: 40)
        XCTAssertFalse(reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        print("ATOMIC_REAL_FOUNDATION_MODELS_REPLY: \(reply)")
        #endif
    }

    func testDownloadedModelInferenceAndRemoval() async throws {
        try await checkDownloadedModel(try XCTUnwrap(DownloadableModel.catalog.first))
    }

    func testLargerDownloadedModelInferenceAndRemoval() async throws {
        try await checkDownloadedModel(try XCTUnwrap(DownloadableModel.catalog.last))
    }

    private func checkDownloadedModel(_ model: DownloadableModel) async throws {
        #if targetEnvironment(simulator)
        throw XCTSkip("Requires a physical device with Metal.")
        #else
        let store = DownloadedModelStore.applicationSupport()
        try await store.download(model) { _, _ in }
        let installed = await store.installedDirectory(model)
        let directory = try XCTUnwrap(installed)
        let reply = try await DownloadedModelRunner().respond(model: model, directory: directory, question: "What is two plus two?", turns: [])
        XCTAssertFalse(reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        print("ATOMIC_REAL_DOWNLOADED_MODEL_REPLY [\(model.id)]: \(reply)")
        try await store.remove(model)
        let remaining = await store.installedDirectory(model)
        XCTAssertNil(remaining)
        #endif
    }

    /// Logs the usable memory this process gets (ATOMIC_MEMORY_BUDGET line).
    /// The test host carries the same increased-memory-limit entitlement as the app.
    func testMeasuredMemoryBudget() throws {
        #if targetEnvironment(simulator)
        throw XCTSkip("A simulator's memory budget says nothing about a phone.")
        #else
        let budget = DeviceMemoryProbe.measure()
        XCTAssertGreaterThan(budget.processLimitBytes, 0)
        XCTAssertGreaterThan(budget.physicalBytes, 0)
        #endif
    }

    /// Before/after benchmark for Warm Brain: the same three-turn conversation
    /// on the old cold path (reload and re-prefill every message), then with
    /// the model kept loaded and the compressed KV cache reused.
    /// Prints one ATOMIC_LOCAL_BENCH JSON line per turn.
    ///
    /// Opt in, on a physical device:
    ///   TEST_RUNNER_ATOMIC_BENCH=1 [TEST_RUNNER_ATOMIC_BENCH_MODEL=<catalog id>] xcodebuild ... \
    ///     -only-testing:AtomicModelTests/LocalModelDeviceTests/testWarmBrainBeforeAfterBenchmark test
    /// Weights stay installed afterwards unless TEST_RUNNER_ATOMIC_BENCH_REMOVE=1.
    func testWarmBrainBeforeAfterBenchmark() async throws {
        #if targetEnvironment(simulator)
        throw XCTSkip("Requires a physical device with Metal.")
        #else
        let env = ProcessInfo.processInfo.environment
        guard env["ATOMIC_BENCH"] == "1" else { throw XCTSkip("Set TEST_RUNNER_ATOMIC_BENCH=1 to run the benchmark.") }
        let wanted = env["ATOMIC_BENCH_MODEL"] ?? "mlx-community/Qwen3-1.7B-4bit"
        let model = try XCTUnwrap(DownloadableModel.catalog.first { $0.id == wanted }, "Unknown catalog id \(wanted)")
        print(DeviceMemoryProbe.measure().logLine)
        let store = DownloadedModelStore.applicationSupport()
        if await store.installedDirectory(model) == nil { try await store.download(model) { _, _ in } }
        let installed = await store.installedDirectory(model)
        let directory = try XCTUnwrap(installed)
        let questions = [
            "In two sentences, what is a solar eclipse?",
            "How often does one happen somewhere on Earth?",
            "Summarize your two answers in one line.",
        ]
        for warmBrain in [false, true] {
            let runner = DownloadedModelRunner()
            var turns: [OnDeviceTurn] = []
            for (index, question) in questions.enumerated() {
                let reply = try await runner.respond(model: model, directory: directory, question: question, turns: turns,
                                                     options: LocalRunOptions(warmBrain: warmBrain))
                XCTAssertFalse(reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                let recorded = await runner.lastMetrics
                let metrics = try XCTUnwrap(recorded)
                print(metrics.logLine)
                if warmBrain, index > 0 {
                    XCTAssertTrue(metrics.reusedSession, "Turn \(index + 1) should continue the warm session")
                    XCTAssertEqual(metrics.loadMs, 0, "Turn \(index + 1) should not reload the model")
                    XCTAssertGreaterThan(metrics.cachedPromptTokens, 0, "Turn \(index + 1) should reuse the KV cache")
                }
                turns += [OnDeviceTurn(role: .user, text: question), OnDeviceTurn(role: .assistant, text: reply)]
            }
            await runner.release(reason: "benchmark mode finished")
        }
        if env["ATOMIC_BENCH_REMOVE"] == "1" { try await store.remove(model) }
        #endif
    }
}
