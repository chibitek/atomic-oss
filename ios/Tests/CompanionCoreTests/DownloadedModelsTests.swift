import XCTest
import CryptoKit
@testable import CompanionCore

final class DownloadedModelsTests: XCTestCase {
    func testDownloadProgressUsesPinnedSizesAndBoundsNetworkCounts() {
        let received = ProgressSamples()
        let delegate = ModelDownloadProgress(completed: 100, fileBytes: 500, total: 900) { done, total in
            received.append(done, total)
        }
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let task = session.downloadTask(with: URL(string: "https://example.com")!)
        for written: Int64 in [-1, 250, 999] {
            delegate.urlSession(session, downloadTask: task, didWriteData: 1, totalBytesWritten: written, totalBytesExpectedToWrite: -1)
        }
        XCTAssertEqual(received.values.map { $0.0 }, [100, 350, 600])
        XCTAssertEqual(received.values.map { $0.1 }, [900, 900, 900])
    }

    func testRealPinnedDownloadReportsProgressBeforeCompletion() async throws {
        guard ProcessInfo.processInfo.environment["ATOMIC_VERIFY_MODEL_DOWNLOAD"] == "1" else {
            throw XCTSkip("Opt in to downloading the pinned model weights.")
        }
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = DownloadedModelStore(root: root)
        let model = try XCTUnwrap(DownloadableModel.catalog.first)
        let received = ProgressSamples()
        try await store.download(model) { done, total in received.append(done, total) }
        let installed = await store.installedDirectory(model)
        XCTAssertNotNil(installed)
        var boundaries: Set<Int64> = [0]
        var sum: Int64 = 0
        for file in model.files { sum += file.bytes; boundaries.insert(sum) }
        XCTAssertTrue(received.values.contains { !boundaries.contains($0.0) }, "Must report during transfer, not only after each file")
        XCTAssertEqual(received.values.last?.0, model.downloadBytes)
    }

    func testMacFitThresholdsAndUnknownMemory() {
        let gb: Int64 = 1024 * 1024 * 1024
        XCTAssertEqual(LocalModelMemoryFit.estimate(sizeBytes: 4 * gb, totalMemoryBytes: UInt64(11 * gb)), .fits)
        XCTAssertEqual(LocalModelMemoryFit.estimate(sizeBytes: 4 * gb, totalMemoryBytes: UInt64(7 * gb)), .tight)
        XCTAssertEqual(LocalModelMemoryFit.estimate(sizeBytes: 4 * gb, totalMemoryBytes: UInt64(6 * gb)), .tooBig)
        XCTAssertEqual(LocalModelMemoryFit.estimate(sizeBytes: 4 * gb, totalMemoryBytes: 0), .unknown)
        XCTAssertNil(DownloadableModel.recommended(totalMemoryBytes: UInt64(3 * gb)))
        XCTAssertEqual(DownloadableModel.recommended(totalMemoryBytes: UInt64(8 * gb))?.id, "LiquidAI/LFM2.5-2.6B-MLX-4bit")
        XCTAssertEqual(DownloadableModel.recommended(totalMemoryBytes: UInt64(12 * gb))?.id, "LiquidAI/LFM2.5-2.6B-MLX-4bit")
        XCTAssertEqual(DownloadableModel.recommended(totalMemoryBytes: UInt64(16 * gb))?.id, "LiquidAI/LFM2.5-2.6B-MLX-4bit")
    }
    func testPinnedCatalogAndCorruptDownloadRejection() throws {
        XCTAssertEqual(DownloadableModel.catalog.count, 12)
        for model in DownloadableModel.catalog {
            XCTAssertEqual(model.revision.count, 40)
            XCTAssertFalse(model.maker.isEmpty)
            XCTAssertFalse(model.description.isEmpty)
            XCTAssertFalse(model.publisher.isEmpty)
            // Weights and tokenizer data only, never executable model code.
            XCTAssertFalse(model.files.contains { $0.name.hasSuffix(".py") })
            XCTAssertTrue(model.weightsBytes > 0)
            XCTAssertTrue(model.files.allSatisfy { $0.sha256.count == 64 && !$0.name.contains("/") })
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: url) }
        let data = Data("checksum regression".utf8)
        try data.write(to: url)
        let file = DownloadableModel.File(name: "data", bytes: Int64(data.count), sha256: SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined())
        XCTAssertNoThrow(try DownloadedModelStore.verify(url, file: file))
        try Data("corrupt".utf8).write(to: url)
        XCTAssertThrowsError(try DownloadedModelStore.verify(url, file: file))
    }
    func testCatalogGroupsBySizeAToZWithoutChangingRank() {
        let groups = DownloadableModel.grouped()
        XCTAssertEqual(groups.map(\.size), [.large, .medium, .small])
        XCTAssertEqual(groups.flatMap(\.models).count, DownloadableModel.catalog.count)
        for group in groups {
            let labels = group.models.map(\.label)
            XCTAssertEqual(labels, labels.sorted { $0.localizedStandardCompare($1) == .orderedAscending })
        }
        XCTAssertEqual(DownloadableModel.catalog.first?.id, "LiquidAI/LFM2.5-2.6B-MLX-4bit")
        let dolphin = DownloadableModel.catalog.first { $0.id == "mlx-community/Dolphin3.0-Llama3.1-8B-4bit" }
        XCTAssertEqual(dolphin?.size, .large)
        XCTAssertEqual(dolphin?.publisher, "mlx-community")
    }
    func testIncompleteDownloadIsNeverInstalled() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = DownloadedModelStore(root: root)
        let model = try XCTUnwrap(DownloadableModel.catalog.first)
        let directory = root.appendingPathComponent(model.storageKey)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try model.revision.write(to: directory.appendingPathComponent("ready"), atomically: true, encoding: .utf8)
        let installed = await store.installedDirectory(model)
        XCTAssertNil(installed)
        try await store.remove(model)
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
    }
    func testCancellationAndInterruptedDownloadCleanup() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = DownloadedModelStore(root: root)
        let model = try XCTUnwrap(DownloadableModel.catalog.first)
        let task = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            try await store.download(model) { _, _ in }
        }
        do { try await task.value; XCTFail("Cancelled download succeeded") }
        catch is CancellationError { }
        let installed = await store.installedDirectory(model)
        XCTAssertNil(installed)
        let partial = root.appendingPathComponent("partial")
        XCTAssertFalse(FileManager.default.fileExists(atPath: partial.path))
        try FileManager.default.createDirectory(at: partial, withIntermediateDirectories: true)
        try await store.discardInterruptedDownload()
        XCTAssertFalse(FileManager.default.fileExists(atPath: partial.path))
    }

}

private final class ProgressSamples: @unchecked Sendable {
    private let lock = NSLock()
    private var samples: [(Int64, Int64)] = []
    func append(_ done: Int64, _ total: Int64) {
        lock.lock(); defer { lock.unlock() }
        samples.append((done, total))
    }
    var values: [(Int64, Int64)] {
        lock.lock(); defer { lock.unlock() }
        return samples
    }
}
