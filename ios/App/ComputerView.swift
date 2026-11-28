// A bot's computer, live.
//
// The harness already screenshots a working bot every few seconds and pushes
// the frame to any client that asked for it. This is that, and nothing more:
// no clicking or typing here. Watching is the useful half on a phone; driving
// This Mac on purpose lives in RemoteDesktopView, one tap away, and a shell
// in TerminalView. The picture can be pinched, panned and double-tapped to
// zoom.
//
// Frames are expensive (hundreds of kilobytes of base64 each), so they are
// off unless this view is on screen. `watchScreen` reopens the stream asking
// for them and `stopWatchingScreen` reopens it asking not to; both resume
// from the cursor, so the reconnect costs nothing but a round trip.
import SwiftUI
import CompanionCore
// Unconditional for the same reason as ChatView: `UIImage` is used below
// without a guard, so a conditional import would only change which error a
// non-UIKit build fails with.
import UIKit

struct ComputerView: View {
    let bot: Bot
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var confirmingDesktop = false
    @State private var openingDesktop = false
    @State private var desktopURL: URL?
    @State private var desktopError: String?
    /// Zoom and pan live in frame space (see ComputerViewport), so rotating
    /// the phone keeps the same part of the screen in the middle.
    @State private var viewport = ComputerViewport()
    @State private var lastMagnification: CGFloat = 1
    @State private var lastTranslation: CGSize = .zero
    @State private var fullScreen = false
    /// The computer's Terminal settings, read when this opens. Nil until
    /// then, and on a computer that predates the Terminal.
    @State private var terminalFeatures: ConfigFeatures?

    private var frame: ScreenFrame? { session.state.screens[bot.id] }

    /// The bot as the stream last described it — `busy` is what tells us
    /// whether more frames are coming or this is the last one.
    private var current: Bot { session.state.bot(bot.id) ?? bot }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            if let image = frame.flatMap(\.data).flatMap(UIImage.init(data:)) {
                zoomable(image)
            } else {
                waiting
            }
        }
        .navigationTitle(current.name)
        .navigationBarTitleDisplayMode(.inline)
        .fullScreenChrome($fullScreen)
        .toolbar {
            // The computer refuses a device its owner has not given terminal
            // access, in words that say where to turn it on; offering the
            // button only waits on the computer's own Terminal setting.
            if terminalFeatures?.terminal == true, !session.isPhoneWorkspace, !fullScreen {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink {
                        TerminalView(bot: current, localEnabled: terminalFeatures?.localTerminal == true)
                    } label: {
                        Image(systemName: "terminal")
                    }
                    .accessibilityLabel("Terminal")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                // Busy is the difference between "the picture is a moment old"
                // and "the picture is however it was left" — worth saying,
                // because a still frame looks identical either way. Busy off
                // the screen is neither: no picture is being taken at all.
                switch current.screenPreview {
                case .live:
                    Text("Preview")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Color.green)
                case .offScreen:
                    Text("Working")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Color.secondary)
                case .idle:
                    Text("Idle")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Color.secondary)
                }
            }
        }
        .safeAreaInset(edge: .bottom) {
            // A VPS-backed bot is "cloud" too, but the server refuses to mint
            // an interactive desktop for it — no button beats a dead one. An
            // older harness never sends cloudBackend, so nil keeps the button.
            // Minting a desktop session is admin-only on a server, too.
            // This Mac: the harness decides whether the bot really uses the
            // host (an unset choice usually means it) and says so plainly if
            // not, so the button only skips the choices that clearly aren't.
            if fullScreen {
                EmptyView()
            } else if current.computer == nil || current.computer == "local", session.canAdminister, !session.isPhoneWorkspace {
                NavigationLink {
                    RemoteDesktopView(bot: current)
                } label: {
                    Label("Control this Mac", systemImage: "hand.tap")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .background(.ultraThinMaterial)
            } else if current.computer == "cloud" && current.cloudBackend != "vps" && session.canAdminister {
                VStack(spacing: 8) {
                    if let desktopError {
                        Text(desktopError)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .multilineTextAlignment(.center)
                    }
                    Button {
                        confirmingDesktop = true
                    } label: {
                        if openingDesktop {
                            ProgressView()
                                .tint(.white)
                                .frame(maxWidth: .infinity)
                        } else {
                            Label("Open live cloud desktop", systemImage: "display")
                                .frame(maxWidth: .infinity)
                        }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(openingDesktop)
                    Text("Interactive VNC session. Access must be enabled for this device in the Mac's Phone settings.")
                        .font(.caption)
                        .foregroundStyle(Color.white.opacity(0.6))
                        .multilineTextAlignment(.center)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .background(.ultraThinMaterial)
            }
        }
        .alert("Open live cloud desktop?", isPresented: $confirmingDesktop) {
            Button("Cancel", role: .cancel) {}
            Button("Open desktop") { Task { await openDesktop() } }
        } message: {
            Text("This gives this device full control of the cloud computer, including anything signed in inside it.")
        }
        .sheet(
            isPresented: Binding(
                get: { desktopURL != nil },
                set: { if !$0 { desktopURL = nil } }
            )
        ) {
            if let desktopURL {
                CloudDesktopBrowser(url: desktopURL)
                    .ignoresSafeArea()
            }
        }
        .onAppear {
            session.watchScreen(of: bot.id)
        }
        .task {
            if !session.isPhoneWorkspace { terminalFeatures = await session.configStatus()?.features }
        }
        .onDisappear {
            session.stopWatchingScreen(of: bot.id)
        }
    }

    /// The frame, zoomed and panned. Pinch zooms about the fingers, one finger
    /// pans while zoomed, double-tap toggles fit and zoom. Taps are not
    /// sent anywhere: this is the bot's screen, not This Mac.
    private func zoomable(_ image: UIImage) -> some View {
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
                    .accessibilityLabel("\(current.name)'s computer")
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
                        let step = CGSize(width: value.translation.width - lastTranslation.width,
                                          height: value.translation.height - lastTranslation.height)
                        lastTranslation = value.translation
                        viewport.pan(by: step, container: container, image: pixels)
                    }
                    .onEnded { _ in lastTranslation = .zero }
            )
            .simultaneousGesture(
                SpatialTapGesture(count: 2).onEnded { value in
                    withAnimation(.snappy(duration: 0.25)) {
                        viewport.toggleZoom(at: value.location, container: container, image: pixels)
                    }
                }
            )
        }
    }

    private var waiting: some View {
        VStack(spacing: 12) {
            switch current.screenPreview {
            case .live:
                ProgressView().tint(.white)
                Text("Waiting for a frame…")
                    .font(.system(size: 15))
                    .foregroundStyle(Color.white.opacity(0.7))
            case .offScreen:
                // Working on text or a shell: the harness takes no frames
                // until a turn reaches for the screen, so a spinner here
                // would spin for the whole turn.
                Text("\(current.name) is working, but not on a screen right now.")
                    .font(.system(size: 15))
                    .foregroundStyle(Color.white.opacity(0.7))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
                Text("A picture appears here when it uses its computer or browser.")
                    .font(.system(size: 13))
                    .foregroundStyle(Color.white.opacity(0.45))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
            case .idle:
                ProgressView().tint(.white)
                Text("Nothing to show yet")
                    .font(.system(size: 15))
                    .foregroundStyle(Color.white.opacity(0.7))
                // An idle bot is not being screenshotted at all, so this would
                // otherwise be an indefinite spinner with no explanation.
                Text("This bot's computer is only captured while it is working.")
                    .font(.system(size: 13))
                    .foregroundStyle(Color.white.opacity(0.45))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 32)
            }
        }
    }

    @MainActor
    private func openDesktop() async {
        openingDesktop = true
        desktopError = nil
        defer { openingDesktop = false }
        do {
            desktopURL = try await session.cloudDesktop(for: current)
        } catch {
            desktopError = error.localizedDescription
        }
    }
}
