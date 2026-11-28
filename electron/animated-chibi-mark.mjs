// Chibi's animated mark as plain SVG markup, for the startup window that
// opens before React loads. Same art, rings, colors, periods and phases as
// src/components/AnimatedChibiMark.tsx (and ios/App/AnimatedChibiMark.swift);
// a test keeps the ring table in step with the React component.
//
// Pure CSS motion, so it costs nothing on the main process. Reduced motion
// shows the art alone, with no rings or particles.

export const CHIBI_MARK_RINGS = [
  { rotation: -18, color: "rgb(252 184 34)", period: 4.6, phase: 0 },
  { rotation: 46, color: "rgb(5 205 196)", period: 5.4, phase: 0.33 },
  { rotation: 108, color: "rgb(247 75 32)", period: 5.0, phase: 0.66 },
];

const A = 50;
const B = 19;
const PARTICLE_R = 2.75;
const ART = 60;

/** CSS for the mark; put it in the page's <style> once. */
export const ANIMATED_CHIBI_MARK_CSS = `
.chibi-mark{overflow:visible;flex:none}
@keyframes chibi-mark-spin{from{transform:rotate(0deg)}to{transform:rotate(360deg)}}
@keyframes chibi-mark-counter{from{transform:rotate(0deg)}to{transform:rotate(-360deg)}}
.chibi-mark-spin,.chibi-mark-counter{transform-box:view-box;transform-origin:0 0;animation-timing-function:linear;animation-iteration-count:infinite}
.chibi-mark-spin{animation-name:chibi-mark-spin}.chibi-mark-counter{animation-name:chibi-mark-counter}
@media(prefers-reduced-motion:reduce){.chibi-mark-orbit{display:none}}`;

/** Negative delays that put each particle where a wall-clock timeline
 * would, so the mark picks up in the same place on every device. */
export function wallClockDelays(now) {
  return CHIBI_MARK_RINGS.map(({ period, phase }) => -(((now / 1000 / period + phase) % 1) * period));
}

const n = (value) => Number(value.toFixed(4));

/** `artHref` is the Chibi artwork (a data: URI in the startup window). */
export function animatedChibiMarkSvg({ size = 110, artHref, now = Date.now() }) {
  const delays = wallClockDelays(now);
  const strokePx = n(2.5 * Math.min(1, size / 100));
  const glowUnits = n(6 * Math.min(1, 100 / size));
  const rings = CHIBI_MARK_RINGS.map((ring, i) => {
    const timing = `animation-duration:${ring.period}s;animation-delay:${n(delays[i])}s`;
    return `<g class="chibi-mark-orbit" transform="rotate(${ring.rotation})">`
      + `<ellipse rx="${A}" ry="${B}" fill="none" stroke="${ring.color}" stroke-opacity="0.3" stroke-width="${strokePx}" vector-effect="non-scaling-stroke"/>`
      + `<g transform="scale(1 ${n(B / A)})"><g class="chibi-mark-spin" style="${timing}"><g transform="translate(${A} 0)">`
      + `<g class="chibi-mark-counter" style="${timing}"><g transform="scale(1 ${n(A / B)})">`
      + `<circle r="${PARTICLE_R}" fill="${ring.color}" style="filter:drop-shadow(0 0 ${glowUnits}px color-mix(in srgb, ${ring.color} 85%, transparent))"/>`
      + `</g></g></g></g></g></g>`;
  }).join("");
  return `<svg class="chibi-mark" width="${size}" height="${size}" viewBox="-50 -50 100 100" aria-hidden="true" focusable="false">`
    + rings
    + `<image href="${artHref}" x="${-ART / 2}" y="${-ART / 2}" width="${ART}" height="${ART}" preserveAspectRatio="xMidYMid meet"/>`
    + `</svg>`;
}
