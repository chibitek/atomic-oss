// Same as in chibi-glasses.
import Foundation

/// Lets two seconds of speech go at once, and then twice as fast as it plays.
public struct SpeechPace {
    /// 163 bytes carry 20 ms.
    private static let bytesPerSecond = 163.0 * 50 * 2
    private static let atOnce = 163.0 * 50 * 2
    private var waiting = 0.0
    private var last: ContinuousClock.Instant?

    private func left(at now: ContinuousClock.Instant) -> Double {
        guard let last else { return 0 }
        return max(0, waiting - (now - last) / .seconds(1) * Self.bytesPerSecond)
    }

    public init() {}

    /// How long until more may go. Zero means now.
    public func wait(at now: ContinuousClock.Instant) -> Duration {
        let over = left(at: now) - Self.atOnce
        return over <= 0 ? .zero : .seconds(max(0.02, over / Self.bytesPerSecond))
    }
    public mutating func sent(_ bytes: Int, at now: ContinuousClock.Instant) {
        waiting = left(at: now) + Double(bytes)
        last = now
    }
}
