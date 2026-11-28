// Offline anti-slop copy checker. Finds the giveaways of generic machine
// prose in public and client copy: hype vocabulary, stock phrases, stock
// sentence shapes, rule-of-three padding, punctuation cadence and number
// claims with no source. It never calls a model and never touches the
// network; the optional rewrite pass (rewrite-pass.ts) is separate.
//
// House rule: ANY em dash is an error, inside code and quoted passages too.
import {
  ABBREVIATIONS,
  ADJECTIVE_SUFFIXES,
  BANNED_CONSTRUCTIONS,
  BANNED_VOCABULARY,
  EXACT_PHRASES,
  HEDGES,
  HYPE_ADJECTIVES,
  PROOF_GAINS,
  PROOF_NOUNS,
} from "./lists.ts";
import { maskMarkup, normalizeTypography } from "./markdown.ts";

export type Severity = "error" | "warn";

export type RuleId =
  | "em-dash"
  | "vocabulary"
  | "phrase"
  | "construction"
  | "rule-of-three"
  | "stacked-hedges"
  | "cadence-semicolons"
  | "cadence-hyphen-stack"
  | "cadence-exclamation"
  | "cadence-dash"
  | "invented-proof"
  | "needs-number";

export interface Finding {
  rule: RuleId;
  severity: Severity;
  /** 1-based. */
  line: number;
  /** 1-based, in UTF-16 units. */
  column: number;
  offset: number;
  match: string;
  message: string;
}

export interface CopyReport {
  findings: Finding[];
  errors: number;
  warnings: number;
  /** No errors. Warnings still fail a strict gate. */
  ok: boolean;
}

export interface CheckOptions {
  /** Downgrade number claims to warnings, for copy whose numbers are
   * already sourced elsewhere (a results page, a release note). */
  allowProof?: boolean;
}

/** The placeholder a writer leaves where a claim needs a real number. */
export const NEEDS_NUMBER = "[needs number]";

const EM_DASH = /\u2014|&mdash;|&#8212;|&#x2014;/gi;

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const phraseSource = (text: string): string => escapeRegex(text).replace(/\s+/g, "\\s+");
const bounded = (source: string): string => `(?<![A-Za-z0-9-])(?:${source})(?![A-Za-z0-9-])`;

/** A word and its inflections, as a regex source. */
function inflected(word: string): string {
  if (/[\s-]/.test(word)) return `${phraseSource(word)}s?`;
  if (word.endsWith("e")) return `${escapeRegex(word.slice(0, -1))}(?:e|es|ed|ing)`;
  if (word.endsWith("y")) return `${escapeRegex(word.slice(0, -1))}(?:y|ies|ied)`;
  return `${escapeRegex(word)}(?:s|es|ed|ing|ly)?`;
}

const VOCABULARY = BANNED_VOCABULARY.map((word) => ({ word, pattern: new RegExp(bounded(inflected(word)), "gi") }));
const PHRASES = EXACT_PHRASES.map((phrase) => ({ phrase, pattern: new RegExp(bounded(phraseSource(phrase)), "gi") }));
const HEDGE_PATTERN = new RegExp(bounded(HEDGES.map(escapeRegex).join("|")), "gi");
const NUMBER = String.raw`\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|million|thousand|billion))?\+?`;
const PROOF_COUNT = new RegExp(
  String.raw`(?<![\w.])${NUMBER}\s+(?:[A-Za-z-]+\s+)?(?:${PROOF_NOUNS.join("|")})(?![\w-])`,
  "gi",
);
const PROOF_GAIN = new RegExp(String.raw`(?<![\w.])\d+(?:\.\d+)?\s?(?:%|x|percent)\s+(?:${PROOF_GAINS.join("|")})(?![\w-])`, "gi");
const SOURCED = /\]\(|https?:\/\/|\[\^?\d+\]|\bsource:|\baccording to\b/i;
const HYPHEN_COMPOUND = /\b[a-z]{2,}(?:-[a-z]{2,})+\b/gi;
const BLOCK_START = /^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>)/;

interface Range {
  start: number;
  end: number;
}

/** Paragraphs, list items, headings and table rows, as ranges. */
function blocks(masked: string): Range[] {
  const out: Range[] = [];
  let offset = 0;
  let current: Range | null = null;
  for (const line of masked.split("\n")) {
    const start = offset;
    const end = offset + line.length;
    offset = end + 1;
    if (!line.trim()) {
      current = null;
      continue;
    }
    const heading = /^\s*#{1,6}\s/.test(line) || /^\s*\|/.test(line);
    if (!current || BLOCK_START.test(line)) {
      current = { start, end };
      out.push(current);
    } else {
      current.end = end;
    }
    if (heading) current = null;
  }
  return out;
}

/** Sentence ranges inside each block. */
function sentences(masked: string): Range[] {
  const abbreviations = new Set(ABBREVIATIONS);
  const out: Range[] = [];
  for (const block of blocks(masked)) {
    const text = masked.slice(block.start, block.end);
    let last = 0;
    for (const stop of text.matchAll(/[.!?]+(?=["')\]*_]*(?:\s|$))/g)) {
      const index = stop.index ?? 0;
      if (stop[0] === ".") {
        const word = /([A-Za-z.]+)$/.exec(text.slice(last, index))?.[1]?.toLowerCase().replace(/\.$/, "");
        if (word && abbreviations.has(word)) continue;
      }
      const end = index + stop[0].length;
      if (text.slice(last, end).trim()) out.push({ start: block.start + last, end: block.start + end });
      last = end;
    }
    if (text.slice(last).trim()) out.push({ start: block.start + last, end: block.end });
  }
  return out;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1) if (text[index] === "\n") starts.push(index + 1);
  return starts;
}

function position(starts: number[], offset: number): { line: number; column: number } {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (starts[middle] <= offset) low = middle;
    else high = middle - 1;
  }
  return { line: low + 1, column: offset - starts[low] + 1 };
}

const HYPE = new Set(HYPE_ADJECTIVES);
function isPaddingWord(word: string): boolean {
  const lower = word.toLowerCase();
  if (HYPE.has(lower)) return true;
  return ADJECTIVE_SUFFIXES.some((suffix) => lower.length > suffix.length + 2 && lower.endsWith(suffix));
}

const wordCount = (text: string): number =>
  text.replace(/^[\s#>*+\-\d.)|]+/, "").trim().split(/\s+/).filter(Boolean).length;

interface Claim {
  offset: number;
  match: string;
}

/** Number claims with no source in their sentence and no placeholder after
 * them. `masked` and `raw` are the same length. */
function unsourcedClaims(raw: string, masked: string, ranges: Range[]): Claim[] {
  const claims: Claim[] = [];
  for (const pattern of [PROOF_COUNT, PROOF_GAIN]) {
    for (const match of masked.matchAll(pattern)) {
      const offset = match.index ?? 0;
      const after = raw.slice(offset + match[0].length);
      if (/^\s*\[needs number\]/i.test(after)) continue;
      const sentence = ranges.find((range) => range.start <= offset && offset < range.end);
      if (sentence && SOURCED.test(raw.slice(sentence.start, sentence.end))) continue;
      claims.push({ offset, match: match[0] });
    }
  }
  return claims.sort((a, b) => a.offset - b.offset);
}

/** Check one page of copy. Markdown and HTML markup are understood; plain
 * text works too. */
export function checkCopy(input: string, options: CheckOptions = {}): CopyReport {
  const raw = normalizeTypography(input);
  const masked = maskMarkup(raw);
  const starts = lineStarts(raw);
  const findings: Finding[] = [];
  const add = (rule: RuleId, severity: Severity, offset: number, match: string, message: string) => {
    findings.push({ rule, severity, offset, match, message, ...position(starts, offset) });
  };

  for (const match of raw.matchAll(EM_DASH)) {
    add("em-dash", "error", match.index ?? 0, match[0], "em dash (house rule: none at all; use a comma, period, colon or parentheses)");
  }
  for (const { word, pattern } of VOCABULARY) {
    for (const match of masked.matchAll(pattern)) add("vocabulary", "error", match.index ?? 0, match[0], `banned word "${word}"`);
  }
  for (const { phrase, pattern } of PHRASES) {
    for (const match of masked.matchAll(pattern)) add("phrase", "error", match.index ?? 0, match[0], `banned phrase "${phrase}"`);
  }
  for (const match of masked.matchAll(/\[needs number\]/gi)) {
    add("needs-number", "error", match.index ?? 0, match[0], "unresolved [needs number] placeholder: add a sourced figure or cut the claim");
  }

  const ranges = sentences(masked);
  let shortRun: Range[] = [];
  let previous: Range | null = null;
  for (const range of ranges) {
    const sentence = masked.slice(range.start, range.end);
    for (const rule of BANNED_CONSTRUCTIONS) {
      const match = rule.pattern.exec(sentence);
      if (match) add("construction", "error", range.start + match.index, match[0], rule.message);
    }

    const hedges = new Set([...sentence.matchAll(HEDGE_PATTERN)].map((match) => match[0].toLowerCase()));
    if (hedges.size >= 2) {
      add("stacked-hedges", "warn", range.start, sentence.trim(), `stacked hedges (${[...hedges].join(", ")}): commit to the claim or cut it`);
    }

    for (const match of sentence.matchAll(/(?<![\w-])([A-Za-z][A-Za-z'-]*),\s+([A-Za-z][A-Za-z'-]*),?\s+(?:and|or)\s+([A-Za-z][A-Za-z'-]*)(?![\w-])/g)) {
      const index = match.index ?? 0;
      if (/,\s*$/.test(sentence.slice(0, index))) continue;
      const padded = [match[1], match[2], match[3]].filter(isPaddingWord).length;
      if (padded >= 2) add("rule-of-three", "warn", range.start + index, match[0], "rule-of-three adjective list: keep the one that is true and specific");
    }

    const semicolons = (sentence.match(/;/g) ?? []).length;
    if (semicolons >= 2) add("cadence-semicolons", "warn", range.start, sentence.trim(), `${semicolons} semicolons in one sentence: split it`);
    const compounds = sentence.match(HYPHEN_COMPOUND) ?? [];
    if (compounds.length >= 4) {
      add("cadence-hyphen-stack", "warn", range.start, sentence.trim(), `${compounds.length} hyphenated compounds in one sentence: say it plainly`);
    }
    for (const match of sentence.matchAll(/ (?:--|\u2013) /g)) {
      add("cadence-dash", "warn", range.start + (match.index ?? 0), match[0], "dash used as a pause: use a comma, period or parentheses");
    }

    const contiguous = previous !== null && !masked.slice(previous.end, range.start).includes("\n\n");
    if (wordCount(sentence) <= 2 && /[.!?]\s*$/.test(sentence)) {
      shortRun = contiguous && shortRun.length ? [...shortRun, range] : [range];
      if (shortRun.length === 3) {
        add("rule-of-three", "warn", shortRun[0].start, masked.slice(shortRun[0].start, range.end).trim(), "staccato three-beat (\"Plan. Build. Ship.\"): write one plain sentence");
      }
    } else {
      shortRun = [];
    }
    previous = range;
  }

  for (const block of blocks(masked)) {
    const text = masked.slice(block.start, block.end);
    const bangs = (text.match(/!/g) ?? []).length;
    if (bangs >= 2 || text.includes("!!")) {
      const first = text.indexOf("!");
      add("cadence-exclamation", "warn", block.start + first, text.slice(Math.max(0, first - 30), first + 1).trim(), `${bangs} exclamation marks in one paragraph: keep at most one`);
    }
  }

  for (const claim of unsourcedClaims(raw, masked, ranges)) {
    add(
      "invented-proof",
      options.allowProof ? "warn" : "error",
      claim.offset,
      claim.match,
      `number claim with no source: cite it, or mark it ${NEEDS_NUMBER} (never invent a figure)`,
    );
  }

  findings.sort((a, b) => a.offset - b.offset || a.rule.localeCompare(b.rule));
  const errors = findings.filter((finding) => finding.severity === "error").length;
  return { findings, errors, warnings: findings.length - errors, ok: errors === 0 };
}

/** Insert `[needs number]` after every unsourced number claim so a person
 * has to supply a real, sourced figure before the copy ships. The input is
 * otherwise unchanged; running it twice changes nothing more. */
export function markUnsourcedClaims(input: string): { text: string; marked: number } {
  const raw = normalizeTypography(input);
  const masked = maskMarkup(raw);
  const claims = unsourcedClaims(raw, masked, sentences(masked));
  let text = input;
  for (const claim of [...claims].reverse()) {
    const at = claim.offset + claim.match.length;
    text = `${text.slice(0, at)} ${NEEDS_NUMBER}${text.slice(at)}`;
  }
  return { text, marked: claims.length };
}

/** One line per finding, compiler style: `path:line:column  severity  rule  message`. */
export function formatFindings(path: string, report: CopyReport): string[] {
  return report.findings.map(
    (finding) => `${path}:${finding.line}:${finding.column}  ${finding.severity}  ${finding.rule}  ${finding.message}  [${finding.match.replace(/\s+/g, " ").slice(0, 60)}]`,
  );
}
