import Foundation

/// One cap for every count that asks for the person's attention. A number
/// above the cap reads as a wall, so it is shown as "10+" (ADHD-friendly).
/// Mirrors shared/badge-count.ts.
public enum BadgeCount {
    public static let cap = 10

    /// "7", "10", then "10+" for anything above the cap. Never negative.
    public static func text(_ count: Int, cap: Int = BadgeCount.cap) -> String {
        let n = max(0, count)
        return n > cap ? "\(cap)+" : "\(n)"
    }
}
