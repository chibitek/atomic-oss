import SwiftUI

/// Atom-style animation of Chibi's own mark: a particle riding each orbit
/// ring around the static ChibiOrchestrator image, in the same three colors
/// already painted onto that artwork's fixed dots (yellow/teal/orange).
struct AnimatedChibiMark: View {
    var size: CGFloat = 240

    private struct Ring {
        var rotation: Angle
        var color: Color
        var period: Double
        var phase: Double
    }

    private let rings: [Ring] = [
        Ring(rotation: .degrees(-18), color: Color(red: 0.988, green: 0.722, blue: 0.133), period: 4.6, phase: 0.0),
        Ring(rotation: .degrees(46), color: Color(red: 0.020, green: 0.804, blue: 0.769), period: 5.4, phase: 0.33),
        Ring(rotation: .degrees(108), color: Color(red: 0.969, green: 0.294, blue: 0.125), period: 5.0, phase: 0.66),
    ]

    /// Reduce Motion shows the mark alone, with no rings or particles,
    /// like the desktop mark.
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if reduceMotion {
            art.frame(width: size, height: size)
        } else {
            TimelineView(.animation) { timeline in
                let t = timeline.date.timeIntervalSinceReferenceDate
                ZStack {
                    ForEach(rings.indices, id: \.self) { i in
                        orbit(rings[i], time: t)
                    }
                    art
                }
                .frame(width: size, height: size)
            }
        }
    }

    private var art: some View {
        Image("ChibiOrchestrator")
            .resizable()
            .scaledToFit()
            .frame(width: size * 0.6, height: size * 0.6)
    }

    private func orbit(_ ring: Ring, time: Double) -> some View {
        let a = size * 0.5
        let b = size * 0.19
        let progress = (time / ring.period + ring.phase).truncatingRemainder(dividingBy: 1)
        let angle = progress * 2 * .pi
        return ZStack {
            Ellipse()
                .stroke(ring.color.opacity(0.3), lineWidth: 2.5)
                .frame(width: a * 2, height: b * 2)
            Circle()
                .fill(ring.color)
                .frame(width: size * 0.055, height: size * 0.055)
                .shadow(color: ring.color.opacity(0.85), radius: 6)
                .offset(x: cos(angle) * a, y: sin(angle) * b)
        }
        .rotationEffect(ring.rotation)
    }
}

#Preview {
    ZStack {
        Color.black.ignoresSafeArea()
        AnimatedChibiMark(size: 260)
    }
}
