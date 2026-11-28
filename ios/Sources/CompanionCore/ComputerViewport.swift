// The geometry behind pinch, pan and tap on a bot's computer.
//
// A frame is drawn aspect-fit inside the view (letterboxed), then zoomed
// about a focal point. The view state is stored in IMAGE space, not view
// points: `zoom` is a multiple of the fit scale and `center` is the
// normalized (0...1) frame point sitting in the middle of the view. Because
// nothing here is measured in view points, rotating the phone or resizing the
// pane keeps the same part of the screen in the middle at the same zoom.
//
// A tap becomes a normalized (u, v) over the frame the person saw. The phone
// never needs the host's scale factor or monitor layout: the host resized the
// capture itself, so it is the one that maps (u, v) back to a monitor and
// pixel. See docs/computer-pointer-contract.md.
import CoreGraphics
import Foundation

public struct ComputerViewport: Equatable, Sendable {
    public static let maxZoom: CGFloat = 8
    /// Zoom a double-tap jumps to from fit.
    public static let doubleTapZoom: CGFloat = 2.5

    /// 1 is "fit the whole frame"; never below.
    public private(set) var zoom: CGFloat
    /// Normalized frame point shown in the middle of the view.
    public private(set) var center: CGPoint

    public init(zoom: CGFloat = 1, center: CGPoint = CGPoint(x: 0.5, y: 0.5)) {
        self.zoom = min(max(zoom, 1), Self.maxZoom)
        self.center = center
        self.center = clamped(center, zoom: self.zoom, container: nil, image: nil)
    }

    public var isFit: Bool { zoom <= 1.0001 }

    // MARK: Layout

    /// Points per frame pixel at fit (aspect-fit, letterboxed).
    public static func fitScale(container: CGSize, image: CGSize) -> CGFloat {
        guard container.width > 0, container.height > 0, image.width > 0, image.height > 0 else { return 0 }
        return min(container.width / image.width, container.height / image.height)
    }

    /// Fraction of the frame visible along each axis at the current zoom.
    public func visibleSpan(container: CGSize, image: CGSize) -> CGSize {
        let s = Self.fitScale(container: container, image: image) * zoom
        guard s > 0 else { return CGSize(width: 1, height: 1) }
        return CGSize(width: container.width / (image.width * s), height: container.height / (image.height * s))
    }

    // MARK: Mapping

    /// View point (in the container's coordinate space) to a normalized frame
    /// point, or nil when it lands in the letterbox bars outside the frame.
    public func framePoint(forViewPoint p: CGPoint, container: CGSize, image: CGSize) -> CGPoint? {
        let s = Self.fitScale(container: container, image: image) * zoom
        guard s > 0 else { return nil }
        let u = center.x + (p.x - container.width / 2) / (image.width * s)
        let v = center.y + (p.y - container.height / 2) / (image.height * s)
        guard (0...1).contains(u), (0...1).contains(v) else { return nil }
        return CGPoint(x: u, y: v)
    }

    /// Inverse of `framePoint`, for drawing the pointer marker.
    public func viewPoint(forFramePoint f: CGPoint, container: CGSize, image: CGSize) -> CGPoint {
        let s = Self.fitScale(container: container, image: image) * zoom
        return CGPoint(
            x: container.width / 2 + (f.x - center.x) * image.width * s,
            y: container.height / 2 + (f.y - center.y) * image.height * s
        )
    }

    // MARK: Gestures

    /// Pinch: change zoom by `factor` keeping the frame point under `anchor`
    /// (a view point) where it is.
    public mutating func pinch(factor: CGFloat, anchor: CGPoint, container: CGSize, image: CGSize) {
        let before = rawFramePoint(anchor, container: container, image: image)
        zoom = min(max(zoom * factor, 1), Self.maxZoom)
        guard let before else { center = clamped(center, zoom: zoom, container: container, image: image); return }
        let s = Self.fitScale(container: container, image: image) * zoom
        guard s > 0 else { return }
        center = clamped(
            CGPoint(
                x: before.x - (anchor.x - container.width / 2) / (image.width * s),
                y: before.y - (anchor.y - container.height / 2) / (image.height * s)
            ),
            zoom: zoom, container: container, image: image)
    }

    /// Pan by a drag translation in view points; the content follows the finger.
    public mutating func pan(by t: CGSize, container: CGSize, image: CGSize) {
        let s = Self.fitScale(container: container, image: image) * zoom
        guard s > 0 else { return }
        center = clamped(
            CGPoint(x: center.x - t.width / (image.width * s), y: center.y - t.height / (image.height * s)),
            zoom: zoom, container: container, image: image)
    }

    /// Double-tap: fit -> zoomed on the tapped point, zoomed -> fit.
    public mutating func toggleZoom(at anchor: CGPoint, container: CGSize, image: CGSize) {
        if isFit {
            pinch(factor: Self.doubleTapZoom, anchor: anchor, container: container, image: image)
        } else {
            self = ComputerViewport()
        }
    }

    // MARK: Internals

    private func rawFramePoint(_ p: CGPoint, container: CGSize, image: CGSize) -> CGPoint? {
        let s = Self.fitScale(container: container, image: image) * zoom
        guard s > 0 else { return nil }
        return CGPoint(
            x: center.x + (p.x - container.width / 2) / (image.width * s),
            y: center.y + (p.y - container.height / 2) / (image.height * s))
    }

    /// Keep the frame filling the view where it can: an axis whose visible
    /// span is under 1 pans edge to edge, one that is 1 or more stays centered.
    /// Without sizes (init, before layout) only the 0...1 bound applies.
    private func clamped(_ c: CGPoint, zoom: CGFloat, container: CGSize?, image: CGSize?) -> CGPoint {
        guard let container, let image else {
            return CGPoint(x: min(max(c.x, 0), 1), y: min(max(c.y, 0), 1))
        }
        var probe = self
        probe.zoom = zoom
        let span = probe.visibleSpan(container: container, image: image)
        func axis(_ value: CGFloat, _ span: CGFloat) -> CGFloat {
            span >= 1 ? 0.5 : min(max(value, span / 2), 1 - span / 2)
        }
        return CGPoint(x: axis(c.x, span.width), y: axis(c.y, span.height))
    }
}

/// What the phone tells the host about a touch on This Mac's picture
/// (docs/computer-pointer-contract.md, `remote-input` with `type: "pointer"`).
/// `u`/`v` are normalized (0...1) over the `remote-frame` picture that was on
/// screen, with that picture's pixel size and display so the host can reject a
/// stale frame. `drag` carries where the finger lifted (`toU`/`toV`); `scroll`
/// carries a direction and an amount of wheel steps.
public struct ComputerPointerEvent: Codable, Equatable, Sendable {
    public enum Action: String, Codable, Sendable { case tap, doubleTap, secondaryTap, drag, scroll }
    public enum Direction: String, Codable, Sendable { case up, down, left, right }
    public var type = "pointer"
    public var action: Action
    public var u: Double
    public var v: Double
    public var frameWidth: Int
    public var frameHeight: Int
    public var display: String?
    public var toU: Double?
    public var toV: Double?
    public var direction: Direction?
    public var amount: Int?

    public init(action: Action, u: Double, v: Double, frameWidth: Int, frameHeight: Int, display: String? = nil,
                toU: Double? = nil, toV: Double? = nil, direction: Direction? = nil, amount: Int? = nil) {
        self.action = action
        self.u = u
        self.v = v
        self.frameWidth = frameWidth
        self.frameHeight = frameHeight
        self.display = display
        self.toU = toU
        self.toV = toV
        self.direction = direction
        self.amount = amount
    }

    /// An event at a point of the frame the person was looking at, or nil when
    /// that frame has no size. Points are clamped into the frame so a touch on
    /// its very edge still lands. `to` is the drag's end point.
    public static func at(_ action: Action, point: CGPoint, frame: CGSize, display: String? = nil,
                          to end: CGPoint? = nil, direction: Direction? = nil, amount: Int? = nil) -> ComputerPointerEvent? {
        let w = Int(frame.width.rounded()), h = Int(frame.height.rounded())
        guard w > 0, h > 0 else { return nil }
        func unit(_ v: CGFloat) -> Double { Double(min(max(v, 0), 1)) }
        return ComputerPointerEvent(
            action: action, u: unit(point.x), v: unit(point.y), frameWidth: w, frameHeight: h, display: display,
            toU: end.map { unit($0.x) }, toV: end.map { unit($0.y) },
            direction: direction, amount: amount.map { min(max($0, 1), 20) }
        )
    }

    /// The wheel direction and step count for a finger travelling `travel`
    /// points. Content follows the finger, so dragging up scrolls down.
    public static func scroll(forTravel travel: CGSize, pointsPerStep: CGFloat = 24) -> (direction: Direction, amount: Int)? {
        let vertical = abs(travel.height) >= abs(travel.width)
        let distance = vertical ? abs(travel.height) : abs(travel.width)
        let amount = Int((distance / pointsPerStep).rounded())
        guard amount >= 1 else { return nil }
        let direction: Direction = vertical ? (travel.height < 0 ? .down : .up) : (travel.width < 0 ? .right : .left)
        return (direction, min(amount, 20))
    }
}

/// A single tap is delivered the moment it lands, so a double-tap (which
/// zooms) arrives as a tap followed by a second one. The second is the zoom
/// gesture, not a click: it is swallowed if it follows the last delivered tap
/// closely in time and place.
public struct ComputerTapFilter: Sendable {
    public static let doubleTapWindow: TimeInterval = 0.3
    public static let doubleTapSlop: CGFloat = 24

    private var last: (time: TimeInterval, point: CGPoint)?

    public init() {}

    /// True when the tap should go to the host. `point` is in view points.
    public mutating func shouldDeliver(at point: CGPoint, now: TimeInterval) -> Bool {
        defer { last = (now, point) }
        guard let last else { return true }
        let near = hypot(point.x - last.point.x, point.y - last.point.y) <= Self.doubleTapSlop
        return !(now - last.time <= Self.doubleTapWindow && near)
    }
}
