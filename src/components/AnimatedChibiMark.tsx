// Chibi's mark with a particle riding each orbit ring: the desktop port of
// ios/App/AnimatedChibiMark.swift. Same art, ring angles, colors, periods,
// phases and linear motion. The motion is pure CSS (styles.css,
// .chibi-mark-*), so nothing commits through React while it plays.
//
// Each particle follows (a cos t, b sin t) like the Swift code: a group spins
// at a constant rate inside a vertical squash of b/a, and the particle
// counter-spins and un-squashes so it stays a round dot.
//
// Reduced motion shows the mark alone, with no rings or particles.
import { useState, useSyncExternalStore, type CSSProperties } from "react";
import { CHIEF_OF_STAFF_AVATAR_URL } from "../../shared/chief-of-staff";
import { cn } from "@/lib/cn";

/** The three rings from AnimatedChibiMark.swift, in the colors already
 * painted on the artwork's fixed dots (yellow, teal, orange). */
export const CHIBI_MARK_RINGS = [
  { rotation: -18, color: "rgb(252 184 34)", period: 4.6, phase: 0 },
  { rotation: 46, color: "rgb(5 205 196)", period: 5.4, phase: 0.33 },
  { rotation: 108, color: "rgb(247 75 32)", period: 5.0, phase: 0.66 },
] as const;

// Geometry in a 100-unit box centred on the origin, as fractions of `size`
// in the Swift view: semi-axes 0.5 and 0.19, particle 0.055, art 0.6.
const A = 50;
const B = 19;
const PARTICLE_R = 2.75;
const ART = 60;

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function reducedMotionNow(): boolean {
  try {
    return globalThis.window?.matchMedia?.(REDUCED_MOTION).matches ?? false;
  } catch {
    return false;
  }
}

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = globalThis.window?.matchMedia?.(REDUCED_MOTION);
  if (!query) return () => {};
  query.addEventListener?.("change", onChange);
  return () => query.removeEventListener?.("change", onChange);
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, reducedMotionNow, reducedMotionNow);
}

/** Negative delays that put each particle where the Swift view's wall-clock
 * timeline would: progress = time / period + phase. */
function wallClockDelays(now: number): number[] {
  return CHIBI_MARK_RINGS.map(({ period, phase }) => {
    const progress = (now / 1000 / period + phase) % 1;
    return -progress * period;
  });
}

export function AnimatedChibiMark({ size = 100, className }: { size?: number; className?: string }) {
  const reduced = usePrefersReducedMotion();
  const [delays] = useState(() => wallClockDelays(Date.now()));
  // iOS draws 2.5pt strokes and a 6pt glow at any size; below 100pt (its
  // in-app size) they shrink with the mark so a small one is not all ring.
  // The stroke does not scale with the viewBox; the glow is in its units.
  const strokePx = 2.5 * Math.min(1, size / 100);
  const glowUnits = 6 * Math.min(1, 100 / size);
  return (
    <svg
      className={cn("chibi-mark shrink-0 overflow-visible", className)}
      width={size}
      height={size}
      viewBox="-50 -50 100 100"
      aria-hidden="true"
      focusable="false"
      data-chibi-mark={reduced ? "static" : "animated"}
    >
      {!reduced &&
        CHIBI_MARK_RINGS.map((ring, i) => (
          <g key={ring.rotation} className="chibi-mark-orbit" transform={`rotate(${ring.rotation})`}>
            <ellipse
              rx={A}
              ry={B}
              fill="none"
              stroke={ring.color}
              strokeOpacity={0.3}
              strokeWidth={strokePx}
              vectorEffect="non-scaling-stroke"
            />
            <g transform={`scale(1 ${B / A})`}>
              <g
                className="chibi-mark-spin"
                style={{ animationDuration: `${ring.period}s`, animationDelay: `${delays[i]}s` } as CSSProperties}
              >
                <g transform={`translate(${A} 0)`}>
                  <g
                    className="chibi-mark-counter"
                    style={{ animationDuration: `${ring.period}s`, animationDelay: `${delays[i]}s` } as CSSProperties}
                  >
                    <g transform={`scale(1 ${A / B})`}>
                      <circle
                        r={PARTICLE_R}
                        fill={ring.color}
                        style={{ filter: `drop-shadow(0 0 ${glowUnits}px color-mix(in srgb, ${ring.color} 85%, transparent))` }}
                      />
                    </g>
                  </g>
                </g>
              </g>
            </g>
          </g>
        ))}
      <image href={CHIEF_OF_STAFF_AVATAR_URL} x={-ART / 2} y={-ART / 2} width={ART} height={ART} preserveAspectRatio="xMidYMid meet" />
    </svg>
  );
}
