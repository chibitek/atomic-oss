import Foundation

/// The timed portion of a goal receipt, present only for GOD MODE runs.
public struct GodModeGoal: Codable, Hashable, Sendable {
    public var endsAt: Double
}
