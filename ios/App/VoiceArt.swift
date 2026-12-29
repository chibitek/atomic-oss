import SwiftUI

/// Canvas drawings for the non-Atom voice styles. Pure functions of the
/// frame: no state, so a frame always looks the same for the same inputs.
enum VoiceArt {
    static let deep = Color(red: 0.03, green: 0.05, blue: 0.16)
    static let blue = Color(red: 0.16, green: 0.42, blue: 0.66)
    static let sky = Color(red: 0.42, green: 0.66, blue: 1.0)

    static func draw(_ style: VoiceStyle, frame f: VoiceFrame, in ctx: inout GraphicsContext, size: CGSize) {
        let c = CGPoint(x: size.width / 2, y: size.height / 2)
        let r = min(size.width, size.height) / 2
        halo(f, &ctx, c, r)
        switch style {
        case .atom: break
        case .orb: orb(f, &ctx, c, r * 0.72)
        case .plasma: plasma(f, &ctx, c, r * 0.8)
        case .mesh: mesh(f, &ctx, c, r * 0.86)
        case .spiro: spiro(f, &ctx, c, r * 0.86)
        case .stream: stream(f, &ctx, c, r * 0.95)
        }
    }

    // MARK: Shared

    private static func circle(_ c: CGPoint, _ r: Double) -> Path {
        Path(ellipseIn: CGRect(x: c.x - r, y: c.y - r, width: r * 2, height: r * 2))
    }

    private static func halo(_ f: VoiceFrame, _ ctx: inout GraphicsContext, _ c: CGPoint, _ r: Double) {
        let reach = r * (0.8 + 0.2 * f.energy)
        ctx.fill(circle(c, reach), with: .radialGradient(
            Gradient(colors: [f.glow.opacity(0.18 + 0.3 * f.energy), .clear]),
            center: c, startRadius: r * 0.2, endRadius: reach))
    }

    /// Cheap stable pseudo-random 0..<1 for particle i.
    private static func hash(_ i: Int, _ salt: Double) -> Double {
        let x = sin(Double(i) * 12.9898 + salt * 78.233) * 43_758.5453
        return x - floor(x)
    }

    // MARK: Orb: a glossy blob that wobbles with energy

    private static func orb(_ f: VoiceFrame, _ ctx: inout GraphicsContext, _ c: CGPoint, _ radius: Double) {
        let t = f.t * (0.6 + 0.4 * f.speed)
        let wobble = 0.02 + 0.07 * f.energy
        var blob = Path()
        let steps = 140
        for i in 0...steps {
            let a = Double(i) / Double(steps) * 2 * .pi
            let k = 0.55 * sin(2 * a + t * 0.9) + 0.35 * sin(3 * a - t * 1.3) + 0.15 * sin(5 * a + t * 1.9)
            let rr = radius * (1 + wobble * k)
            let p = CGPoint(x: c.x + cos(a) * rr, y: c.y + sin(a) * rr)
            if i == 0 { blob.move(to: p) } else { blob.addLine(to: p) }
        }
        blob.closeSubpath()
        ctx.fill(blob, with: .radialGradient(Gradient(colors: [blue.opacity(0.9), deep]),
                                             center: c, startRadius: 0, endRadius: radius * 1.1))

        // Flowing light ribbons inside the glass, clipped to the blob.
        var bands = ctx
        bands.clip(to: blob)
        bands.blendMode = .plusLighter
        bands.addFilter(.blur(radius: radius * 0.11))
        bands.drawLayer { layer in
            for k in 0..<5 {
                let ang = t * 0.25 * (k.isMultiple(of: 2) ? 1 : -1) + Double(k) * 1.25
                let offset = radius * (Double(k) - 2) * 0.28
                var ribbon = Path()
                for s in 0...40 {
                    let x = -radius * 1.2 + radius * 2.4 * Double(s) / 40
                    let y = offset + radius * (0.18 + 0.2 * f.energy) * sin(x / radius * 2.6 + t * 1.4 + Double(k) * 1.7)
                    let px = c.x + x * cos(ang) - y * sin(ang)
                    let py = c.y + x * sin(ang) + y * cos(ang)
                    if s == 0 { ribbon.move(to: CGPoint(x: px, y: py)) } else { ribbon.addLine(to: CGPoint(x: px, y: py)) }
                }
                let tint = k.isMultiple(of: 2) ? f.glow : sky
                layer.stroke(ribbon, with: .color(tint.opacity(0.45 + 0.4 * f.energy)),
                             style: StrokeStyle(lineWidth: radius * (0.14 + 0.08 * f.energy), lineCap: .round))
            }
        }

        // Edge shading and a specular highlight sell the gloss.
        ctx.fill(blob, with: .radialGradient(
            Gradient(colors: [.clear, .black.opacity(0.55)]),
            center: CGPoint(x: c.x - radius * 0.15, y: c.y - radius * 0.2),
            startRadius: radius * 0.5, endRadius: radius * 1.2))
        ctx.stroke(blob, with: .color(sky.opacity(0.25 + 0.3 * f.energy)), lineWidth: 1.5)
        var spec = ctx
        spec.addFilter(.blur(radius: radius * 0.06))
        spec.fill(Path(ellipseIn: CGRect(x: c.x - radius * 0.52, y: c.y - radius * 0.66,
                                          width: radius * 0.55, height: radius * 0.22)),
                  with: .color(.white.opacity(0.45)))
    }
    // MARK: Plasma: light threads from the core to the glass

    private static func plasma(_ f: VoiceFrame, _ ctx: inout GraphicsContext, _ c: CGPoint, _ radius: Double) {
        let t = f.t * (0.5 + 0.5 * f.speed)
        let glass = circle(c, radius)
        ctx.fill(glass, with: .radialGradient(Gradient(colors: [deep.opacity(0.6), .black]),
                                              center: c, startRadius: 0, endRadius: radius))

        let count = 7 + Int(f.energy * 12)
        var threads: [(Path, CGPoint)] = []
        for i in 0..<count {
            let base = Double(i) / Double(count) * 2 * .pi + 0.25 * sin(t * 0.4 + Double(i) * 1.9)
            var p = Path()
            p.move(to: c)
            var end = c
            for s in 1...16 {
                let u = Double(s) / 16
                let jitter = 0.2 * u * (0.6 + f.energy)
                    * (sin(t * 3.1 + Double(i) * 1.7 + u * 9) + 0.5 * sin(t * 5.3 + Double(i) * 2.3 + u * 17))
                let a = base + jitter
                end = CGPoint(x: c.x + cos(a) * radius * 0.97 * u, y: c.y + sin(a) * radius * 0.97 * u)
                p.addLine(to: end)
            }
            threads.append((p, end))
        }

        var glow = ctx
        glow.blendMode = .plusLighter
        var soft = glow
        soft.addFilter(.blur(radius: 5))
        soft.drawLayer { layer in
            for (path, end) in threads {
                layer.stroke(path, with: .color(f.glow.opacity(0.75)), lineWidth: 3 + 4 * f.energy)
                layer.fill(circle(end, 5 + 8 * f.energy), with: .color(f.glow))
            }
            layer.stroke(glass, with: .color(f.glow.opacity(0.4 + 0.5 * f.energy)), lineWidth: 4 + 6 * f.energy)
        }
        for (path, _) in threads {
            glow.stroke(path, with: .color(.white.opacity(0.75)), lineWidth: 1)
        }
        let core = radius * (0.08 + 0.08 * f.energy)
        glow.fill(circle(c, core * 2.2), with: .radialGradient(
            Gradient(colors: [.white, f.glow, .clear]), center: c, startRadius: 0, endRadius: core * 2.2))
        glow.stroke(glass, with: .color(.white.opacity(0.25)), lineWidth: 1)
    }

    // MARK: Mesh: nested dotted shells that breathe

    private static func mesh(_ f: VoiceFrame, _ ctx: inout GraphicsContext, _ c: CGPoint, _ radius: Double) {
        let t = f.t * (0.5 + 0.5 * f.speed)
        let shells: [(scale: Double, count: Int, tint: Color, breath: Double, dot: Double)] = [
            (1.0, 520, sky, 0.04, 1.3),
            (0.64, 300, f.glow, 0.09, 1.6),
            (0.32, 130, .white, 0.24, 1.8),
        ]
        let golden = Double.pi * (3 - sqrt(5))
        var lit = ctx
        lit.blendMode = .plusLighter
        for (index, shell) in shells.enumerated() {
            let spin = t * 0.3 * (index.isMultiple(of: 2) ? 1 : -1) + Double(index)
            let tilt = 0.4 + 0.08 * sin(t * 0.3 + Double(index))
            let shellR = radius * shell.scale * (1 + shell.breath * f.energy)
            // Three depth buckets per shell: three fills instead of hundreds.
            var buckets = [Path(), Path(), Path()]
            for i in 0..<shell.count {
                // Fibonacci sphere: even spacing, no bunching at the poles.
                let y0 = 1 - 2 * (Double(i) + 0.5) / Double(shell.count)
                let ring = sqrt(1 - y0 * y0)
                let lon = Double(i) * golden + spin
                let wave = 1 + 0.05 * f.energy * sin(5 * y0 + 3 * lon + t * 2.2)
                let x = cos(lon) * ring * wave
                let z0 = sin(lon) * ring * wave
                let yw = y0 * wave
                let y = yw * cos(tilt) - z0 * sin(tilt)
                let z = yw * sin(tilt) + z0 * cos(tilt)
                let depth = (z + 1) / 2
                let dot = shell.dot * (0.5 + depth) * (0.85 + 0.4 * f.energy)
                let p = CGPoint(x: c.x + x * shellR, y: c.y + y * shellR)
                buckets[min(2, Int(depth * 3))].addEllipse(in: CGRect(x: p.x - dot, y: p.y - dot, width: dot * 2, height: dot * 2))
            }
            for (b, path) in buckets.enumerated() {
                lit.fill(path, with: .color(shell.tint.opacity(0.12 + 0.34 * Double(b) + 0.15 * f.energy)))
            }
        }
    }
    // MARK: Spiro: looping light trails that open up as it talks

    private static func spiro(_ f: VoiceFrame, _ ctx: inout GraphicsContext, _ c: CGPoint, _ radius: Double) {
        let t = f.t * (0.4 + 0.6 * f.speed)
        let curves: [(big: Double, small: Double, tint: Color)] = [
            (8, 3, AtomPalette.yellow), (11, 4, AtomPalette.teal), (9, 2, AtomPalette.orange), (7, 5, sky),
        ]
        var lit = ctx
        lit.blendMode = .plusLighter
        var soft = lit
        soft.addFilter(.blur(radius: 3))
        var paths: [(Path, Color)] = []
        for (i, curve) in curves.enumerated() {
            let d = curve.small * (0.45 + 0.9 * f.energy + 0.08 * sin(t * 0.7 + Double(i)))
            let reach = curve.big - curve.small + d
            let scale = radius / reach
            let spin = t * 0.18 * (i.isMultiple(of: 2) ? 1 : -1) + Double(i)
            let turns = curve.small * 2 * .pi
            let steps = Int(curve.small) * 220
            var p = Path()
            for s in 0...steps {
                let th = Double(s) / Double(steps) * turns
                let k = (curve.big - curve.small) / curve.small
                let x = (curve.big - curve.small) * cos(th) + d * cos(k * th)
                let y = (curve.big - curve.small) * sin(th) - d * sin(k * th)
                let px = x * cos(spin) - y * sin(spin)
                let py = x * sin(spin) + y * cos(spin)
                let pt = CGPoint(x: c.x + px * scale, y: c.y + py * scale)
                if s == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
            }
            paths.append((p, curve.tint))
        }
        soft.drawLayer { layer in
            for (p, tint) in paths { layer.stroke(p, with: .color(tint.opacity(0.5)), lineWidth: 3) }
        }
        for (p, tint) in paths {
            lit.stroke(p, with: .color(tint.opacity(0.55 + 0.35 * f.energy)), lineWidth: 1)
        }
        lit.fill(circle(c, radius * 0.08 * (1 + f.energy)), with: .radialGradient(
            Gradient(colors: [.white, f.glow, .clear]), center: c, startRadius: 0, endRadius: radius * 0.08 * (1 + f.energy)))
    }

    // MARK: Stream: ribbons of characters flowing out of a central beam

    private static let glyphs = ["0", "1", "A", "T", "O", "M", "+", "*", "/", "<", ">", "#", "=", ":", "x", "{", "}"]

    private static func stream(_ f: VoiceFrame, _ ctx: inout GraphicsContext, _ c: CGPoint, _ radius: Double) {
        let t = f.t
        let beamH = radius * (1.1 + 0.7 * f.energy)
        var lit = ctx
        lit.blendMode = .plusLighter
        var soft = lit
        soft.addFilter(.blur(radius: 8))
        let beamGradient = GraphicsContext.Shading.linearGradient(
            Gradient(colors: [.clear, f.glow, .white, f.glow, .clear]),
            startPoint: CGPoint(x: c.x, y: c.y - beamH / 2), endPoint: CGPoint(x: c.x, y: c.y + beamH / 2))
        soft.fill(Path(CGRect(x: c.x - 6, y: c.y - beamH / 2, width: 12, height: beamH)), with: beamGradient)
        lit.fill(Path(CGRect(x: c.x - 1, y: c.y - beamH / 2, width: 2, height: beamH)), with: beamGradient)

        let fontSize = max(10, radius * 0.08)
        let resolved = glyphs.map { g in
            ctx.resolve(Text(g).font(.system(size: fontSize, weight: .bold, design: .monospaced)).foregroundColor(f.glow))
        }
        let white = glyphs.map { g in
            ctx.resolve(Text(g).font(.system(size: fontSize, weight: .bold, design: .monospaced)).foregroundColor(.white))
        }
        let lanes = 7
        let count = 210
        let speed = 0.08 * (0.5 + f.speed)
        for i in 0..<count {
            let lane = Double(i % lanes) / Double(lanes - 1) - 0.5
            let side: Double = (i / lanes).isMultiple(of: 2) ? -1 : 1
            let progress = (t * speed * (0.75 + 0.5 * hash(i, 2)) + hash(i, 3)).truncatingRemainder(dividingBy: 1)
            // Lanes fan out of the beam and close again: a lens of moving text.
            let x = side * progress * radius * (0.98 + 0.1 * f.energy)
            let swell = sin(progress * .pi) * (0.55 + 0.45 * f.energy)
            let y = lane * radius * 1.1 * swell + radius * 0.06 * sin(t * 1.5 + progress * 6 + lane * 4)
            let fade = min(1, progress * 5) * min(1, (1 - progress) * 3)
            var g = lit
            g.opacity = fade * (0.55 + 0.45 * f.energy)
            let pick = (i + Int(t * 8 * (0.5 + f.energy))) % glyphs.count
            g.draw(progress < 0.12 ? white[pick] : resolved[pick], at: CGPoint(x: c.x + x, y: c.y + y))
        }
    }
}
