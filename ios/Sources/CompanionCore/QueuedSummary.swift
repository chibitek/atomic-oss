import Foundation

/// Words for the held-message controls above and inside the composer. Kept
/// out of the view so the counts and the Steer gate are tested in one place.
public enum QueuedSummary {
    /// Counts stop at "10+": past that the exact number is noise.
    public static func countText(_ count: Int) -> String {
        count > 10 ? "10+" : "\(max(0, count))"
    }

    /// "3 queued", "10+ queued".
    public static func label(count: Int) -> String {
        "\(countText(count)) queued"
    }

    /// Same gate as the desktop composer (`composerCanSteerQueuedMessages`):
    /// something must be running to steer into, nothing may be waiting on an
    /// approval, and there must be held words. A phone-only chat has no
    /// computer turn to join.
    public static func canSteer(busy: Bool, phoneWorkspace: Bool, approvalPending: Bool, count: Int) -> Bool {
        busy && !phoneWorkspace && !approvalPending && count > 0
    }

    /// The Steer button's title. A direct bot's computer lifts the whole
    /// queue on Steer; a room steers only its first message.
    public static func steerTitle(count: Int, steersAll: Bool) -> String {
        if steersAll { return count > 1 ? "Steer all" : "Steer now" }
        return count > 1 ? "Steer next" : "Steer now"
    }
}
