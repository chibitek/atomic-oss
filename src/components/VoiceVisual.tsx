// Full-screen voice visual: the picked look from Settings > Voice. Atom keeps
// its SVG; the other looks draw on a canvas every frame. The Mac has no mic
// level here, so energy comes from the phase over time, matching iOS when
// the mic is quiet.
import { useEffect, useRef } from "react";

import { useVoiceStyle } from "@/lib/voice-style";
import { PulsingAtom, type AtomPhase } from "./PulsingAtom";
import { drawVoiceStyle } from "./voiceStyleArt";

const GLOW: Record<AtomPhase, string> = {
  listening: "#05cdc4",
  sending: "#fcb822",
  working: "#fcb822",
  speaking: "#f74b20",
};

export function voiceEnergy(phase: AtomPhase, t: number, reduceMotion: boolean): number {
  if (reduceMotion) return 0.4;
  if (phase === "listening") return 0.12 + 0.08 * Math.sin((t * 2 * Math.PI) / 3.2);
  if (phase === "speaking") {
    const a = Math.abs(Math.sin(t * 2 * Math.PI * 2.1));
    const b = Math.abs(Math.sin(t * 2 * Math.PI * 3.3 + 1.1));
    return 0.35 + 0.5 * (0.6 * a + 0.4 * b);
  }
  return 0.3 + 0.15 * Math.sin((t * 2 * Math.PI) / 1.4);
}

export function voiceSpeed(phase: AtomPhase): number {
  if (phase === "sending" || phase === "working") return 3;
  return phase === "speaking" ? 1.6 : 1;
}

export function VoiceVisual({ phase, size = 300 }: { phase: AtomPhase; size?: number }) {
  const [style] = useVoiceStyle();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  useEffect(() => {
    if (style === "atom") return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const ratio = globalThis.devicePixelRatio || 1;
    canvas.width = Math.round(size * ratio);
    canvas.height = Math.round(size * ratio);
    const reduce = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let frame = 0;
    const paint = (now: number) => {
      const t = (now / 1000) % 86_400;
      const current = phaseRef.current;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      drawVoiceStyle(style, ctx, size, {
        t: reduce ? 0 : t,
        energy: voiceEnergy(current, t, reduce),
        speed: reduce ? 0 : voiceSpeed(current),
        glow: GLOW[current],
      });
      if (!reduce) frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [style, size, phase]);

  if (style === "atom") return <PulsingAtom phase={phase} size={size} />;
  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label={`Voice ${phase}`}
      data-testid="voice-atom"
      data-voice-style={style}
      style={{ width: size, height: size }}
    />
  );
}
