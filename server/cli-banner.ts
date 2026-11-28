// The `chibi` welcome: Chibi's pixel mark beside "Atomic by Chibitek", the
// version, who this computer is signed in as, and one tip. Shown on an
// interactive start, setup and login only: never when output is piped, never
// with --quiet, and in plain text (an ASCII Chibi) when NO_COLOR is set.
import { chibiAnsiLines, type ChibiBackground, type ColorDepth } from "../shared/chibi-mark.ts";

export type TerminalBackground = ChibiBackground | "unknown";

export interface BannerInput {
  version: string;
  /** The Atomic account this computer is signed in to, when there is one. */
  account?: string | null;
  /** Terminal width in columns; undefined means "assume 80". */
  columns?: number;
  depth: ColorDepth;
  background: TerminalBackground;
  /** Picks the greeting and tip; tests pass a fixed value. */
  random?: () => number;
}

/** Chibi's hellos. Short, warm, no jargon. */
export const GREETINGS = [
  "Chibi here. Your team is ready when you are.",
  "Good to see you. Let's get something great done.",
  "Your AI team is warmed up and listening.",
  "Ready to go. What are we building today?",
  "Welcome back. Your bots kept your seat warm.",
] as const;

/** Real commands only: each one is in this CLI's USAGE. */
export const TIPS = [
  "Connect your phone any time with chibi pair.",
  "Change your AI or phone setup with chibi setup.",
  "Keep Atomic running after a restart with chibi service install.",
  "Let a teammate sign in with chibi access add their@email.com.",
  "See what is running with chibi status.",
] as const;

// Text colors that read on both light and dark backgrounds, per depth. On a
// light terminal the accent is Deep Teal; on a dark one Bright Teal.
// Text colors per background: Deep Teal and a deep gold on light, Bright Teal
// and Amber on dark, and mid-tones (4:1 or better on both cream and black)
// when the terminal does not say which it is.
const TEXT_COLORS = {
  light: { accent: [[0, 79, 113], 24], gold: [[138, 97, 0], 136] },
  dark: { accent: [[0, 179, 152], 36], gold: [[242, 169, 0], 214] },
  unknown: { accent: [[0, 128, 108], 30], gold: [[168, 100, 0], 130] },
} as const;

function paint(text: string, role: "accent" | "gold", depth: ColorDepth, background: TerminalBackground, bold: boolean): string {
  if (depth === "none") return text;
  const weight = bold ? "1;" : "";
  if (depth === "16") return `\x1b[${weight}${role === "accent" ? 36 : 33}m${text}\x1b[0m`;
  const [triple, index] = TEXT_COLORS[background][role];
  if (depth === "256") return `\x1b[${weight}38;5;${index}m${text}\x1b[0m`;
  return `\x1b[${weight}38;2;${triple.join(";")}m${text}\x1b[0m`;
}

/** Secondary text: the terminal's own color, dimmed, so it never vanishes. */
function quiet(text: string, depth: ColorDepth): string {
  return depth === "none" ? text : `\x1b[2m${text}\x1b[0m`;
}

export function renderBanner(input: BannerInput): string {
  const random = input.random ?? Math.random;
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length) % list.length]!;
  const greeting = pick(GREETINGS);
  const tip = pick(TIPS);
  const { depth, background } = input;
  const text = [
    `${paint("Atomic", "accent", depth, background, true)} by Chibitek`,
    quiet(`Version ${input.version}`, depth),
    input.account ? `Signed in as ${input.account}` : quiet("Not signed in to an Atomic account", depth),
    "",
    greeting,
    `${paint("Tip:", "gold", depth, background, true)} ${tip}`,
  ];
  const columns = input.columns ?? 80;
  // Below 20 columns even the mark does not fit: words only.
  if (columns < 20) return `${text.join("\n")}\n`;
  const mark = chibiAnsiLines(depth, background === "light" ? "light" : "dark");
  // Side by side needs the 16-column mark, a gap, and room for the longest line.
  const widest = Math.max(...[greeting, `Tip: ${tip}`, input.account ? `Signed in as ${input.account}` : ""].map((l) => l.length));
  if (columns < 16 + 3 + Math.min(widest, 44)) return `${mark.map((line) => line.trimEnd()).join("\n")}\n\n${text.join("\n")}\n`;
  const rows = Math.max(mark.length, text.length);
  const lines: string[] = [];
  for (let i = 0; i < rows; i += 1) {
    const left = mark[i] ?? " ".repeat(16);
    const right = text[i] ?? "";
    lines.push(right ? `${left}   ${right}` : left.trimEnd());
  }
  return `${lines.join("\n")}\n`;
}

/** NO_COLOR (any value) wins, then FORCE_COLOR, then what the terminal says. */
export function colorDepth(env: NodeJS.ProcessEnv = process.env): ColorDepth {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return "none";
  if (env.TERM === "dumb") return "none";
  const force = env.FORCE_COLOR;
  if (force === "0") return "none";
  if (force === "3") return "truecolor";
  if (force === "2") return "256";
  const colorterm = (env.COLORTERM ?? "").toLowerCase();
  if (colorterm === "truecolor" || colorterm === "24bit") return "truecolor";
  // Apple Terminal lies about nothing but supports only 256 colors.
  if (env.TERM_PROGRAM === "iTerm.app" || env.TERM_PROGRAM === "WezTerm" || env.TERM_PROGRAM === "ghostty" || env.TERM_PROGRAM === "vscode") return "truecolor";
  if ((env.TERM ?? "").includes("256color") || env.TERM_PROGRAM === "Apple_Terminal") return "256";
  return "16";
}

/** ATOMIC_THEME=light|dark, then COLORFGBG ("fg;bg") when the terminal sets
 * it. "unknown" picks text colors that read on cream and on black alike. */
export function terminalBackground(env: NodeJS.ProcessEnv = process.env): TerminalBackground {
  const forced = (env.ATOMIC_THEME ?? "").toLowerCase();
  if (forced === "light" || forced === "dark") return forced;
  const last = (env.COLORFGBG ?? "").split(";").pop() ?? "";
  if (/^\d+$/.test(last) && Number(last) < 16) return Number(last) === 7 || Number(last) === 15 ? "light" : "dark";
  return "unknown";
}

/** The banner belongs to people at a terminal, not to scripts and logs. */
export function shouldShowBanner(options: { quiet?: boolean; json?: boolean }, stdout: { isTTY?: boolean } = process.stdout): boolean {
  return !options.quiet && !options.json && stdout.isTTY === true;
}
