import Foundation

/// THE 30-DAY RULE for "Ready for you". Mirrors shared/ready-queue.ts and
/// the server sweep in server/ready-sweep.ts, which does the actual closing.
///
/// An item needs the person when it is waiting (an approval or question) or
/// ready (a finished result nobody reviewed). Its age is the result's time
/// (or the question's last activity), never the thread's creation time.
/// Once older than `olderItemDays`:
///  - ready   → autoClose: informational/finished/superseded. The server
///              archives it (never deletes; unarchiving restores it), so the
///              phone neither counts nor lists it.
///  - waiting → rollUp: it may still need an action, so it stays, folded
///              with its peers into ONE "Older items" entry.
///  - anything else is untouched.
public enum OlderDisposition: Equatable, Sendable {
    case keep, autoClose, rollUp
}

public enum ReadyQueue30Day {
    public static let olderItemDays = 30
    public static let olderItemMillis: Double = Double(olderItemDays) * 24 * 60 * 60 * 1000

    /// `nowMillis` is epoch milliseconds, the unit every task timestamp uses.
    public static func disposition(of task: BotTask, nowMillis: Double) -> OlderDisposition {
        if task.routineRunId != nil || task.archivedAt != nil { return .keep }
        let stamp = task.readyResult?.at ?? task.updatedAt ?? task.createdAt
        if nowMillis - stamp <= olderItemMillis { return .keep }
        switch task.readyPriority {
        case 1: return .autoClose
        case 0: return .rollUp
        default: return .keep
        }
    }

    /// The rows "Ready for you" lists: waiting and ready only, never archived,
    /// never an auto-closing result. Old waiting items are split into `older`.
    public static func queue(_ rows: [(Bot, BotTask)], nowMillis: Double)
        -> (recent: [(Bot, BotTask)], older: [(Bot, BotTask)]) {
        var recent: [(Bot, BotTask)] = []
        var older: [(Bot, BotTask)] = []
        for row in rows where row.1.archivedAt == nil && row.1.readyPriority <= 1 {
            switch disposition(of: row.1, nowMillis: nowMillis) {
            case .keep: recent.append(row)
            case .rollUp: older.append(row)
            case .autoClose: break
            }
        }
        return (recent, older)
    }

    /// What the badge counts: every recent item, plus ONE for all older ones.
    /// Show it through `BadgeCount.text` so it reads "10+" past ten.
    public static func badgeCount(_ rows: [(Bot, BotTask)], nowMillis: Double) -> Int {
        let split = queue(rows, nowMillis: nowMillis)
        return split.recent.count + (split.older.isEmpty ? 0 : 1)
    }
}
