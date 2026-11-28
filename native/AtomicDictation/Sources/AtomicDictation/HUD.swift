// The small floating panel that says what dictation is doing: listening (with
// the live text), typing, and every failure in one plain sentence. It never
// takes focus, so the app being dictated into keeps the caret.
import AppKit

final class HUD {
    enum Tone {
        case normal
        case error
    }

    private let panel: NSPanel
    private let label = NSTextField(wrappingLabelWithString: "")
    private let dot = NSView()
    private var hideWork: DispatchWorkItem?

    init() {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 420, height: 56),
                        styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: true)
        panel.level = .statusBar
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]

        let background = NSVisualEffectView()
        background.material = .hudWindow
        background.blendingMode = .behindWindow
        background.state = .active
        background.wantsLayer = true
        background.layer?.cornerRadius = 14
        background.layer?.masksToBounds = true

        dot.wantsLayer = true
        dot.layer?.cornerRadius = 5
        dot.translatesAutoresizingMaskIntoConstraints = false
        label.font = .systemFont(ofSize: 13, weight: .medium)
        label.textColor = .labelColor
        label.maximumNumberOfLines = 4
        label.lineBreakMode = .byTruncatingHead
        label.translatesAutoresizingMaskIntoConstraints = false
        background.addSubview(dot)
        background.addSubview(label)
        NSLayoutConstraint.activate([
            dot.widthAnchor.constraint(equalToConstant: 10),
            dot.heightAnchor.constraint(equalToConstant: 10),
            dot.leadingAnchor.constraint(equalTo: background.leadingAnchor, constant: 14),
            dot.centerYAnchor.constraint(equalTo: background.centerYAnchor),
            label.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 10),
            label.trailingAnchor.constraint(equalTo: background.trailingAnchor, constant: -14),
            label.topAnchor.constraint(equalTo: background.topAnchor, constant: 10),
            label.bottomAnchor.constraint(equalTo: background.bottomAnchor, constant: -10),
            label.widthAnchor.constraint(lessThanOrEqualToConstant: 480),
        ])
        panel.contentView = background
    }

    /// `hideAfter` nil keeps it up (listening); otherwise it fades out.
    /// Where the caret is (Cocoa screen coordinates): the bubble sits just
    /// under it, or above it near the bottom of the screen. Nil: bottom center.
    var anchor: NSRect?

    func show(_ text: String, tone: Tone = .normal, recording: Bool = false, hideAfter: TimeInterval? = nil) {
        hideWork?.cancel()
        label.stringValue = text
        dot.layer?.backgroundColor = (tone == .error ? NSColor.systemOrange : recording ? NSColor.systemRed : NSColor.systemBlue).cgColor
        let size = panel.contentView?.fittingSize ?? NSSize(width: 300, height: 44)
        let width = min(max(size.width, 220), 520)
        let height = max(size.height, 40)
        if let anchor, let screen = NSScreen.screens.first(where: { $0.frame.intersects(anchor) }) {
            let visible = screen.visibleFrame
            var origin = NSPoint(x: anchor.minX - 12, y: anchor.minY - height - 8)
            if origin.y < visible.minY { origin.y = anchor.maxY + 8 }
            origin.x = min(max(origin.x, visible.minX + 8), visible.maxX - width - 8)
            origin.y = min(max(origin.y, visible.minY + 8), visible.maxY - height - 8)
            panel.setFrame(NSRect(origin: origin, size: NSSize(width: width, height: height)), display: true)
        } else {
            let screen = NSScreen.screens.first { NSMouseInRect(NSEvent.mouseLocation, $0.frame, false) } ?? NSScreen.main
            if let visible = screen?.visibleFrame {
                panel.setFrame(NSRect(x: visible.midX - width / 2, y: visible.minY + 96, width: width, height: height), display: true)
            }
        }
        panel.alphaValue = 1
        panel.orderFrontRegardless()
        if let hideAfter {
            let work = DispatchWorkItem { [weak self] in self?.hide() }
            hideWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + hideAfter, execute: work)
        }
    }

    func hide() {
        hideWork?.cancel()
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = 0.2
            panel.animator().alphaValue = 0
        }, completionHandler: { [panel] in panel.orderOut(nil) })
    }
}
