import SwiftUI
import CompanionCore

/// A subscription bot's avatar: the provider's official logo on a plain
/// plate, inside a Chibitek orbit ring in AnimatedChibiMark's colours. The
/// phone's half of src/components/ProviderLogoAvatar.tsx.
///
/// The vendors forbid animating or altering their marks, so the logo never
/// moves: only the ring does. Idle, one particle drifts round; thinking,
/// three race round; speaking, the ring breathes. Reduce Motion (or a resting
/// avatar) stills the ring and keeps the activity as its weight.
struct ProviderLogoAvatarView: View {
    let provider: String
    let size: CGFloat
    var state: MausState = .idle
    var animated = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// AnimatedChibiMark's yellow, teal and orange, with its phases.
    private static let particles: [(color: Color, phase: Double)] = [
        (Color(red: 0.988, green: 0.722, blue: 0.133), 0.0),
        (Color(red: 0.020, green: 0.804, blue: 0.769), 0.33),
        (Color(red: 0.969, green: 0.294, blue: 0.125), 0.66),
    ]

    private var activity: ProviderAvatarActivity { providerAvatarActivity(state.rawValue) }
    /// Matches the desktop's PROVIDER_RING_MIN_SIZE.
    private var hasRing: Bool { size >= 24 }
    private var moving: Bool { hasRing && animated && !reduceMotion }
    private var plate: CGFloat { hasRing ? (size * 0.74).rounded() : size }

    var body: some View {
        ZStack {
            if hasRing {
                if moving {
                    TimelineView(.animation) { timeline in
                        ring(time: timeline.date.timeIntervalSinceReferenceDate)
                    }
                } else {
                    ring(time: nil)
                }
            }
            Circle()
                .fill(Color(.secondarySystemBackground))
                .overlay(Circle().strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5))
                .frame(width: plate, height: plate)
            logo.frame(width: plate * 0.6, height: plate * 0.6)
        }
        .frame(width: size, height: size)
    }

    @ViewBuilder private var logo: some View {
        switch subscriptionProviderLogo(provider) {
        case let .official(asset):
            // The vendor's file as shipped; the asset catalog's dark
            // appearance supplies the vendor's own dark version.
            Image(asset).resizable().scaledToFit()
        case let .monogram(letter):
            Text(letter)
                .font(.system(size: plate * 0.42, weight: .semibold))
                .foregroundStyle(.secondary)
        }
    }

    private func ring(time: Double?) -> some View {
        let radius = size * 0.46
        let period = activity.period
        let shown = activity == .thinking ? Self.particles : Array(Self.particles.prefix(1))
        let breathe: Double = {
            guard let time, activity == .speaking else { return 0.5 }
            return 0.5 + 0.5 * sin(time / period * 2 * .pi)
        }()
        return ZStack {
            Circle()
                .stroke(
                    Color.accentColor.opacity(activity == .idle ? 0.22 : (activity == .speaking ? 0.35 + 0.5 * breathe : 0.5)),
                    lineWidth: activity == .idle ? 1.25 : (activity == .speaking ? 1.5 + 1.5 * breathe : 2))
                .frame(width: radius * 2, height: radius * 2)
            ForEach(shown.indices, id: \.self) { i in
                let particle = shown[i]
                let progress: Double = {
                    guard let time else { return Double(i) / 3 }
                    return (time / period + particle.phase).truncatingRemainder(dividingBy: 1)
                }()
                let angle = progress * 2 * .pi
                Circle()
                    .fill(particle.color)
                    .frame(width: size * (activity == .thinking ? 0.084 : 0.072), height: size * (activity == .thinking ? 0.084 : 0.072))
                    .shadow(color: particle.color.opacity(0.8), radius: 3)
                    .offset(x: cos(angle) * radius, y: sin(angle) * radius)
            }
        }
        .accessibilityHidden(true)
    }
}

#Preview {
    VStack(spacing: 20) {
        ForEach(["claude", "chatgpt", "gemini", "grok", "kimi", "qwen", "cursor"], id: \.self) { provider in
            HStack(spacing: 20) {
                ProviderLogoAvatarView(provider: provider, size: 56, state: .idle, animated: true)
                ProviderLogoAvatarView(provider: provider, size: 56, state: .thinking, animated: true)
                ProviderLogoAvatarView(provider: provider, size: 56, state: .sending, animated: true)
            }
        }
    }
}
