// Chibi's pixel mark: one 16x14 grid, drawn three ways. Terminals get
// half-block characters (two pixel rows per text row) in truecolor, 256 or
// 16 colors, or a plain ASCII Chibi when color is off; the editor plugins
// get an SVG. Chibi is Chibitek's dog: brown, floppy ears, and the striped
// shirt (here in Bright Teal and white), with an amber and a burnt-orange
// dot borrowed from the orbits on Atomic's app icon.
//
// The Atomic Engine draws the same grid (hermes_cli/chibi_mark.py); change
// both together.

export const CHIBI_GRID = [
  "A...............",
  "....BBBBBBBB....",
  "..DDBBBBBBBBDD..",
  ".DDDBBBBBBBBDDD.",
  ".DDBBKBBBBKBBDD.",
  ".DDBBBBBBBBBBDD.",
  ".DD.BBCCCCBB.DD.",
  ".DD.BCCKKCCB.DD.",
  "..D..BCPPCB..D..",
  "......BBBB.....O",
  "...TTTTTTTTTT...",
  "..WWWWWWWWWWWW..",
  "..TTTTTTTTTTTT..",
  "..WWWWWWWWWWWW..",
] as const;

export type ChibiBackground = "light" | "dark";
export type ColorDepth = "truecolor" | "256" | "16" | "none";

type Pixel = "A" | "O" | "B" | "D" | "K" | "C" | "P" | "T" | "W";

/** Chibitek brand colors for the dots and shirt; Chibi's own browns. The
 * white stripe turns pale teal on a light background so it stays visible. */
export function chibiPalette(background: ChibiBackground): Record<Pixel, string> {
  return {
    A: "#F2A900", // Amber
    O: "#CF4520", // Burnt Orange
    B: "#A8642F", // fur
    D: "#6B3A1A", // ears
    K: "#1B1B1B", // eyes and nose
    C: "#F6EBD0", // muzzle
    P: "#E8707E", // tongue
    T: "#00B398", // Bright Teal stripe
    W: background === "light" ? "#CDEDE6" : "#FFFFFF",
  };
}

// 16-color fallbacks: the nearest ANSI slot that reads as the same idea.
const ANSI16: Record<Pixel, number> = { A: 33, O: 31, B: 33, D: 31, K: 30, C: 37, P: 35, T: 36, W: 37 };

/** The xterm 256-color cube index nearest to an sRGB hex color. */
export function nearest256(hex: string): number {
  const [r, g, b] = rgb(hex);
  const level = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  const cube = 16 + 36 * level(r) + 6 * level(g) + level(b);
  const steps = [0, 95, 135, 175, 215, 255];
  const cubeRgb = [steps[level(r)]!, steps[level(g)]!, steps[level(b)]!];
  const grey = Math.round(((r + g + b) / 3 - 8) / 10);
  const greyIndex = 232 + Math.max(0, Math.min(23, grey));
  const greyValue = 8 + 10 * (greyIndex - 232);
  const dist = (c: number[]) => (c[0]! - r) ** 2 + (c[1]! - g) ** 2 + (c[2]! - b) ** 2;
  return dist([greyValue, greyValue, greyValue]) < dist(cubeRgb) ? greyIndex : cube;
}

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function sgr(pixel: Pixel, layer: "fg" | "bg", depth: Exclude<ColorDepth, "none">, background: ChibiBackground): string {
  const hex = chibiPalette(background)[pixel];
  if (depth === "truecolor") {
    const [r, g, b] = rgb(hex);
    return `${layer === "fg" ? 38 : 48};2;${r};${g};${b}`;
  }
  if (depth === "256") return `${layer === "fg" ? 38 : 48};5;${nearest256(hex)}`;
  const code = ANSI16[pixel];
  return String(layer === "fg" ? code : code + 10);
}

/** A plain-text Chibi for terminals with color turned off. */
export const CHIBI_ASCII = [
  "  .-.______.-.  ",
  " (  | o  o |  ) ",
  "  \\ |  __  | /  ",
  "   \\|  \\/  |/   ",
  "    '-.__.-'    ",
  "   [========]   ",
  "   [--------]   ",
] as const;

/** The mark as terminal lines. Each line is exactly 16 columns wide. */
export function chibiAnsiLines(depth: ColorDepth, background: ChibiBackground = "dark"): string[] {
  if (depth === "none") return [...CHIBI_ASCII];
  const lines: string[] = [];
  for (let y = 0; y < CHIBI_GRID.length; y += 2) {
    let line = "";
    const top = CHIBI_GRID[y]!;
    const bottom = CHIBI_GRID[y + 1] ?? "";
    for (let x = 0; x < top.length; x += 1) {
      const t = top[x] === "." ? null : (top[x] as Pixel);
      const b = !bottom[x] || bottom[x] === "." ? null : (bottom[x] as Pixel);
      if (!t && !b) line += " ";
      else if (t && b) line += `\x1b[${sgr(t, "fg", depth, background)};${sgr(b, "bg", depth, background)}m▀\x1b[0m`;
      else if (t) line += `\x1b[${sgr(t, "fg", depth, background)}m▀\x1b[0m`;
      else line += `\x1b[${sgr(b!, "fg", depth, background)}m▄\x1b[0m`;
    }
    lines.push(line);
  }
  return lines;
}

/** The mark as a self-contained SVG, `scale` pixels per grid cell. */
export function chibiSvg(options: { scale?: number; background?: ChibiBackground; title?: string } = {}): string {
  const scale = options.scale ?? 4;
  const palette = chibiPalette(options.background ?? "dark");
  const width = CHIBI_GRID[0].length;
  const height = CHIBI_GRID.length;
  const rects: string[] = [];
  CHIBI_GRID.forEach((row, y) => {
    // Merge horizontal runs of one color so the SVG stays small.
    let x = 0;
    while (x < row.length) {
      const cell = row[x]!;
      let end = x + 1;
      while (end < row.length && row[end] === cell) end += 1;
      if (cell !== ".") rects.push(`<rect x="${x}" y="${y}" width="${end - x}" height="1" fill="${palette[cell as Pixel]}"/>`);
      x = end;
    }
  });
  const title = options.title ?? "Chibi";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges" role="img" aria-label="${title}"><title>${title}</title>${rects.join("")}</svg>`;
}
