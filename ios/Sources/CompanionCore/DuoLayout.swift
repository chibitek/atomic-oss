import Foundation

/// Window space, never a device name, determines the available columns.
public struct DuoLayout: Equatable {
    public let sideInset: Double
    public let showsRail: Bool
    public let showsSplit: Bool

    public init(width: Double, height: Double, trailingInset: Double = 0, topInset: Double = 0) {
        // Side-status windows reserve a full control column. Ordinary landscape
        // iPhones have smaller cutout insets and keep their existing layout.
        sideInset = trailingInset >= 60 && topInset < 20 ? trailingInset : 0
        showsRail = height >= 500 && (sideInset > 0 || width >= 600)
        showsSplit = width >= 850 && height >= 500 && width > height
    }
}
