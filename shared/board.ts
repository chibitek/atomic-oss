// Board of Advisors: types and parsers for the board's markdown files.
// The files live in the Nexus folder "Board of Advisors" (one file per path,
// path kept in the `board:path:<path>` tag). Everything here is plain code:
// no model reads these files at runtime.

/** Seat files, in the order the seat page lists them. `_hot.md` is pinned. */
export const BOARD_SEAT_FILES = [
  "_hot.md",
  "persona.md",
  "frameworks.md",
  "principles.md",
  "positions.md",
  "stories.md",
  "voice.md",
  "books.md",
  "sources.md",
  "ATTRIBUTION.md",
] as const;

/** Display order from _board/roster.md (locked 2026-10-14). Seats not listed
 * here still show, after these, so a new seat never disappears. */
export const BOARD_ROSTER_ORDER = [
  "steve-jobs",
  "paul-graham",
  "alex-hormozi",
  "gary-vaynerchuk",
  "dan-martell",
  "gino-wickman",
  "warren-buffett",
] as const;

/** Text the parsers read; every other seat file only needs to exist. */
export function boardPathNeedsText(path: string): boolean {
  return /^seats\/[^/]+\/(?:persona|_hot|sources)\.md$/.test(path) || /^decisions\/\d{4}-\d{2}-\d{2}-[^/]+\.md$/.test(path);
}

export interface BoardRule {
  n: number;
  title: string;
  detail: string;
}

export interface BoardSeat {
  slug: string;
  name: string;
  pillar: string;
  question: string;
  /** Exec bots the Chair asks for facts, from persona.md "Fact feeds". */
  feeds: string[];
  /** Skills listed in persona.md ("Skills:" line). Empty when none are listed. */
  skills: string[];
  rules: BoardRule[];
  sourceCount: number;
  /** One-line corpus summary from the hot sheet ("Built from ..."). */
  corpus: string;
  /** Paths (relative to the board folder) present for this seat. */
  files: string[];
}

export interface BoardDecisionVote {
  seat: string;
  vote: string;
  score: number | null;
}

export interface BoardDecision {
  path: string;
  date: string;
  slug: string;
  question: string;
  verdict: string;
  score: number | null;
  weights: Array<{ seat: string; weight: number }>;
  votes: BoardDecisionVote[];
  tally: string;
  conditions: number;
  killCriteria: number;
  erickDecision: string;
}

export interface BoardSnapshot {
  source: "nexus";
  seats: BoardSeat[];
  decisions: BoardDecision[];
  /** Paths the folder is missing that the page expects. */
  missing: string[];
  fetchedAt: string;
}

/** Verdict bands from _board/scoring.md. */
export function verdictBand(score: number): "GO" | "GO WITH CONDITIONS" | "RESHAPE" | "DON'T" {
  if (score >= 7.5) return "GO";
  if (score >= 6) return "GO WITH CONDITIONS";
  if (score >= 4.5) return "RESHAPE";
  return "DON'T";
}

const strip = (s: string) => s.replace(/\*\*/g, "").replace(/\s+/g, " ").trim();

/** "Key: value" header lines (persona.md and similar). */
export function headerField(md: string, key: string): string {
  const re = new RegExp(`^\\s*(?:\\*\\*)?${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\*\\*)?\\s*(?:\\([^)]*\\))?\\s*:\\s*(.+)$`, "im");
  const m = re.exec(md);
  return m ? strip(m[1]!) : "";
}

/** Split "CIO (feasibility), Product" on commas outside parentheses. */
export function splitList(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function parsePersona(md: string): { name: string; pillar: string; question: string; feeds: string[]; skills: string[] } {
  const title = /^#\s*Seat:\s*(.+?)\s*(?:\(.*\))?\s*$/m.exec(md);
  const skills = headerField(md, "Skills");
  return {
    name: title ? strip(title[1]!) : "",
    pillar: headerField(md, "Pillar"),
    question: headerField(md, "Owns the question"),
    feeds: splitList(headerField(md, "Fact feeds")),
    skills: skills ? splitList(skills) : [],
  };
}

/** The numbered rules under "## The N rules ..." in a seat's _hot.md. */
export function parseHotRules(md: string): BoardRule[] {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+The\s+\d+\s+rules\b/i.test(l));
  if (start < 0) return [];
  const rules: BoardRule[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^##\s/.test(line)) break;
    const m = /^(\d+)\.\s+\*\*(.+?)\*\*\s*(.*)$/.exec(line);
    if (m) rules.push({ n: Number(m[1]), title: strip(m[2]!), detail: strip(m[3]!) });
  }
  return rules;
}

export function parseHotCorpus(md: string): string {
  const m = /^(Built (?:by|from)[^\n]*)$/m.exec(md);
  if (!m) return "";
  const first = m[1]!.split(/(?<=\.)\s/)[0]!;
  return strip(first);
}

/** Unique source ids (S001, J12, V03 ...) that start a list item or table row. */
export function countSources(md: string): number {
  const ids = new Set<string>();
  for (const line of md.split(/\r?\n/)) {
    const m = /^\s*(?:[-*]|\|)\s*\**([A-Z]{1,3}\d{1,4})\**\s*(?:\||:|\s-|\s)/.exec(line);
    if (m) ids.add(m[1]!);
  }
  return ids.size;
}

export function parseSeat(slug: string, files: Record<string, string>): BoardSeat {
  const persona = parsePersona(files["persona.md"] ?? "");
  const hot = files["_hot.md"] ?? "";
  return {
    slug,
    name: persona.name || slug.split("-").map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" "),
    pillar: persona.pillar,
    question: persona.question,
    feeds: persona.feeds,
    skills: persona.skills,
    rules: parseHotRules(hot),
    sourceCount: countSources(files["sources.md"] ?? ""),
    corpus: parseHotCorpus(hot),
    files: BOARD_SEAT_FILES.filter((f) => f in files).map((f) => `seats/${slug}/${f}`),
  };
}

function tableAfter(md: string, heading: RegExp): string[][] {
  const lines = md.split(/\r?\n/);
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) return [];
  const rows: string[][] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (/^##\s/.test(l)) break;
    if (!l.startsWith("|")) {
      if (rows.length) break;
      continue;
    }
    const cells = l.replace(/^\||\|$/g, "").split("|").map((c) => strip(c));
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows.slice(1); // drop the header row
}

function numberedCount(md: string, heading: RegExp): number {
  const i = md.search(heading);
  if (i < 0) return 0;
  const after = md.slice(i).split(/\r?\n/).slice(1);
  let n = 0;
  for (const l of after) {
    if (/^\d+\.\s/.test(l)) n++;
    else if (n && l.trim() && !/^\s/.test(l)) break;
  }
  return n;
}

/** decisions/YYYY-MM-DD-<slug>.md written by the Chair. */
export function parseDecision(path: string, md: string): BoardDecision {
  const base = path.split("/").pop()!.replace(/\.md$/, "");
  const dm = /^(\d{4}-\d{2}-\d{2})-(.+)$/.exec(base);
  const qi = md.search(/^##\s+Question\s*$/m);
  const question = qi >= 0 ? strip(md.slice(qi).split(/\r?\n/).slice(1).find((l) => l.trim()) ?? "") : "";
  const scoreM = /Weighted[^\n]*?=\s*\**(\d+(?:\.\d+)?)\**\s*\.?\s*(?:Spread|$)/m.exec(md) ?? /\*\*(\d+\.\d+)\*\*/.exec(md);
  const score = scoreM ? Number(scoreM[1]) : null;
  const verdictM = /^##\s+Verdict:\s*(.+)$/m.exec(md);
  const killM = /^Kill criteria:\s*(.+)$/m.exec(md);
  const erickM = /^Erick decision:\s*(.+)$/im.exec(md);
  return {
    path,
    date: dm?.[1] ?? "",
    slug: dm?.[2] ?? base,
    question,
    verdict: verdictM ? strip(verdictM[1]!) : score !== null ? verdictBand(score) : "",
    score,
    weights: tableAfter(md, /^##\s+Weights/).map((r) => ({ seat: r[0] ?? "", weight: Number(r[1]) || 0 })),
    votes: tableAfter(md, /^##\s+Round 3/).map((r) => ({
      seat: r[0] ?? "",
      vote: (r[1] ?? "").split(":")[0]!.trim(),
      score: r[2] && /^\d+(\.\d+)?$/.test(r[2]) ? Number(r[2]) : null,
    })),
    tally: strip(/^Tally:\s*(.+)$/m.exec(md)?.[1] ?? ""),
    conditions: numberedCount(md, /^Conditions:\s*$/m),
    killCriteria: killM ? killM[1]!.split(";").filter((s) => s.trim()).length : 0,
    erickDecision: erickM ? strip(erickM[1]!) : "pending",
  };
}

/** Build the snapshot from a path -> text map (paths relative to the folder). */
export function buildBoardSnapshot(files: Record<string, string>, fetchedAt: string): BoardSnapshot {
  const bySeat = new Map<string, Record<string, string>>();
  const decisions: BoardDecision[] = [];
  for (const [path, text] of Object.entries(files)) {
    const seat = /^seats\/([a-z0-9-]+)\/([^/]+)$/.exec(path);
    if (seat) {
      const rec = bySeat.get(seat[1]!) ?? {};
      rec[seat[2]!] = text;
      bySeat.set(seat[1]!, rec);
    } else if (/^decisions\/\d{4}-\d{2}-\d{2}-[^/]+\.md$/.test(path)) {
      decisions.push(parseDecision(path, text));
    }
  }
  const missing: string[] = [];
  const seats = [...bySeat.entries()].map(([slug, rec]) => {
    for (const f of ["persona.md", "_hot.md", "sources.md"]) if (!(f in rec)) missing.push(`seats/${slug}/${f}`);
    return parseSeat(slug, rec);
  });
  const rank = (slug: string) => {
    const i = (BOARD_ROSTER_ORDER as readonly string[]).indexOf(slug);
    return i < 0 ? BOARD_ROSTER_ORDER.length : i;
  };
  seats.sort((a, b) => rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug));
  decisions.sort((a, b) => b.date.localeCompare(a.date));
  return { source: "nexus", seats, decisions, missing, fetchedAt };
}

/** Decision tables name seats loosely ("Graham", "Gary V", "Jobs"). */
export function seatMatches(seatName: string, label: string): boolean {
  const name = seatName.toLowerCase();
  const l = label.toLowerCase().trim();
  return Boolean(l) && name.includes(l);
}

/** Two-letter initials for a seat badge. */
export function seatInitials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? words[words.length - 1]![0] : words[0]?.[1] ?? "")).toUpperCase();
}
