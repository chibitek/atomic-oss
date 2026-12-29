// The Atomic atom, alive, for voice calls: three orbits, three electrons and
// a glowing nucleus. The nucleus color and rhythm say what the call is doing:
// teal breathing while it listens, yellow with racing electrons while it
// thinks or works, orange throbbing while it talks back.

export type AtomPhase = "listening" | "sending" | "working" | "speaking";

const YELLOW = "#fcb822";
const TEAL = "#05cdc4";
const ORANGE = "#f74b20";
const ORBIT = "#296ba8";

const LOOK: Record<AtomPhase, { glow: string; pulse: string; scale: number; spin: number }> = {
  listening: { glow: TEAL, pulse: "3.2s", scale: 1.25, spin: 1 },
  sending: { glow: YELLOW, pulse: "1.4s", scale: 1.3, spin: 3 },
  working: { glow: YELLOW, pulse: "1.4s", scale: 1.3, spin: 3 },
  speaking: { glow: ORANGE, pulse: "0.45s", scale: 1.55, spin: 1.6 },
};

const RINGS = [
  { tilt: 0, color: YELLOW, period: 4.6 },
  { tilt: 60, color: TEAL, period: 5.4 },
  { tilt: 120, color: ORANGE, period: 5.0 },
];

// An ellipse centered on 100,100 as a path, so electrons can ride it.
const ORBIT_PATH = "M 8 100 A 92 34 0 1 1 192 100 A 92 34 0 1 1 8 100";

export function PulsingAtom({ phase, size = 300 }: { phase: AtomPhase; size?: number }) {
  const look = LOOK[phase];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 200 200"
      role="img"
      aria-label={`Voice ${phase}`}
      data-testid="voice-atom"
      className="overflow-visible"
    >
      <style>{`
        @keyframes atom-pulse { 0%,100% { transform: scale(1); opacity: .75 } 50% { transform: scale(var(--atom-scale)); opacity: 1 } }
        .atom-pulse { transform-box: fill-box; transform-origin: center; animation: atom-pulse var(--atom-pulse) ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .atom-pulse { animation: none } }
      `}</style>
      <defs>
        <radialGradient id="atom-halo">
          <stop offset="0%" stopColor={look.glow} stopOpacity="0.55" />
          <stop offset="100%" stopColor={look.glow} stopOpacity="0" />
        </radialGradient>
        <radialGradient id="atom-core">
          <stop offset="0%" stopColor="#ffffff" />
          <stop offset="55%" stopColor={look.glow} />
          <stop offset="100%" stopColor={look.glow} stopOpacity="0.6" />
        </radialGradient>
        <filter id="atom-glow" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="3" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <g style={{ ["--atom-pulse" as string]: look.pulse, ["--atom-scale" as string]: look.scale }}>
        <circle className="atom-pulse" cx="100" cy="100" r="80" fill="url(#atom-halo)" />
        {RINGS.map((ring) => (
          <g key={ring.tilt} transform={`rotate(${ring.tilt} 100 100)`}>
            <path d={ORBIT_PATH} fill="none" stroke={ORBIT} strokeOpacity="0.8" strokeWidth="2.5" />
            <circle r="7" fill={ring.color} filter="url(#atom-glow)">
              <animateMotion dur={`${ring.period / look.spin}s`} repeatCount="indefinite" path={ORBIT_PATH} />
            </circle>
          </g>
        ))}
        <circle className="atom-pulse" cx="100" cy="100" r="15" fill="url(#atom-core)" filter="url(#atom-glow)" />
      </g>
    </svg>
  );
}
