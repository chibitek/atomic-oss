import CoreGraphics
import Foundation

/// What the Ask bar was offered for.
public enum AskSubject: String, Equatable, Sendable {
    /// Words highlighted on a web page.
    case text
    /// A picture the pointer rests on.
    case image
}

/// The bar's buttons.
public enum AskAction: String, CaseIterable, Equatable, Sendable {
    case translate, explain, ask

    /// A picture has nothing to translate in one press; Ask covers it.
    public static func offered(for subject: AskSubject) -> [AskAction] {
        subject == .text ? [.translate, .explain, .ask] : [.explain, .ask]
    }
}

/// The browsers the bar works in.
public enum AskBrowsers {
    private static let bundleIds: Set<String> = [
        "com.apple.Safari", "com.apple.SafariTechnologyPreview",
        "com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.dev", "com.google.Chrome.canary",
    ]

    public static func includes(_ bundleId: String?) -> Bool {
        bundleId.map(bundleIds.contains) == true
    }

    /// The host of a web page, as the list of hidden sites keeps it. Nothing else of the address leaves the helper.
    public static func site(of address: String?) -> String? {
        guard let address, let url = URL(string: address), url.scheme == "https" || url.scheme == "http",
              let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }
}

/// Highlighted words, cut to what one message carries.
public struct AskText: Equatable, Sendable {
    public static let limit = 8_000
    public var text: String
    public var cut: Bool

    /// nil for nothing worth asking about.
    public init?(_ raw: String?) {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              trimmed.contains(where: { $0.isLetter || $0.isNumber }) else { return nil }
        cut = trimmed.count > Self.limit
        text = cut ? String(trimmed.prefix(Self.limit)) : trimmed
    }
}

/// Says which mouse gestures can have highlighted something, so a plain click asks accessibility nothing.
public struct SelectionGesture: Sendable {
    private static let threshold: CGFloat = 3
    public private(set) var start: CGPoint?

    public init() {}

    public mutating func down(at point: CGPoint) {
        start = point
    }

    /// A drag, a double or triple click, or a shift-click.
    public mutating func up(at point: CGPoint, clicks: Int, shift: Bool) -> Bool {
        defer { start = nil }
        guard let start else { return false }
        return clicks > 1 || shift || hypot(point.x - start.x, point.y - start.y) > Self.threshold
    }
}

/// The pointer resting in one place long enough to offer the bar, once per place.
public struct RestWatch: Sendable {
    public static let restSeconds = 0.7
    private static let still: CGFloat = 4
    private var place: CGPoint?
    private var since = 0.0
    private var asked = false

    public init() {}

    public mutating func moved(to point: CGPoint, at time: Double) -> Bool {
        guard let place, hypot(point.x - place.x, point.y - place.y) <= Self.still else {
            place = point
            since = time
            asked = false
            return false
        }
        guard !asked, time - since >= Self.restSeconds else { return false }
        asked = true
        return true
    }

    /// The place counts as asked: a click there wanted the page, not the bar.
    public mutating func dismiss() {
        asked = true
    }

    public mutating func reset() {
        place = nil
        asked = false
    }
}

public enum AskBarPlacement {
    public static let gap: CGFloat = 8
    private static let margin: CGFloat = 6

    /// Above the highlighted words, or below them where there is no room; inside a picture's top left corner. Always
    /// on the display, and beside the pointer when the words run past the display.
    public static func origin(size: CGSize, subject: AskSubject, target: CGRect?, pointer: CGPoint, display: CGRect) -> CGPoint {
        let near = CGRect(x: pointer.x - size.width / 2, y: pointer.y - 10, width: size.width, height: 20)
        let seen = target.map { $0.intersection(display) } ?? .null
        let box = seen.isNull || seen.isEmpty ? near : seen
        var point: CGPoint
        switch subject {
        case .image:
            point = CGPoint(x: box.minX + gap, y: box.minY + gap)
        case .text:
            point = CGPoint(x: box.minX, y: box.minY - gap - size.height)
            if point.y < display.minY + margin { point.y = box.maxY + gap }
            if point.y + size.height > display.maxY - margin { point = CGPoint(x: near.minX, y: near.minY - gap - size.height) }
        }
        point.x = min(max(point.x, display.minX + margin), max(display.minX + margin, display.maxX - size.width - margin))
        point.y = min(max(point.y, display.minY + margin), max(display.minY + margin, display.maxY - size.height - margin))
        return point
    }
}
