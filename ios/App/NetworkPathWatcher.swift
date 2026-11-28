// Tells the session when the phone's network changed.
//
// Wi-Fi to cellular, a new Wi-Fi, or Tailscale's tunnel coming up or going
// down all change the set of interfaces. Each is a moment when a route that
// failed a minute ago may work now (Tailscale reconnected) or a live stream
// may be dead without knowing it yet (the old interface vanished). Waiting
// for the backoff timer, or for 90 seconds of SSE silence, is what made the
// app look like it "can't see the computer" after driving off.
import Foundation
import Network

@MainActor
final class NetworkPathWatcher {
    private let monitor = NWPathMonitor()
    private let queue = DispatchQueue(label: "com.chibitek.atomic.companion.path")
    private var lastSignature: String?
    private let onChange: @MainActor () -> Void

    init(onChange: @escaping @MainActor () -> Void) {
        self.onChange = onChange
    }

    func start() {
        monitor.pathUpdateHandler = { [weak self] path in
            let signature = Self.signature(of: path)
            Task { @MainActor [weak self] in self?.receive(signature) }
        }
        monitor.start(queue: queue)
    }

    func stop() {
        monitor.cancel()
    }

    private func receive(_ signature: String) {
        defer { lastSignature = signature }
        // The first report is the network the app launched on, not a change.
        guard let lastSignature, lastSignature != signature else { return }
        onChange()
    }

    /// Satisfied-or-not plus the interface names. `utunN` appearing or
    /// disappearing is Tailscale connecting or disconnecting.
    nonisolated private static func signature(of path: NWPath) -> String {
        let names = path.availableInterfaces.map(\.name).sorted().joined(separator: ",")
        return "\(path.status == .satisfied ? "up" : "down")|\(names)"
    }
}
