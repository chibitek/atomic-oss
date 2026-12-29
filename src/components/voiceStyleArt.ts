// Canvas drawings for the non-Atom voice-mode looks. Pure functions of one
// frame (time, energy, speed, phase color), mirroring ios/App/VoiceArt.swift
// so both apps look alike. Glow uses shadowBlur and "lighter" compositing
// rather than ctx.filter, which WebKit does not support everywhere.
import type { VoiceStyle } from "@/lib/voice-style";

export type VoiceFrame = { t: number; energy: number; speed: number; glow: string };

const DEEP = "#080d29";
const BLUE = "#296ba8";
const SKY = "#6ba8ff";
const YELLOW = "#fcb822";
const TEAL = "#05cdc4";
const ORANGE = "#f74b20";
const TAU = Math.PI * 2;

type Ctx = CanvasRenderingContext2D;

export function drawVoiceStyle(style: VoiceStyle, ctx: Ctx, size: number, f: VoiceFrame): void {
  const c = size / 2;
  const r = size / 2;
  ctx.save();
  ctx.clearRect(0, 0, size, size);
  halo(ctx, c, r, f);
  if (style === "orb") orb(ctx, c, r * 0.72, f);
  else if (style === "plasma") plasma(ctx, c, r * 0.8, f);
  else if (style === "mesh") mesh(ctx, c, r * 0.86, f);
  else if (style === "spiro") spiro(ctx, c, r * 0.86, f);
  else if (style === "stream") stream(ctx, c, r * 0.95, f);
  ctx.restore();
}

/** "#rrggbb" plus alpha as an rgba() string. */
function rgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function hash(i: number, salt: number): number {
  const x = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function halo(ctx: Ctx, c: number, r: number, f: VoiceFrame): void {
  const reach = r * (0.8 + 0.2 * f.energy);
  const g = ctx.createRadialGradient(c, c, r * 0.2, c, c, reach);
  g.addColorStop(0, rgba(f.glow, 0.18 + 0.3 * f.energy));
  g.addColorStop(1, rgba(f.glow, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(c, c, reach, 0, TAU);
  ctx.fill();
}

function orb(ctx: Ctx, c: number, radius: number, f: VoiceFrame): void {
  const t = f.t * (0.6 + 0.4 * f.speed);
  const wobble = 0.02 + 0.07 * f.energy;
  const blob = new Path2D();
  for (let i = 0; i <= 140; i++) {
    const a = (i / 140) * TAU;
    const k = 0.55 * Math.sin(2 * a + t * 0.9) + 0.35 * Math.sin(3 * a - t * 1.3) + 0.15 * Math.sin(5 * a + t * 1.9);
    const rr = radius * (1 + wobble * k);
    if (i === 0) blob.moveTo(c + Math.cos(a) * rr, c + Math.sin(a) * rr);
    else blob.lineTo(c + Math.cos(a) * rr, c + Math.sin(a) * rr);
  }
  blob.closePath();
  const body = ctx.createRadialGradient(c, c, 0, c, c, radius * 1.1);
  body.addColorStop(0, rgba(BLUE, 0.9));
  body.addColorStop(1, DEEP);
  ctx.fillStyle = body;
  ctx.fill(blob);

  // Flowing light ribbons inside the glass. Soft edges come from a wide
  // shadow cast by a stroke drawn off-canvas, so only the blur shows.
  ctx.save();
  ctx.clip(blob);
  ctx.globalCompositeOperation = "lighter";
  ctx.lineCap = "round";
  const shift = radius * 8;
  const pixel = ctx.getTransform().a || 1;
  for (let k = 0; k < 5; k++) {
    const ang = t * 0.25 * (k % 2 === 0 ? 1 : -1) + k * 1.25;
    const offset = radius * (k - 2) * 0.28;
    const tint = k % 2 === 0 ? f.glow : SKY;
    ctx.beginPath();
    for (let s = 0; s <= 40; s++) {
      const x = -radius * 1.2 + (radius * 2.4 * s) / 40;
      const y = offset + radius * (0.18 + 0.2 * f.energy) * Math.sin((x / radius) * 2.6 + t * 1.4 + k * 1.7);
      const px = c + x * Math.cos(ang) - y * Math.sin(ang) - shift;
      const py = c + x * Math.sin(ang) + y * Math.cos(ang);
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    // Shadow offset and blur ignore the canvas transform, so scale them by hand.
    ctx.shadowOffsetX = shift * pixel;
    ctx.shadowBlur = radius * 0.22 * pixel;
    ctx.shadowColor = rgba(tint, 0.45 + 0.4 * f.energy);
    ctx.strokeStyle = "#000";
    ctx.lineWidth = radius * (0.14 + 0.08 * f.energy);
    ctx.stroke();
  }
  ctx.restore();

  // Edge shading, a thin rim and a specular highlight sell the gloss.
  const shade = ctx.createRadialGradient(c - radius * 0.15, c - radius * 0.2, radius * 0.5, c, c, radius * 1.2);
  shade.addColorStop(0, "rgba(0,0,0,0)");
  shade.addColorStop(1, "rgba(0,0,0,0.55)");
  ctx.fillStyle = shade;
  ctx.fill(blob);
  ctx.strokeStyle = rgba(SKY, 0.25 + 0.3 * f.energy);
  ctx.lineWidth = 1.5;
  ctx.stroke(blob);
  const spec = ctx.createRadialGradient(c - radius * 0.25, c - radius * 0.55, 0, c - radius * 0.25, c - radius * 0.55, radius * 0.3);
  spec.addColorStop(0, "rgba(255,255,255,0.45)");
  spec.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = spec;
  ctx.beginPath();
  ctx.ellipse(c - radius * 0.25, c - radius * 0.55, radius * 0.3, radius * 0.13, 0, 0, TAU);
  ctx.fill();
}

function plasma(ctx: Ctx, c: number, radius: number, f: VoiceFrame): void {
  const t = f.t * (0.5 + 0.5 * f.speed);
  const glass = ctx.createRadialGradient(c, c, 0, c, c, radius);
  glass.addColorStop(0, rgba(DEEP, 0.6));
  glass.addColorStop(1, "#000");
  ctx.fillStyle = glass;
  ctx.beginPath();
  ctx.arc(c, c, radius, 0, TAU);
  ctx.fill();

  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const count = 7 + Math.floor(f.energy * 12);
  const threads: { pts: [number, number][]; end: [number, number] }[] = [];
  for (let i = 0; i < count; i++) {
    const base = (i / count) * TAU + 0.25 * Math.sin(t * 0.4 + i * 1.9);
    const pts: [number, number][] = [[c, c]];
    for (let s = 1; s <= 16; s++) {
      const u = s / 16;
      const jitter =
        0.2 * u * (0.6 + f.energy) * (Math.sin(t * 3.1 + i * 1.7 + u * 9) + 0.5 * Math.sin(t * 5.3 + i * 2.3 + u * 17));
      const a = base + jitter;
      pts.push([c + Math.cos(a) * radius * 0.97 * u, c + Math.sin(a) * radius * 0.97 * u]);
    }
    threads.push({ pts, end: pts[pts.length - 1] });
  }
  const line = (pts: [number, number][]) => {
    ctx.beginPath();
    pts.forEach(([x, y], n) => (n === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  };
  ctx.shadowColor = f.glow;
  ctx.shadowBlur = 10 + 10 * f.energy;
  ctx.strokeStyle = rgba(f.glow, 0.75);
  ctx.lineWidth = 2 + 2 * f.energy;
  for (const th of threads) line(th.pts);
  ctx.fillStyle = f.glow;
  for (const th of threads) {
    ctx.beginPath();
    ctx.arc(th.end[0], th.end[1], 3 + 4 * f.energy, 0, TAU);
    ctx.fill();
  }
  ctx.strokeStyle = rgba(f.glow, 0.4 + 0.5 * f.energy);
  ctx.lineWidth = 2 + 3 * f.energy;
  ctx.beginPath();
  ctx.arc(c, c, radius, 0, TAU);
  ctx.stroke();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "rgba(255,255,255,0.75)";
  ctx.lineWidth = 1;
  for (const th of threads) line(th.pts);
  const core = radius * (0.08 + 0.08 * f.energy) * 2.2;
  const cg = ctx.createRadialGradient(c, c, 0, c, c, core);
  cg.addColorStop(0, "#fff");
  cg.addColorStop(0.5, f.glow);
  cg.addColorStop(1, rgba(f.glow, 0));
  ctx.fillStyle = cg;
  ctx.beginPath();
  ctx.arc(c, c, core, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function mesh(ctx: Ctx, c: number, radius: number, f: VoiceFrame): void {
  const t = f.t * (0.5 + 0.5 * f.speed);
  const shells = [
    { scale: 1, count: 520, tint: SKY, breath: 0.04, dot: 1.3 },
    { scale: 0.64, count: 300, tint: f.glow, breath: 0.09, dot: 1.6 },
    { scale: 0.32, count: 130, tint: "#ffffff", breath: 0.24, dot: 1.8 },
  ];
  const golden = Math.PI * (3 - Math.sqrt(5));
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  shells.forEach((shell, index) => {
    const spin = t * 0.3 * (index % 2 === 0 ? 1 : -1) + index;
    const tilt = 0.4 + 0.08 * Math.sin(t * 0.3 + index);
    const shellR = radius * shell.scale * (1 + shell.breath * f.energy);
    // Three depth buckets per shell: three fills instead of hundreds.
    const buckets = [new Path2D(), new Path2D(), new Path2D()];
    for (let i = 0; i < shell.count; i++) {
      // Fibonacci sphere: even spacing, no bunching at the poles.
      const y0 = 1 - (2 * (i + 0.5)) / shell.count;
      const ring = Math.sqrt(1 - y0 * y0);
      const lon = i * golden + spin;
      const wave = 1 + 0.05 * f.energy * Math.sin(5 * y0 + 3 * lon + t * 2.2);
      const x = Math.cos(lon) * ring * wave;
      const z0 = Math.sin(lon) * ring * wave;
      const yw = y0 * wave;
      const y = yw * Math.cos(tilt) - z0 * Math.sin(tilt);
      const z = yw * Math.sin(tilt) + z0 * Math.cos(tilt);
      const depth = (z + 1) / 2;
      const dot = shell.dot * (0.5 + depth) * (0.85 + 0.4 * f.energy);
      const px = c + x * shellR;
      const py = c + y * shellR;
      const bucket = buckets[Math.max(0, Math.min(2, Math.floor(depth * 3)))];
      bucket.moveTo(px + dot, py);
      bucket.arc(px, py, dot, 0, TAU);
    }
    buckets.forEach((path, b) => {
      ctx.fillStyle = rgba(shell.tint, 0.12 + 0.34 * b + 0.15 * f.energy);
      ctx.fill(path);
    });
  });
  ctx.restore();
}

function spiro(ctx: Ctx, c: number, radius: number, f: VoiceFrame): void {
  const t = f.t * (0.4 + 0.6 * f.speed);
  const curves = [
    { big: 8, small: 3, tint: YELLOW },
    { big: 11, small: 4, tint: TEAL },
    { big: 9, small: 2, tint: ORANGE },
    { big: 7, small: 5, tint: SKY },
  ];
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  curves.forEach((curve, i) => {
    const d = curve.small * (0.45 + 0.9 * f.energy + 0.08 * Math.sin(t * 0.7 + i));
    const scale = radius / (curve.big - curve.small + d);
    const spin = t * 0.18 * (i % 2 === 0 ? 1 : -1) + i;
    const k = (curve.big - curve.small) / curve.small;
    const steps = curve.small * 220;
    ctx.beginPath();
    for (let s = 0; s <= steps; s++) {
      const th = (s / steps) * curve.small * TAU;
      const x = (curve.big - curve.small) * Math.cos(th) + d * Math.cos(k * th);
      const y = (curve.big - curve.small) * Math.sin(th) - d * Math.sin(k * th);
      const px = c + (x * Math.cos(spin) - y * Math.sin(spin)) * scale;
      const py = c + (x * Math.sin(spin) + y * Math.cos(spin)) * scale;
      if (s === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.shadowColor = curve.tint;
    ctx.shadowBlur = 6;
    ctx.strokeStyle = rgba(curve.tint, 0.55 + 0.35 * f.energy);
    ctx.lineWidth = 1.1;
    ctx.stroke();
  });
  ctx.shadowBlur = 0;
  const core = radius * 0.08 * (1 + f.energy);
  const cg = ctx.createRadialGradient(c, c, 0, c, c, core);
  cg.addColorStop(0, "#fff");
  cg.addColorStop(0.5, f.glow);
  cg.addColorStop(1, rgba(f.glow, 0));
  ctx.fillStyle = cg;
  ctx.beginPath();
  ctx.arc(c, c, core, 0, TAU);
  ctx.fill();
  ctx.restore();
}

const GLYPHS = ["0", "1", "A", "T", "O", "M", "+", "*", "/", "<", ">", "#", "=", ":", "x", "{", "}"];

function stream(ctx: Ctx, c: number, radius: number, f: VoiceFrame): void {
  const t = f.t;
  const beamH = radius * (1.1 + 0.7 * f.energy);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const beam = ctx.createLinearGradient(c, c - beamH / 2, c, c + beamH / 2);
  beam.addColorStop(0, rgba(f.glow, 0));
  beam.addColorStop(0.3, f.glow);
  beam.addColorStop(0.5, "#fff");
  beam.addColorStop(0.7, f.glow);
  beam.addColorStop(1, rgba(f.glow, 0));
  ctx.fillStyle = beam;
  ctx.shadowColor = f.glow;
  ctx.shadowBlur = 16;
  ctx.fillRect(c - 1.5, c - beamH / 2, 3, beamH);
  ctx.shadowBlur = 0;

  const fontSize = Math.max(10, radius * 0.08);
  ctx.font = `bold ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lanes = 7;
  const speed = 0.08 * (0.5 + f.speed);
  for (let i = 0; i < 210; i++) {
    const lane = (i % lanes) / (lanes - 1) - 0.5;
    const side = Math.floor(i / lanes) % 2 === 0 ? -1 : 1;
    const progress = (t * speed * (0.75 + 0.5 * hash(i, 2)) + hash(i, 3)) % 1;
    // Lanes fan out of the beam and close again: a lens of moving text.
    const x = side * progress * radius * (0.98 + 0.1 * f.energy);
    const swell = Math.sin(progress * Math.PI) * (0.55 + 0.45 * f.energy);
    const y = lane * radius * 1.1 * swell + radius * 0.06 * Math.sin(t * 1.5 + progress * 6 + lane * 4);
    const fade = Math.min(1, progress * 5) * Math.min(1, (1 - progress) * 3);
    ctx.globalAlpha = fade * (0.55 + 0.45 * f.energy);
    ctx.fillStyle = progress < 0.12 ? "#fff" : f.glow;
    ctx.fillText(GLYPHS[(i + Math.floor(t * 8 * (0.5 + f.energy))) % GLYPHS.length], c + x, c + y);
  }
  ctx.restore();
}
