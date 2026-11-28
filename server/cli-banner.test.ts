import { describe, expect, it } from "vitest";

import { chibiAnsiLines, chibiSvg, CHIBI_GRID, nearest256 } from "../shared/chibi-mark.ts";
import { colorDepth, GREETINGS, renderBanner, shouldShowBanner, terminalBackground, TIPS } from "./cli-banner.ts";
import { parseArgs, USAGE } from "./cli.ts";

const ESC = String.fromCharCode(27);
const fixed = () => 0;
const base = { version: "0.1.126", account: "erick@example.invalid", random: fixed } as const;

describe("chibi welcome banner", () => {
  it("renders in truecolor on a dark terminal", () => {
    expect(renderBanner({ ...base, columns: 100, depth: "truecolor", background: "dark" })).toMatchSnapshot();
  });

  it("renders in truecolor on a light terminal", () => {
    expect(renderBanner({ ...base, columns: 100, depth: "truecolor", background: "light" })).toMatchSnapshot();
  });

  it("renders in 256 and 16 colors", () => {
    expect(renderBanner({ ...base, columns: 100, depth: "256", background: "unknown" })).toMatchSnapshot();
    expect(renderBanner({ ...base, columns: 100, depth: "16", background: "dark" })).toMatchSnapshot();
  });

  it("renders plain text with no escape codes when color is off", () => {
    const out = renderBanner({ ...base, columns: 100, depth: "none", background: "dark" });
    expect(out.includes(ESC)).toBe(false);
    expect(out).toMatchSnapshot();
  });

  it("stacks the mark above the words in a narrow terminal, and drops it below 20 columns", () => {
    const narrow = renderBanner({ ...base, columns: 40, depth: "none", background: "dark" });
    expect(narrow).toMatchSnapshot();
    expect(narrow.split("\n")[0]).toBe("  .-.______.-.");
    const tiny = renderBanner({ ...base, columns: 15, depth: "none", background: "dark" });
    expect(tiny.startsWith("Atomic by Chibitek")).toBe(true);
  });

  it("says plainly when this computer is not signed in", () => {
    const out = renderBanner({ ...base, account: null, columns: 100, depth: "none", background: "dark" });
    expect(out).toContain("Not signed in to an Atomic account");
  });

  it("only offers tips for commands this CLI has", () => {
    for (const tip of TIPS) {
      const command = /chibi (\w+)/.exec(tip)?.[1];
      expect(command, tip).toBeDefined();
      expect(USAGE).toContain(`chibi ${command}`);
    }
  });

  it("keeps Chibi's copy free of em dashes and emoji", () => {
    for (const line of [...GREETINGS, ...TIPS]) expect(line).not.toMatch(/[—\u{1F300}-\u{1FAFF}]/u);
  });
});

describe("when the banner shows", () => {
  it("never when piped, with --quiet or with --json", () => {
    expect(shouldShowBanner({}, { isTTY: true })).toBe(true);
    expect(shouldShowBanner({}, { isTTY: false })).toBe(false);
    expect(shouldShowBanner({ quiet: true }, { isTTY: true })).toBe(false);
    expect(shouldShowBanner({ json: true }, { isTTY: true })).toBe(false);
  });

  it("parses --quiet and -q, alone or with other start options", () => {
    const quiet = parseArgs(["--quiet"], {});
    expect("error" in quiet ? quiet.error : quiet.command).toBe("start");
    expect("quiet" in quiet && quiet.quiet).toBe(true);
    const short = parseArgs(["login", "-q"], {});
    expect("quiet" in short && short.quiet).toBe(true);
  });

  it("respects NO_COLOR, FORCE_COLOR and the terminal's color support", () => {
    expect(colorDepth({ NO_COLOR: "1", COLORTERM: "truecolor" })).toBe("none");
    expect(colorDepth({ TERM: "dumb" })).toBe("none");
    expect(colorDepth({ FORCE_COLOR: "0" })).toBe("none");
    expect(colorDepth({ COLORTERM: "truecolor" })).toBe("truecolor");
    expect(colorDepth({ TERM: "xterm-256color" })).toBe("256");
    expect(colorDepth({ TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color" })).toBe("256");
    expect(colorDepth({ TERM: "xterm" })).toBe("16");
  });

  it("reads the background from ATOMIC_THEME, then COLORFGBG", () => {
    expect(terminalBackground({ ATOMIC_THEME: "light" })).toBe("light");
    expect(terminalBackground({ COLORFGBG: "0;15" })).toBe("light");
    expect(terminalBackground({ COLORFGBG: "15;0" })).toBe("dark");
    expect(terminalBackground({})).toBe("unknown");
  });
});

describe("Chibi's mark", () => {
  it("is a rectangular grid of known colors", () => {
    for (const row of CHIBI_GRID) expect(row).toHaveLength(16);
    expect(CHIBI_GRID.join("")).toMatch(/^[.AOBDKCPTW]+$/);
  });

  it("is 16 columns wide in every terminal mode", () => {
    const visible = (line: string) => line.split(ESC).map((part, i) => (i === 0 ? part : part.replace(/^\[[0-9;]*m/, ""))).join("");
    for (const depth of ["truecolor", "256", "16", "none"] as const) {
      for (const line of chibiAnsiLines(depth)) expect(visible(line)).toHaveLength(16);
    }
  });

  it("maps brand colors to the 256-color cube", () => {
    expect(nearest256("#000000")).toBe(16);
    expect(nearest256("#FFFFFF")).toBe(231);
    expect(nearest256("#00B398")).toBe(36);
  });

  it("renders a crisp SVG for the editor plugins", () => {
    expect(chibiSvg({ scale: 4, background: "light" })).toMatchSnapshot();
  });
});
