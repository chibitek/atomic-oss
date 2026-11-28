// The Unix-socket link to Atomic's main process (electron/dictation.mjs). The
// socket and the 0600 token file live in Atomic's private run folder; the
// token is re-read on every connect because Atomic writes a new one each
// launch. If Atomic goes away and does not come back, the helper quits.
import DictationCore
import Foundation

final class BridgeClient {
    private let socketPath: String
    private let tokenPath: String
    private var fd: Int32 = -1
    private var source: DispatchSourceRead?
    private var buffer = LineBuffer()
    private var token = ""
    private var disconnectedSince = Date()
    private var retryTimer: Timer?
    private var pendingCleanups: [String: CheckedContinuation<(text: String, source: String)?, Never>] = [:]

    var onMessage: ((String, [String: Any]) -> Void)?
    var onConnected: (() -> Void)?
    /// Atomic has been gone this long: the helper should quit.
    var onAbandoned: (() -> Void)?
    var giveUpAfter: TimeInterval = 60

    var connected: Bool { fd >= 0 }

    init(socketPath: String, tokenPath: String) {
        self.socketPath = socketPath
        self.tokenPath = tokenPath
    }

    func start() {
        attempt()
        retryTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            guard let self, !self.connected else { return }
            self.attempt()
            if !self.connected, Date().timeIntervalSince(self.disconnectedSince) > self.giveUpAfter { self.onAbandoned?() }
        }
    }

    private func attempt() {
        guard let raw = try? String(contentsOfFile: tokenPath, encoding: .utf8) else { return }
        let nextToken = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard nextToken.count >= 32 else { return }
        let socket = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard socket >= 0 else { return }
        var address = sockaddr_un()
        address.sun_family = sa_family_t(AF_UNIX)
        let pathBytes = Array(socketPath.utf8)
        guard pathBytes.count < MemoryLayout.size(ofValue: address.sun_path) else {
            close(socket)
            return
        }
        withUnsafeMutableBytes(of: &address.sun_path) { raw in
            raw.copyBytes(from: pathBytes)
            raw[pathBytes.count] = 0
        }
        let result = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(socket, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard result == 0 else {
            close(socket)
            return
        }
        var noSigPipe: Int32 = 1
        setsockopt(socket, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
        fd = socket
        token = nextToken
        buffer = LineBuffer()
        let readSource = DispatchSource.makeReadSource(fileDescriptor: socket, queue: .main)
        readSource.setEventHandler { [weak self] in self?.readAvailable() }
        readSource.setCancelHandler { close(socket) }
        source = readSource
        readSource.resume()
        onConnected?()
    }

    private func readAvailable() {
        var chunk = [UInt8](repeating: 0, count: 65_536)
        let count = read(fd, &chunk, chunk.count)
        if count <= 0 {
            disconnect()
            return
        }
        for line in buffer.append(Data(chunk[0..<count])) {
            guard let (type, body) = BridgeMessage.decode(line, token: token) else { continue }
            if type == "cleanupResult", let id = body["id"] as? String, let continuation = pendingCleanups.removeValue(forKey: id) {
                let text = body["text"] as? String
                continuation.resume(returning: text.map { ($0, body["source"] as? String ?? "") })
                continue
            }
            onMessage?(type, body)
        }
    }

    private func disconnect() {
        source?.cancel()
        source = nil
        fd = -1
        disconnectedSince = Date()
        for (_, continuation) in pendingCleanups { continuation.resume(returning: nil) }
        pendingCleanups.removeAll()
    }

    func send(_ type: String, _ payload: [String: Any] = [:]) {
        guard connected, let data = BridgeMessage.encode(type: type, token: token, payload: payload) else { return }
        let written = data.withUnsafeBytes { write(fd, $0.baseAddress, data.count) }
        if written < 0 { disconnect() }
    }

    /// Ask Atomic to auto-correct `text`; nil when Atomic is not connected,
    /// declines, or takes longer than `budget`.
    @MainActor
    /// `context`: the one or two chunks already typed before this one,
    /// read-only, so auto-correct sees the sentence but never rewrites it.
    func cleanup(_ text: String, context: [String] = [], app: [String: Any], budget: TimeInterval) async -> (text: String, source: String)? {
        guard connected else { return nil }
        let id = UUID().uuidString
        return await withCheckedContinuation { continuation in
            pendingCleanups[id] = continuation
            send("cleanup", ["id": id, "text": text, "context": context, "app": app])
            DispatchQueue.main.asyncAfter(deadline: .now() + budget) { [weak self] in
                self?.pendingCleanups.removeValue(forKey: id)?.resume(returning: nil)
            }
        }
    }
}
