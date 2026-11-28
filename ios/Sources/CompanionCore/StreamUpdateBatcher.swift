import Foundation

/// Limits streaming UI publications to one per 50 ms without losing ordered
/// deltas. Flush before terminal/control events; cancel when the owner changes.
@MainActor
public final class StreamUpdateBatcher<Value> {
    private var pending: [Value] = []
    private var timer: Task<Void, Never>?
    private let publish: ([Value]) -> Void

    public init(publish: @escaping ([Value]) -> Void) {
        self.publish = publish
    }

    public func append(_ value: Value) {
        pending.append(value)
        // Bound memory even if a replay outruns the timer.
        if pending.count >= 256 { flush(); return }
        guard timer == nil else { return }
        timer = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(50)) }
            catch { return }
            self?.flush()
        }
    }

    public func flush() {
        timer?.cancel()
        timer = nil
        guard !pending.isEmpty else { return }
        let values = pending
        pending.removeAll(keepingCapacity: true)
        publish(values)
    }

    public func cancel() {
        timer?.cancel()
        timer = nil
        pending.removeAll(keepingCapacity: true)
    }

    deinit { timer?.cancel() }
}
