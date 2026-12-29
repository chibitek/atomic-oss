import SwiftUI

/// The look of full-screen voice mode. Every style reads the same signals
/// (phase color, energy, speed), so listening, thinking and talking stay
/// recognizable whichever one is picked. Atom is the default.
enum VoiceStyle: String, CaseIterable, Identifiable {
    case atom, orb, plasma, mesh, spiro, stream

    static let prefKey = "voice.visualStyle"
    static let fallback: VoiceStyle = .atom

    var id: String { rawValue }

    var label: LocalizedStringKey {
        switch self {
        case .atom: "Atom"
        case .orb: "Orb"
        case .plasma: "Plasma"
        case .mesh: "Mesh"
        case .spiro: "Spiro"
        case .stream: "Stream"
        }
    }

    var symbol: String {
        switch self {
        case .atom: "atom"
        case .orb: "circle.fill"
        case .plasma: "bolt.circle"
        case .mesh: "globe"
        case .spiro: "hurricane"
        case .stream: "character.textbox"
        }
    }
}

/// What every style draws from on a given frame.
struct VoiceFrame {
    let t: Double
    /// 0...1: how alive the visual looks this frame.
    let energy: Double
    /// Motion multiplier: fast while thinking, lively while talking.
    let speed: Double
    let glow: Color
}

enum VoiceEnergy {
    static func at(_ t: Double, phase: VoiceConversation.Phase, micLevel: Double, reduceMotion: Bool) -> Double {
        if reduceMotion { return 0.4 }
        switch phase {
        case .listening:
            // Your voice drives it, over a slow resting breath.
            let breath = 0.12 + 0.08 * sin(t * 2 * .pi / 3.2)
            return min(1, breath + micLevel * 0.9)
        case .sending, .waiting:
            return 0.3 + 0.15 * sin(t * 2 * .pi / 1.4)
        case .speaking:
            // A speech-like throb: two mixed rhythms so it never looks mechanical.
            let a = abs(sin(t * 2 * .pi * 2.1))
            let b = abs(sin(t * 2 * .pi * 3.3 + 1.1))
            return 0.35 + 0.5 * (0.6 * a + 0.4 * b)
        case .idle:
            return 0.15
        }
    }

    static func speed(for phase: VoiceConversation.Phase) -> Double {
        switch phase {
        case .sending, .waiting: 3.0
        case .speaking: 1.6
        default: 1.0
        }
    }
}

/// The picked style, alive. Atom keeps its own view; the rest draw on a Canvas.
struct VoiceVisual: View {
    let voice: VoiceConversation
    let style: VoiceStyle
    let reduceMotion: Bool

    var body: some View {
        if style == .atom {
            PulsingAtom(voice: voice, reduceMotion: reduceMotion)
        } else {
            TimelineView(.animation(paused: reduceMotion)) { timeline in
                let t = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 86_400)
                let frame = VoiceFrame(
                    t: t,
                    energy: VoiceEnergy.at(t, phase: voice.phase, micLevel: Double(voice.micLevel), reduceMotion: reduceMotion),
                    speed: reduceMotion ? 0 : VoiceEnergy.speed(for: voice.phase),
                    glow: AtomPalette.color(for: voice.phase)
                )
                Canvas { context, size in
                    VoiceArt.draw(style, frame: frame, in: &context, size: size)
                }
            }
            .aspectRatio(1, contentMode: .fit)
        }
    }
}

/// Picker used by the voice screen's corner menu and by Settings.
struct VoiceStylePicker: View {
    @AppStorage(VoiceStyle.prefKey) private var styleRaw = VoiceStyle.fallback.rawValue

    var body: some View {
        Picker("Voice mode look", selection: $styleRaw) {
            ForEach(VoiceStyle.allCases) { style in
                Label(style.label, systemImage: style.symbol).tag(style.rawValue)
            }
        }
        .accessibilityIdentifier("voice-style-picker")
    }
}
