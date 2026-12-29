import AppKit
import PointerCore
import QuartzCore

/// The small bar beside highlighted words, or on a picture the pointer rests on, in Safari and Chrome. It asks only
/// after a gesture that can highlight, or a rest, and it is shown only once Electron says it may be.
final class AskBar {
    private static let settle = 0.12
    private static let restTick = 0.2
    private static let visibleFor: TimeInterval = 12
    /// How far the pointer may leave a picture before its bar goes.
    private static let slack: CGFloat = 24

    var strings = PointerStrings()
    var look = PointerLook()
    var pressed: ((WebFind, AskAction, CGPoint) -> Void)?

    private let hits: HitTester
    private let ownerPid: pid_t
    private var on = false
    private var monitors: [Any] = []
    private var scrolls: Any?
    private var activation: NSObjectProtocol?
    private var restTimer: Timer?
    private var hideTimer: Timer?
    private var gesture = SelectionGesture()
    private var rest = RestWatch()
    /// The picture whose bar was used or clicked away: left alone until the pointer has left it.
    private var finished: CGRect?
    private var offers = 0
    private var offer: (id: Int, find: WebFind, subject: AskSubject, point: CGPoint)?
    private var panel: NSPanel?
    private var frame = CGRect.null

    init(hits: HitTester, ownerPid: pid_t) {
        self.hits = hits
        self.ownerPid = ownerPid
    }

    func setOn(_ wanted: Bool) {
        guard wanted != on else { return }
        on = wanted
        guard on else {
            hide()
            for monitor in monitors { NSEvent.removeMonitor(monitor) }
            monitors = []
            if let activation { NSWorkspace.shared.notificationCenter.removeObserver(activation) }
            activation = nil
            restTimer?.invalidate()
            restTimer = nil
            return
        }
        // Other apps' mouse buttons only; the bar's own clicks never come here.
        if let down = NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDown, handler: { [weak self] _ in self?.down() }) { monitors.append(down) }
        if let up = NSEvent.addGlobalMonitorForEvents(matching: .leftMouseUp, handler: { [weak self] event in
            self?.up(clicks: event.clickCount, shift: event.modifierFlags.contains(.shift))
        }) { monitors.append(up) }
        activation = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] _ in
            self?.hide()
            self?.watchRests()
        }
        watchRests()
    }

    private var browserInFront: Bool {
        AskBrowsers.includes(NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
    }

    private func down() {
        if panel != nil, offer?.subject == .image { finished = offer?.find.rect }
        hide()
        rest.dismiss()
        if browserInFront { gesture.down(at: Screens.pointer()) }
    }

    private func up(clicks: Int, shift: Bool) {
        let start = gesture.start, end = Screens.pointer()
        guard gesture.up(at: end, clicks: clicks, shift: shift), let start, browserInFront else { return }
        let ask = nextOffer()
        // The browser settles its selection after the button is up.
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.settle) { [weak self] in
            guard let self, self.offers == ask else { return }
            self.hits.selection(from: start, to: end) { self.found($0, .text, at: end, ask) }
        }
    }

    /// The pointer is read a few times a second, and only while one of the browsers is in front.
    private func watchRests() {
        guard on, browserInFront else {
            restTimer?.invalidate()
            restTimer = nil
            rest.reset()
            return
        }
        if let browser = NSWorkspace.shared.frontmostApplication?.processIdentifier { hits.wake(browser) }
        guard restTimer == nil else { return }
        restTimer = Timer.scheduledTimer(withTimeInterval: Self.restTick, repeats: true) { [weak self] _ in self?.rested() }
    }

    private func rested() {
        let point = Screens.pointer()
        if panel != nil {
            if offer?.subject == .image, let rect = offer?.find.rect, !rect.union(frame).insetBy(dx: -Self.slack, dy: -Self.slack).contains(point) { hide() }
            return
        }
        if let done = finished {
            if done.contains(point) { return }
            finished = nil
        }
        // Highlighted words waiting on Electron's answer are not dropped for the picture beside them.
        guard offer?.subject != .text else { return }
        guard rest.moved(to: point, at: CACurrentMediaTime()), NSEvent.pressedMouseButtons == 0 else { return }
        let ask = nextOffer()
        hits.image(at: point) { [weak self] in self?.found($0, .image, at: point, ask) }
    }

    private func nextOffer() -> Int {
        offers += 1
        offer = nil
        return offers
    }

    private func found(_ find: WebFind?, _ subject: AskSubject, at point: CGPoint, _ ask: Int) {
        guard on, ask == offers, let find else { return }
        offer = (ask, find, subject, point)
        Pipe.send(.barOffer(id: ask, subject, site: find.site, windowTitle: find.windowTitle))
    }

    func show(offer id: Int) {
        guard on, let offer, offer.id == id, browserInFront, panel == nil else { return }
        let buttons = AskAction.offered(for: offer.subject).compactMap { action -> NSButton? in
            let title = [.translate: strings.barTranslate, .explain: strings.barExplain, .ask: strings.barAsk][action] ?? ""
            guard !title.isEmpty else { return nil }
            let button = BarButton(title: title) { [weak self] in self?.press(action) }
            if action == .ask, let icon = NSRunningApplication(processIdentifier: ownerPid)?.icon {
                icon.size = NSSize(width: 16, height: 16)
                button.image = icon
                button.imagePosition = .imageLeading
            }
            return button
        }
        guard !buttons.isEmpty else { return }
        let more = BarButton(title: "") { [weak self] in self?.menu() }
        more.image = NSImage(systemSymbolName: "ellipsis", accessibilityDescription: strings.barMore)
        more.imagePosition = .imageOnly
        more.toolTip = strings.barMore

        let stack = NSStackView(views: buttons + [more])
        stack.orientation = .horizontal
        stack.spacing = 2
        stack.edgeInsets = NSEdgeInsets(top: 4, left: 6, bottom: 4, right: 6)
        let size = stack.fittingSize
        let box = NSVisualEffectView(frame: NSRect(origin: .zero, size: size))
        box.material = .popover
        box.appearance = NSAppearance(named: look.dark ? .darkAqua : .aqua)
        box.state = .active
        box.wantsLayer = true
        box.layer?.cornerRadius = 10
        box.layer?.masksToBounds = true
        stack.frame = box.bounds
        box.addSubview(stack)

        let origin = AskBarPlacement.origin(size: size, subject: offer.subject, target: offer.find.rect, pointer: offer.point, display: Screens.display(containing: offer.point))
        frame = CGRect(origin: origin, size: size)
        let made = NSPanel(contentRect: Screens.flipped(frame), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        made.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.assistiveTechHighWindow)))
        made.isOpaque = false
        made.backgroundColor = .clear
        made.hasShadow = true
        made.hidesOnDeactivate = false
        made.isReleasedWhenClosed = false
        made.becomesKeyOnlyIfNeeded = true
        made.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        made.contentView = box
        made.orderFrontRegardless()
        panel = made
        // What the bar sits beside moves with the page.
        scrolls = NSEvent.addGlobalMonitorForEvents(matching: .scrollWheel) { [weak self] _ in self?.hide() }
        hideTimer = Timer.scheduledTimer(withTimeInterval: Self.visibleFor, repeats: false) { [weak self] _ in self?.hide() }
    }

    func hide() {
        _ = nextOffer()
        hideTimer?.invalidate()
        hideTimer = nil
        if let scrolls { NSEvent.removeMonitor(scrolls) }
        scrolls = nil
        panel?.orderOut(nil)
        panel = nil
        frame = .null
    }

    private func press(_ action: AskAction) {
        guard let offer else { return }
        rest.dismiss()
        if offer.subject == .image { finished = offer.find.rect }
        hide()
        pressed?(offer.find, action, offer.point)
    }

    private func menu() {
        guard let panel, let view = panel.contentView, let offer else { return }
        hideTimer?.invalidate()
        let menu = NSMenu()
        if let site = offer.find.site, !strings.barHide.isEmpty {
            menu.addItem(MenuItem(strings.barHide.replacingOccurrences(of: "{site}", with: site)) { [weak self] in
                self?.hide()
                Pipe.send(.barHide(site: site))
            })
        }
        if !strings.barOff.isEmpty {
            menu.addItem(MenuItem(strings.barOff) { [weak self] in
                self?.hide()
                Pipe.send(.barOff)
            })
        }
        menu.popUp(positioning: nil, at: NSPoint(x: view.bounds.maxX - 24, y: 0), in: view)
    }
}

/// A flat button that lights up under the pointer and takes the first click.
private final class BarButton: NSButton {
    private let run: () -> Void

    init(title: String, run: @escaping () -> Void) {
        self.run = run
        super.init(frame: .zero)
        self.title = title
        font = .systemFont(ofSize: 13, weight: .medium)
        bezelStyle = .accessoryBar
        isBordered = true
        showsBorderOnlyWhileMouseInside = true
        target = self
        action = #selector(clicked)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    @objc private func clicked() { run() }
}

private final class MenuItem: NSMenuItem {
    private let run: () -> Void

    init(_ title: String, run: @escaping () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(chosen), keyEquivalent: "")
        target = self
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("not from a nib") }

    @objc private func chosen() { run() }
}
