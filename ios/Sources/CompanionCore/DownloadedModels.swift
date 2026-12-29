// Local model metadata and storage. Revision-pinned, checksum-verified weights;
// no account credentials, executable model code, or inference network requests.
import Foundation
import CryptoKit

public struct DownloadableModel: Codable, Identifiable, Sendable {
    public struct File: Codable, Sendable {
        public let name: String
        public let bytes: Int64
        public let sha256: String
    }
    public let id: String
    public let label: String
    /// Who made the model, which can differ from who converted it.
    public let maker: String
    /// One plain sentence on what the model is good for.
    public let description: String
    public let revision: String
    public let files: [File]
    public var downloadBytes: Int64 { files.reduce(0) { $0 + $1.bytes } }
    public var weightsBytes: Int64 { files.filter { $0.name.hasSuffix(".safetensors") }.reduce(0) { $0 + $1.bytes } }
    /// The Hugging Face account the files download from.
    public var publisher: String { String(id.split(separator: "/").first ?? "") }
    public var size: Size {
        if weightsBytes >= 3_500_000_000 { return .large }
        if weightsBytes >= 1_500_000_000 { return .medium }
        return .small
    }
    public enum Size: Int, CaseIterable, Sendable {
        case large, medium, small
        public var title: String {
            switch self {
            case .large: "Most capable"
            case .medium: "Balanced"
            case .small: "Small and fast"
            }
        }
    }
    /// The catalog grouped by size, largest first, A to Z within each group.
    /// Ranking for the recommendation still follows the catalog's own order.
    public static func grouped(_ models: [DownloadableModel] = catalog) -> [(size: Size, models: [DownloadableModel])] {
        Size.allCases.compactMap { size in
            let group = models.filter { $0.size == size }
                .sorted { $0.label.localizedStandardCompare($1.label) == .orderedAscending }
            return group.isEmpty ? nil : (size, group)
        }
    }
    public var storageKey: String { id.replacingOccurrences(of: "/", with: "--") + "-" + revision }
    public var requiredWorkingBytes: Int64 { Int64(Double(weightsBytes) * 1.25) + 512 * 1024 * 1024 }
    /// The best-ranked model that fits this phone, falling back to one that
    /// fits tight before giving up. Rank lives in the catalog's order: newest
    /// and most capable first, smallest and oldest last.
    /// A recommendation is not permission to allocate; runtime memory is checked separately.
    public static func recommended(totalMemoryBytes: UInt64) -> DownloadableModel? {
        if let fits = catalog.first(where: {
            LocalModelMemoryFit.estimate(sizeBytes: $0.weightsBytes, totalMemoryBytes: totalMemoryBytes) == .fits
        }) { return fits }
        return catalog.first(where: {
            LocalModelMemoryFit.estimate(sizeBytes: $0.weightsBytes, totalMemoryBytes: totalMemoryBytes) == .tight
        })
    }
    /// Ranked best first: the flagship for strong hardware, then the quality
    /// pick that fits a latest iPhone, then the fast small one, then the
    /// tiny fallbacks for older phones.
    public static let catalog: [DownloadableModel] = {
        guard let url = Bundle.module.url(forResource: "local-models", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let models = try? JSONDecoder().decode([DownloadableModel].self, from: data) else { return [] }
        return models
    }()
    /// Speech models that read replies aloud in voice mode. Kept apart from
    /// `catalog` so they never show up as chat models.
    public static let voiceCatalog: [DownloadableModel] = {
        guard let url = Bundle.module.url(forResource: "local-audio-models", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let models = try? JSONDecoder().decode([DownloadableModel].self, from: data) else { return [] }
        return models
    }()
    /// A manifest file name stays inside the model's folder: relative, no
    /// empty, `.` or `..` parts. Subfolders such as `audio_detokenizer/` are fine.
    public static func isSafeFileName(_ name: String) -> Bool {
        guard !name.isEmpty, !name.hasPrefix("/"), !name.contains("\\") else { return false }
        return name.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }
}

public enum LocalModelMemoryFit: String, Sendable {
    case fits, tight, tooBig, unknown
    /// Same thresholds as shared/local-models.ts. iOS additionally checks the
    /// process's available memory immediately before loading; these are estimates.
    public static func estimate(sizeBytes: Int64, totalMemoryBytes: UInt64) -> Self {
        guard totalMemoryBytes > 0, sizeBytes > 0 else { return .unknown }
        let gb = Double(1024 * 1024 * 1024), size = Double(sizeBytes), total = Double(totalMemoryBytes)
        if size * 1.25 + 6 * gb <= total { return .fits }
        if size + 3 * gb <= total { return .tight }
        return .tooBig
    }
}

public enum DownloadedModelError: Error, LocalizedError {
    case busy, invalidManifest, insufficientStorage, invalidDownload, notInstalled
    public var errorDescription: String? {
        switch self {
        case .busy: "Another local model operation is still finishing."
        case .invalidManifest: "This model's download information is invalid."
        case .insufficientStorage: "There isn't enough free storage for this model."
        case .invalidDownload: "The model download did not match its verified files. Try downloading again."
        case .notInstalled: "Download this model before using it."
        }
    }
}

/// URLSession reports bytes while each file is transferring; the manifest remains
/// the authority for the total, and installation still requires checksum validation.
final class ModelDownloadProgress: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    // One instance per file. The lock coordinates cancellation with task setup;
    // file completion runs only on URLSession's serial delegate queue.
    private let lock = NSLock()
    private var task: URLSessionDownloadTask?
    private var cancelled = false
    private var continuation: CheckedContinuation<(URL, URLResponse), Error>?
    private var downloaded: URL?
    private var moveError: Error?
    let completed: Int64
    let fileBytes: Int64
    let total: Int64
    let report: @Sendable (Int64, Int64) -> Void
    init(completed: Int64, fileBytes: Int64, total: Int64, report: @escaping @Sendable (Int64, Int64) -> Void) {
        self.completed = completed; self.fileBytes = fileBytes; self.total = total; self.report = report
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        report(completed + min(max(0, totalBytesWritten), fileBytes), total)
    }
    func download(_ url: URL) async throws -> (URL, URLResponse) {
        let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                lock.lock()
                self.continuation = continuation
                let task = session.downloadTask(with: url)
                self.task = task
                let cancel = cancelled
                lock.unlock()
                task.resume()
                if cancel { task.cancel() }
            }
        } onCancel: {
            self.lock.lock()
            self.cancelled = true
            let task = self.task
            self.lock.unlock()
            task?.cancel()
        }
    }
    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        let destination = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        do {
            try FileManager.default.moveItem(at: location, to: destination)
            downloaded = destination
        } catch { moveError = error }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock()
        let continuation = self.continuation
        self.continuation = nil
        self.task = nil
        lock.unlock()
        if let error = error ?? moveError {
            if let downloaded { try? FileManager.default.removeItem(at: downloaded) }
            continuation?.resume(throwing: error)
        } else if let downloaded, let response = task.response {
            continuation?.resume(returning: (downloaded, response))
        } else {
            if let downloaded { try? FileManager.default.removeItem(at: downloaded) }
            continuation?.resume(throwing: DownloadedModelError.invalidDownload)
        }
    }
}

public actor DownloadedModelStore {
    public let root: URL
    private var busy = false
    public init(root: URL) { self.root = root }
    public static func applicationSupport() -> DownloadedModelStore {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return DownloadedModelStore(root: base.appendingPathComponent("LocalModels", isDirectory: true))
    }
    public func discardInterruptedDownload() throws {
        guard !busy else { return }
        let partial = root.appendingPathComponent("partial")
        if FileManager.default.fileExists(atPath: partial.path) { try FileManager.default.removeItem(at: partial) }
    }
    public func installedDirectory(_ model: DownloadableModel) -> URL? {
        guard valid(model) else { return nil }
        let directory = root.appendingPathComponent(model.storageKey)
        guard (try? String(contentsOf: directory.appendingPathComponent("ready"), encoding: .utf8)) == model.revision,
              model.files.allSatisfy({ file in
                  let attributes = try? FileManager.default.attributesOfItem(atPath: directory.appendingPathComponent(file.name).path)
                  return (attributes?[.size] as? NSNumber)?.int64Value == file.bytes
              }) else { return nil }
        return directory
    }
    public func remove(_ model: DownloadableModel) throws {
        guard !busy else { throw DownloadedModelError.busy }
        guard valid(model) else { throw DownloadedModelError.invalidManifest }
        let directory = root.appendingPathComponent(model.storageKey)
        if FileManager.default.fileExists(atPath: directory.path) { try FileManager.default.removeItem(at: directory) }
    }
    public func download(_ model: DownloadableModel, progress: @escaping @Sendable (Int64, Int64) -> Void) async throws {
        guard !busy else { throw DownloadedModelError.busy }
        guard valid(model) else { throw DownloadedModelError.invalidManifest }
        busy = true
        defer { busy = false }
        if installedDirectory(model) != nil { return }
        let fm = FileManager.default
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        var rootURL = root
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try rootURL.setResourceValues(values)
        let free = (try fm.attributesOfFileSystem(forPath: root.path)[.systemFreeSize] as? NSNumber)?.int64Value ?? 0
        guard free > model.downloadBytes + 256 * 1024 * 1024 else { throw DownloadedModelError.insufficientStorage }
        let staging = root.appendingPathComponent("partial")
        if fm.fileExists(atPath: staging.path) { try fm.removeItem(at: staging) }
        try fm.createDirectory(at: staging, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: staging) }
        // Ephemeral session deliberately carries no account cookies or tokens.
        // ponytail: foreground downloads restart after cancellation; use background URLSession if resumable transfers are needed.
        var completed: Int64 = 0
        for file in model.files {
            try Task.checkCancellation()
            progress(completed, model.downloadBytes)
            let url = URL(string: "https://huggingface.co/\(model.id)/resolve/\(model.revision)/\(file.name)")!
            let delegate = ModelDownloadProgress(completed: completed, fileBytes: file.bytes, total: model.downloadBytes, report: progress)
            let (temporary, response) = try await delegate.download(url)
            defer { try? fm.removeItem(at: temporary) }
            guard (response as? HTTPURLResponse)?.statusCode == 200,
                  response.url?.scheme == "https" else { throw DownloadedModelError.invalidDownload }
            try Self.verify(temporary, file: file)
            try Task.checkCancellation()
            let target = staging.appendingPathComponent(file.name)
            try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.moveItem(at: temporary, to: target)
            completed += file.bytes
            progress(completed, model.downloadBytes)
        }
        try Task.checkCancellation()
        try model.revision.write(to: staging.appendingPathComponent("ready"), atomically: true, encoding: .utf8)
        let destination = root.appendingPathComponent(model.storageKey)
        if fm.fileExists(atPath: destination.path) { try fm.removeItem(at: destination) }
        try fm.moveItem(at: staging, to: destination)
    }
    public static func verify(_ url: URL, file: DownloadableModel.File) throws {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hash = SHA256(), count: Int64 = 0
        while let data = try handle.read(upToCount: 1024 * 1024), !data.isEmpty {
            try Task.checkCancellation()
            count += Int64(data.count)
            guard count <= file.bytes else { throw DownloadedModelError.invalidDownload }
            hash.update(data: data)
        }
        guard count == file.bytes, hash.finalize().map({ String(format: "%02x", $0) }).joined() == file.sha256 else {
            throw DownloadedModelError.invalidDownload
        }
    }
    private func valid(_ model: DownloadableModel) -> Bool {
        guard model.files.allSatisfy({ DownloadableModel.isSafeFileName($0.name) }) else { return false }
        return (DownloadableModel.catalog + DownloadableModel.voiceCatalog).contains { $0.id == model.id && $0.revision == model.revision && $0.files.map(\.sha256) == model.files.map(\.sha256) && $0.files.map(\.name) == model.files.map(\.name) && $0.files.map(\.bytes) == model.files.map(\.bytes) }
    }
}
