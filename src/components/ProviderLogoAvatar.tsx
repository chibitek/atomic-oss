// A subscription bot's avatar: its provider's official logo on a plain plate,
// with a Chibitek orbit ring around it (AnimatedChibiMark's colours). Every
// vendor forbids animating or altering its mark, so the mark never moves:
// only the ring does.
//
//   idle      one particle drifts slowly round the ring
//   thinking  three particles race round it (thinking, working, searching…)
//   speaking  the ring breathes (writing, sending, dictating)
//
// The motion is CSS only (styles.css, .provider-ring-*). Reduced motion,
// the system's or Atomic's own (data-reduced-motion), stills the ring: the
// activity still shows as the ring's weight, never as movement.
import type { CSSProperties } from "react";
import type { MausState } from "@/lib/mascot";
import { CHIBI_MARK_RINGS, usePrefersReducedMotion } from "./AnimatedChibiMark";
import { ProviderLogo, providerLogo } from "./ProviderLogos";

export type ProviderAvatarActivity = "idle" | "thinking" | "speaking";

const THINKING: ReadonlySet<MausState> = new Set<MausState>([
  "thinking", "working", "searching", "loading", "orbit", "radar", "progress", "humming", "receiving", "uploading",
]);
const SPEAKING: ReadonlySet<MausState> = new Set<MausState>(["writing", "sending", "dictating"]);

/** What the ring shows for a mascot state. Anything else is idle. */
export function providerAvatarActivity(state: MausState | undefined): ProviderAvatarActivity {
  if (!state) return "idle";
  if (THINKING.has(state)) return "thinking";
  if (SPEAKING.has(state)) return "speaking";
  return "idle";
}

/** Atomic's own reduced-motion switch (lib/onboarding.ts reads the same). */
function appReducedMotion(): boolean {
  return globalThis.document?.documentElement?.dataset?.reducedMotion === "true";
}

/** Below this the ring would crowd the logo out; the plate fills the tile. */
export const PROVIDER_RING_MIN_SIZE = 24;

/** Ring periods in seconds, per activity. */
export const PROVIDER_RING_PERIODS = { idle: 7, thinking: 1.8, speaking: 1.2 } as const;

export function ProviderLogoAvatar({
  provider,
  size,
  label,
  state,
  animated = true,
}: {
  provider: string;
  size: number;
  label: string;
  state?: MausState;
  animated?: boolean;
}) {
  const reduced = usePrefersReducedMotion() || appReducedMotion();
  const activity = providerAvatarActivity(state);
  const ring = size >= PROVIDER_RING_MIN_SIZE;
  const moving = ring && animated && !reduced;
  const entry = providerLogo(provider);
  const plate = ring ? Math.round(size * 0.74) : size;
  const mark = Math.round(plate * (entry.kind === "official" ? 0.6 : 0.62));
  const particles = activity === "thinking" ? CHIBI_MARK_RINGS : CHIBI_MARK_RINGS.slice(0, 1);
  const period = PROVIDER_RING_PERIODS[activity];

  return (
    <span
      role="img"
      aria-label={label}
      data-subscription-avatar={provider}
      data-provider-logo-kind={entry.kind}
      data-activity={activity}
      data-motion={moving ? "animated" : "static"}
      className="provider-avatar relative flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      {ring && (
        <svg
          className="provider-ring pointer-events-none absolute inset-0 overflow-visible"
          width={size}
          height={size}
          viewBox="-50 -50 100 100"
          aria-hidden="true"
          focusable="false"
        >
          <circle
            className={moving && activity === "speaking" ? "provider-ring-track provider-ring-breathe" : "provider-ring-track"}
            r={46}
            fill="none"
            stroke="var(--color-accent)"
            strokeOpacity={activity === "idle" ? 0.22 : 0.5}
            strokeWidth={activity === "idle" ? 1.25 : 2}
            vectorEffect="non-scaling-stroke"
            style={moving && activity === "speaking" ? ({ animationDuration: `${period}s` } as CSSProperties) : undefined}
          />
          {particles.map((particle, i) => (
            // each particle starts at its own angle; the inner group spins,
            // so a stilled ring (reduced motion) still spreads them out
            <g key={particle.rotation} transform={`rotate(${CHIBI_MARK_RINGS[0].rotation + i * 120})`}>
              <g
                className={moving ? "provider-ring-spin" : undefined}
                style={moving ? ({ animationDuration: `${period}s` } as CSSProperties) : undefined}
              >
                <circle
                  cx={46}
                  cy={0}
                  r={activity === "thinking" ? 4.2 : 3.6}
                  fill={particle.color}
                  style={{ filter: `drop-shadow(0 0 3px color-mix(in srgb, ${particle.color} 80%, transparent))` }}
                />
              </g>
            </g>
          ))}
        </svg>
      )}
      <span
        className="relative flex items-center justify-center rounded-full border border-hairline/60 bg-raised"
        style={{ width: plate, height: plate }}
      >
        <ProviderLogo provider={provider} size={mark} />
      </span>
    </span>
  );
}
