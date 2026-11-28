// This Mac, from the phone: a fresh picture about once a second, and taps,
// scrolls, keys and typing sent back (server/remote-desktop.ts). Watching
// needs only the device's remote desktop access; touching needs Take control,
// which pauses the bot so a tap never races its next action. Face ID guards
// the take, and leaving the screen gives control back.
//
// The picture can be pinched (1x to 8x), panned and double-tapped to zoom.
// While controlling: tap clicks, two-finger tap or long-press right-clicks,
// long-press then drag drags, and a one-finger swipe at 1x scrolls. The
// shortcut bar latches Cmd, Ctrl, Option and Shift for combos and maps copy,
// paste and the rest to the host's own keys. Every touch is sent as a
// point on the picture (docs/computer-pointer-contract.md); the host maps it,
// and answers stale-frame if the screen changed under the picture.
//
// The toolbar's Terminal opens a shell on this same Mac (TerminalView, place
// "This computer"), so the remote view and its shell sit one tap apart.
import SwiftUI
import CompanionCore
import UIKit

struct RemoteDesktopView: View {
    let bot: Bot
    @Environment(Session.self) private var session
    @State private var frame: RemoteFrame?
    @State private var image: UIImage?
    @State private var controlling = false
    @State private var busy = false
    @State private var text = ""
    @State private var error: String?
    /// Zoom and pan live in picture space (see ComputerViewport).
    @State private var viewport = ComputerViewport()
    @State private var lastMagnification: CGFloat = 1
    @State private var lastTranslation: CGSize = .zero
    @State private var tapFilter = ComputerTapFilter()
    /// Where the last touch landed, normalized over the picture.
    @State private var marker: CGPoint?
    @State private var latch = RemoteModifierLatch()
    /// One lease per visit, so release undoes only this phone's take.
    @State private var leaseId = "phone-" + UUID().uuidString.replacingOccurrences(of: "-", with: "")
    /// Full screen keeps only what driving needs: the typing row while
    /// controlling, the take button otherwise.
    @State private var fullScreen = false
    /// The Mac's Terminal settings, read when this opens; nil on a Mac that
    /// predates the Terminal.
    @State private var terminalFeatures: ConfigFeatures?

    var body: some View {
        VStack(spacing: 0) {
            ZStack {
                Color.black
                if let image, let frame {
                    zoomable(image, frame)
                } else {
                    ProgressView().tint(.white)
                }
            }
            controls
        }
        .navigationTitle("This Mac")
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenChrome($fullScreen)
        .toolbar {
            if terminalFeatures?.terminal == true, !session.isPhoneWorkspace, !fullScreen {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink {
                        TerminalView(bot: bot, localEnabled: terminalFeatures?.localTerminal == true, place: .local)
                    } label: {
                        Image(systemName: "terminal")
                    }
                    .accessibilityLabel("Terminal")
                }
            }
        }
        .task {
            if !session.isPhoneWorkspace { terminalFeatures = await session.configStatus()?.features }
        }
        .task { await poll() }
        .onDisappear { if controlling { Task { try? await setControl(false) } } }
    }

    private var controls: some View {
        VStack(spacing: 10) {
            if let error {
                Text(error).font(.footnote).foregroundStyle(.red).multilineTextAlignment(.center)
            }
            if controlling {
                HStack {
                    TextField("Type on the Mac", text: $text)
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()
                        .textInputAutocapitalization(.never)
                        .onSubmit { sendText() }
                    Button("Send", action: sendText).disabled(text.isEmpty)
                }
                shortcutBar
                if !fullScreen {
                    Button("Give control back") { Task { await toggleControl() } }
                        .buttonStyle(.bordered)
                }
            } else {
                Button { Task { await toggleControl() } } label: {
                    Label("Take control", systemImage: "hand.tap").frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(busy)
                if !fullScreen {
                    Text("Pauses \(bot.name)'s computer use while you drive. Tap to click, two-finger tap or long-press to right-click, double tap to zoom.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                }
            }
        }
        .padding(fullScreen ? 8 : 14)
        .background(.ultraThinMaterial)
    }

    /// Modifiers first, then the one-tap actions. A held modifier rides on
    /// the next key, shortcut or single typed letter (RemoteModifierLatch).
    private var shortcutBar: some View {
        let os = frame?.hostOS ?? .macOS
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack {
                ForEach(RemoteModifier.allCases, id: \.self) { modifier in
                    modifierButton(modifier, os)
                }
                Divider().frame(height: 24)
                ForEach(RemoteShortcut.allCases, id: \.self) { shortcut in
                    Button {
                        sendKey(shortcut.keystroke(on: os))
                    } label: {
                        if let image = shortcut.systemImage {
                            Image(systemName: image).accessibilityLabel(shortcut.title)
                        } else {
                            Text(shortcut.title)
                        }
                    }
                    .buttonStyle(.bordered)
                }
                scrollButton("Scroll up", "up")
                scrollButton("Scroll down", "down")
            }
        }
    }

    private func modifierButton(_ modifier: RemoteModifier, _ os: RemoteHostOS) -> some View {
        let state = latch.state(of: modifier)
        return Button {
            latch.toggle(modifier)
        } label: {
            HStack(spacing: 4) {
                Text(modifier.title(on: os))
                if state == .locked { Image(systemName: "lock.fill").font(.caption2) }
            }
        }
        .buttonStyle(.bordered)
        .background(state == .off ? Color.clear : Color.accentColor.opacity(0.3), in: .rect(cornerRadius: 8))
        .accessibilityValue(state == .off ? "Off" : state == .once ? "Held for the next key" : "Locked")
    }

    private func sendKey(_ stroke: RemoteKeystroke) {
        send(latch.apply(to: stroke).input)
    }

    private func scrollButton(_ title: String, _ direction: String) -> some View {
        Button(title) {
            guard let frame else { return }
            send(["type": "scroll", "x": Int(frame.width / 2), "y": Int(frame.height / 2), "direction": direction])
        }
        .buttonStyle(.bordered)
    }

    /// The picture, zoomed and panned. Pinch zooms about the fingers, one
    /// finger pans while zoomed, double-tap toggles fit and zoom. Touches go to
    /// the Mac only while controlling.
    private func zoomable(_ image: UIImage, _ frame: RemoteFrame) -> some View {
        GeometryReader { geo in
            let container = geo.size
            let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
            let fit = ComputerViewport.fitScale(container: container, image: pixels)
            let scale = fit * viewport.zoom
            let origin = viewport.viewPoint(forFramePoint: .zero, container: container, image: pixels)
            ZStack(alignment: .topLeading) {
                Image(uiImage: image)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: pixels.width * scale, height: pixels.height * scale)
                    .offset(x: origin.x, y: origin.y)
                    .accessibilityLabel("This Mac's screen")
                if let marker {
                    let p = viewport.viewPoint(forFramePoint: marker, container: container, image: pixels)
                    Circle()
                        .strokeBorder(Color.white, lineWidth: 2)
                        .background(Circle().fill(Color.blue.opacity(0.35)))
                        .frame(width: 22, height: 22)
                        .position(x: p.x, y: p.y)
                        .allowsHitTesting(false)
                }
                if !viewport.isFit {
                    Text(String(format: "%.1f×", viewport.zoom))
                        .font(.system(size: 12, weight: .semibold).monospacedDigit())
                        .foregroundStyle(.white)
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(.black.opacity(0.55), in: Capsule())
                        .padding(8)
                        .allowsHitTesting(false)
                }
            }
            .frame(width: container.width, height: container.height, alignment: .topLeading)
            .clipped()
            .contentShape(Rectangle())
            // Two fingers right-click at their midpoint, mapped through the
            // zoom and pan like a single tap.
            .onTwoFingerTap { location in
                guard let point = viewport.framePoint(forViewPoint: location, container: container, image: pixels) else { return }
                sendPointer(.secondaryTap, at: point, frame: frame, pixels: pixels)
            }
            .gesture(
                MagnifyGesture()
                    .onChanged { value in
                        let anchor = CGPoint(x: value.startAnchor.x * container.width, y: value.startAnchor.y * container.height)
                        viewport.pinch(factor: value.magnification / lastMagnification, anchor: anchor, container: container, image: pixels)
                        lastMagnification = value.magnification
                    }
                    .onEnded { _ in lastMagnification = 1 }
            )
            .simultaneousGesture(
                DragGesture(minimumDistance: 6)
                    .onChanged { value in
                        guard !viewport.isFit else { return }
                        let step = CGSize(width: value.translation.width - lastTranslation.width,
                                          height: value.translation.height - lastTranslation.height)
                        lastTranslation = value.translation
                        viewport.pan(by: step, container: container, image: pixels)
                    }
                    .onEnded { value in
                        defer { lastTranslation = .zero }
                        // At fit there is nothing to pan, so the swipe is a scroll on the Mac.
                        guard viewport.isFit, let start = viewport.framePoint(forViewPoint: value.startLocation, container: container, image: pixels),
                              let wheel = ComputerPointerEvent.scroll(forTravel: value.translation) else { return }
                        sendPointer(.scroll, at: start, frame: frame, pixels: pixels, direction: wheel.direction, amount: wheel.amount)
                    }
            )
            // Both tap gestures run at once so a single tap is delivered the
            // moment it lands; ComputerTapFilter drops the second tap of a
            // double-tap, which is the zoom gesture, not a click.
            .simultaneousGesture(
                SpatialTapGesture(count: 2).onEnded { value in
                    withAnimation(.snappy(duration: 0.25)) {
                        viewport.toggleZoom(at: value.location, container: container, image: pixels)
                    }
                }
            )
            .simultaneousGesture(
                SpatialTapGesture(count: 1).onEnded { value in
                    guard let point = viewport.framePoint(forViewPoint: value.location, container: container, image: pixels),
                          tapFilter.shouldDeliver(at: value.location, now: ProcessInfo.processInfo.systemUptime)
                    else { return }
                    sendPointer(.tap, at: point, frame: frame, pixels: pixels)
                }
            )
            // Long-press is a right-click; keep going and it becomes a drag.
            .simultaneousGesture(
                LongPressGesture(minimumDuration: 0.5).sequenced(before: DragGesture(minimumDistance: 0)).onEnded { value in
                    guard case .second(true, let drag?) = value,
                          let start = viewport.framePoint(forViewPoint: drag.startLocation, container: container, image: pixels),
                          let end = viewport.framePoint(forViewPoint: drag.location, container: container, image: pixels)
                    else { return }
                    if hypot(drag.translation.width, drag.translation.height) < 12 {
                        sendPointer(.secondaryTap, at: start, frame: frame, pixels: pixels)
                    } else {
                        sendPointer(.drag, at: start, frame: frame, pixels: pixels, to: end)
                    }
                }
            )
        }
    }

    /// A touch as the host receives it. `pixels` is the picture as decoded;
    /// the host checks the echoed frame size against the last one it sent.
    private func sendPointer(_ action: ComputerPointerEvent.Action, at point: CGPoint, frame: RemoteFrame, pixels: CGSize,
                             to end: CGPoint? = nil, direction: ComputerPointerEvent.Direction? = nil, amount: Int? = nil) {
        guard controlling else { error = "Take control to click on the Mac."; return }
        let size = CGSize(width: frame.frameWidth ?? Int(pixels.width), height: frame.frameHeight ?? Int(pixels.height))
        guard let event = ComputerPointerEvent.at(action, point: point, frame: size, display: frame.display,
                                                  to: end, direction: direction, amount: amount) else { return }
        marker = point
        Task {
            do {
                try await session.remote { try await $0.remotePointer(botId: bot.id, event) }
                error = nil
            } catch is StaleFrameError {
                // The screen changed under the picture: drop the marker and
                // wait for the next frame. The same point is not retried.
                marker = nil
                error = "The screen changed. Tap again."
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func sendText() {
        guard !text.isEmpty else { return }
        if let combo = latch.keystroke(forTyped: text) {
            send(combo.input)
        } else {
            send(["type": "type", "text": text])
        }
        text = ""
    }

    private func send(_ input: [String: Any]) {
        Task {
            do {
                try await session.remote { try await $0.remoteInput(botId: bot.id, input) }
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    /// ponytail: one still picture about every second; a video stream is the
    /// upgrade if watching motion ever matters.
    private func poll() async {
        while !Task.isCancelled {
            do {
                let next = try await session.remote { try await $0.remoteFrame(botId: bot.id) }
                frame = next
                image = UIImage(data: next.image)
            } catch {
                self.error = error.localizedDescription
                try? await Task.sleep(for: .seconds(3))
            }
            try? await Task.sleep(for: .milliseconds(700))
        }
    }

    private func toggleControl() async {
        busy = true
        defer { busy = false }
        if !controlling {
            guard await BiometricApproval.authorize(reason: "Take control of this Mac") else { return }
        }
        do {
            try await setControl(!controlling)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func setControl(_ take: Bool) async throws {
        try await session.remote { try await $0.computerControl(botId: bot.id, take: take, leaseId: leaseId) }
        controlling = take
    }
}
