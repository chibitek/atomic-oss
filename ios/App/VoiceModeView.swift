import SwiftUI

/// Full-screen voice mode: the Atomic atom, alive. The nucleus swells with
/// your voice while it listens, the electrons race while the bot thinks, and
/// the whole atom throbs while the bot talks back. Tap the atom to interrupt;
/// End turns voice mode off; the corner button shrinks it back to the pill.
struct VoiceModeView: View {
    let voice: VoiceConversation
    var onMinimize: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @AppStorage(VoiceStyle.prefKey) private var styleRaw = VoiceStyle.fallback.rawValue

    private var style: VoiceStyle { VoiceStyle(rawValue: styleRaw) ?? .fallback }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            VStack(spacing: 0) {
                header
                Spacer(minLength: 12)
                VoiceVisual(voice: voice, style: style, reduceMotion: reduceMotion)
                    .frame(maxWidth: 360, maxHeight: 360)
                    .contentShape(Circle())
                    .onTapGesture { Task { await voice.interrupt() } }
                    .accessibilityLabel(statusLine)
                    .accessibilityHint("Tap to interrupt")
                    .accessibilityIdentifier("voice-atom")
                Spacer(minLength: 12)
                transcript
                endButton
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 24)
        }
        .preferredColorScheme(.dark)
        .statusBarHidden()
        .accessibilityIdentifier("voice-mode")
    }

    private var header: some View {
        HStack {
            Button(action: onMinimize) {
                Image(systemName: "chevron.down")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.7))
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Show the chat")
            Spacer()
            HStack(spacing: 6) {
                Text(voice.botName)
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.85))
                    .lineLimit(1)
                if voice.duplexActive {
                    Text("Duplex")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Color(red: 0.87, green: 0.84, blue: 1.0))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Color(red: 0.54, green: 0.48, blue: 1.0).opacity(0.28), in: Capsule())
                        .accessibilityIdentifier("voice-duplex-badge")
                }
            }
            Spacer()
            Menu {
                VoiceStylePicker()
            } label: {
                Image(systemName: "sparkles")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white.opacity(0.7))
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Change the look")
            .accessibilityIdentifier("voice-style-menu")
        }
        .padding(.top, 8)
    }

    private var transcript: some View {
        VStack(spacing: 10) {
            Text(statusLine)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(AtomPalette.color(for: voice.phase))
                .contentTransition(.opacity)
            if voice.phase == .listening, !voice.heard.isEmpty {
                Text(voice.heard)
                    .font(.system(size: 22, weight: .regular))
                    .foregroundStyle(.white)
                    .multilineTextAlignment(.center)
                    .lineLimit(4)
                    .minimumScaleFactor(0.7)
            }
            if let note = voice.note {
                Text(note)
                    .font(.system(size: 14))
                    .foregroundStyle(.orange)
                    .multilineTextAlignment(.center)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 120, alignment: .top)
        .animation(.easeInOut(duration: 0.2), value: voice.phase)
    }

    private var endButton: some View {
        Button {
            voice.stop()
        } label: {
            Label("End", systemImage: "xmark")
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(.white)
                .frame(maxWidth: 220, minHeight: 56)
                .background(Color.red.opacity(0.85), in: Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("End voice mode")
        .accessibilityIdentifier("voice-end")
    }

    private var statusLine: String {
        switch voice.phase {
        case .listening: return String(localized: "Listening")
        case .sending, .waiting: return String(localized: "Thinking")
        case .speaking: return String(localized: "Speaking. Tap to interrupt")
        case .idle: return String(localized: "Starting")
        }
    }
}

enum AtomPalette {
    static let yellow = Color(red: 0.988, green: 0.722, blue: 0.133)
    static let teal = Color(red: 0.020, green: 0.804, blue: 0.769)
    static let orange = Color(red: 0.969, green: 0.294, blue: 0.125)
    static let orbit = Color(red: 0.16, green: 0.42, blue: 0.66)

    /// The nucleus color tells the phase at a glance.
    static func color(for phase: VoiceConversation.Phase) -> Color {
        switch phase {
        case .listening: return teal
        case .sending, .waiting: return yellow
        case .speaking: return orange
        case .idle: return orbit
        }
    }
}

/// The Atomic atom drawn live: three orbits, three electrons, a glowing
/// nucleus. Polls the mic level every frame, so it follows your voice.
struct PulsingAtom: View {
    let voice: VoiceConversation
    let reduceMotion: Bool

    private struct Ring {
        let tilt: Double
        let color: Color
        let period: Double
        let phase: Double
    }

    private let rings: [Ring] = [
        Ring(tilt: 0, color: AtomPalette.yellow, period: 4.6, phase: 0.0),
        Ring(tilt: 60, color: AtomPalette.teal, period: 5.4, phase: 0.33),
        Ring(tilt: 120, color: AtomPalette.orange, period: 5.0, phase: 0.66),
    ]

    var body: some View {
        TimelineView(.animation(paused: reduceMotion)) { timeline in
            let t = timeline.date.timeIntervalSinceReferenceDate
            GeometryReader { geo in
                let size = min(geo.size.width, geo.size.height)
                let energy = energy(at: t)
                let glow = AtomPalette.color(for: voice.phase)
                ZStack {
                    // Outer halo: breathes with energy.
                    Circle()
                        .fill(RadialGradient(colors: [glow.opacity(0.35 + 0.35 * energy), .clear],
                                             center: .center, startRadius: 0, endRadius: size * 0.5))
                        .scaleEffect(0.75 + 0.35 * energy)
                    ForEach(rings.indices, id: \.self) { i in
                        orbit(rings[i], size: size, time: t, energy: energy)
                    }
                    // Nucleus.
                    Circle()
                        .fill(RadialGradient(colors: [.white, glow, glow.opacity(0.6)],
                                             center: .center, startRadius: 0, endRadius: size * 0.09))
                        .frame(width: size * 0.16, height: size * 0.16)
                        .scaleEffect(0.85 + 0.6 * energy)
                        .shadow(color: glow, radius: 12 + 30 * energy)
                }
                .frame(width: size, height: size)
                .position(x: geo.size.width / 2, y: geo.size.height / 2)
            }
        }
        .aspectRatio(1, contentMode: .fit)
    }

    /// 0...1: how alive the atom looks this frame.
    private func energy(at t: Double) -> Double {
        VoiceEnergy.at(t, phase: voice.phase, micLevel: Double(voice.micLevel), reduceMotion: reduceMotion)
    }

    private func orbit(_ ring: Ring, size: CGFloat, time: Double, energy: Double) -> some View {
        let a = size * 0.46
        let b = size * 0.17
        // Electrons race while thinking, ease while listening.
        let speed = VoiceEnergy.speed(for: voice.phase)
        let progress = reduceMotion ? ring.phase : (time * speed / ring.period + ring.phase).truncatingRemainder(dividingBy: 1)
        let angle = progress * 2 * .pi
        let dot = size * (0.05 + 0.02 * energy)
        return ZStack {
            Ellipse()
                .stroke(AtomPalette.orbit.opacity(0.55 + 0.4 * energy), lineWidth: 2 + 2 * energy)
                .frame(width: a * 2, height: b * 2)
            Circle()
                .fill(ring.color)
                .frame(width: dot, height: dot)
                .shadow(color: ring.color.opacity(0.9), radius: 6 + 10 * energy)
                .offset(x: cos(angle) * a, y: sin(angle) * b)
        }
        .rotationEffect(.degrees(ring.tilt))
    }
}
